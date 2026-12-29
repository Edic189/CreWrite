//! Built-in export to DOCX / PDF — pure Rust, compiled into the app (no
//! external tools like Pandoc, nothing for the user to install).
//!
//! Markdown is parsed into a tree of blocks ([`blocks`]) and rendered to DOCX
//! ([`docx`]) or PDF ([`pdf`]). What only the webview can draw, it draws
//! beforehand ([`images_needed`]): Mermaid diagrams, the images in the vault (it
//! knows all their formats), formulas, and characters that the PDF fonts lack.

mod blocks;
mod docx;
pub mod finish;
mod pdf;
#[cfg(target_os = "macos")]
pub mod print;
mod raster;

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use self::blocks::{Block, Picture, Shown, Span};
use self::finish::Page;
use crate::error::{AppError, AppResult};
use crate::markdown;
use crate::vault::{images, note_name, strip_md_ext, tree};

/// One file to export: a note, or several put together.
#[derive(Debug)]
pub struct ExportDoc {
    notes: Vec<Vec<Block>>,
}

/// What to export and how. Of a PDF that the webview makes, it knows only what is in it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    /// "note" | "folder" | "vault".
    pub scope: String,
    /// Of the note or the folder.
    pub path: String,
    /// All notes in one file, not each in its own.
    pub combine: bool,
    pub strip_frontmatter: bool,
    /// "docx" | "pdf".
    pub format: String,
    /// The name of a note is above it. In a file with several it always is.
    pub title: bool,
    /// A list of the headings comes first.
    pub contents: bool,
    /// Every note starts on a page of its own.
    pub new_page: bool,
    pub page_numbers: bool,
    /// Of the text, in points.
    pub font_size: f64,
    pub page: Page,
    pub fonts: Fonts,
}

/// The names of fonts, the way Word knows them.
#[derive(Debug, Deserialize)]
pub struct Fonts {
    pub text: String,
    pub headings: String,
    pub code: String,
}

/// What the webview drew, by what it shows.
#[derive(Debug, Default)]
pub struct Images {
    /// Mermaid diagrams, by their trimmed source.
    pub diagrams: HashMap<String, Drawing>,
    /// Images in the vault, by their path.
    pub pictures: HashMap<String, Drawing>,
    /// Formulas, by their source with its `$` or `$$` signs.
    pub formulas: HashMap<String, Formula>,
    /// Characters the PDF fonts lack, as PNGs.
    pub glyphs: HashMap<String, Vec<u8>>,
}

/// A drawing on a white background.
#[derive(Debug)]
pub struct Drawing {
    /// PNG or JPEG.
    pub data: Vec<u8>,
    /// The size it has on the screen, in CSS pixels. It may be drawn in more.
    pub width: f64,
    pub height: f64,
}

/// A formula. Its sizes are for the text around it being 1 high, so in "em".
#[derive(Debug)]
pub struct Formula {
    pub drawing: Drawing,
    /// How much of its height goes below the line that the text stands on.
    pub below: f64,
}

impl Drawing {
    /// The size for `picture`, which may give its own, in CSS pixels.
    fn size_for(&self, picture: &Picture) -> (f64, f64) {
        match (picture.width.map(f64::from), picture.height.map(f64::from)) {
            (Some(width), Some(height)) => (width, height),
            (Some(width), None) => (width, width * self.height / self.width),
            (None, Some(height)) => (height * self.width / self.height, height),
            (None, None) => (self.width, self.height),
        }
    }
}

/// `size` (width and height), made smaller if that takes to fit into `room`.
fn fit(size: (f64, f64), room: (f64, f64)) -> (f64, f64) {
    let scale = (room.0 / size.0).min(room.1 / size.1).min(1.0);
    (size.0 * scale, size.1 * scale)
}

/// What the webview must draw for an export; the keys of [`Images`].
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagesNeeded {
    pub diagrams: Vec<String>,
    pub pictures: Vec<String>,
    pub formulas: Vec<String>,
    pub glyphs: Vec<String>,
}

/// Convert `doc` to the bytes of a file. This is not how macOS gets its PDFs (see
/// [`print`]), and in those made here most of the options do nothing.
pub fn convert(doc: &ExportDoc, options: &Options, images: &Images) -> AppResult<Vec<u8>> {
    match options.format.as_str() {
        "pdf" => pdf::render(&doc.notes, images),
        _ => docx::render(&doc.notes, options, images),
    }
}

/// Every diagram, image and missing character in `docs`, once each, in order.
pub fn images_needed(docs: &[ExportDoc], format: &str) -> AppResult<ImagesNeeded> {
    // Word shows any character by itself.
    let scanner = if format == "pdf" { Some(pdf::GlyphScanner::new()?) } else { None };
    let mut needed = ImagesNeeded::default();
    let (mut diagrams, mut pictures) = (HashSet::new(), HashSet::new());
    let (mut formulas, mut glyphs) = (HashSet::new(), HashSet::new());
    let add = |seen: &mut HashSet<String>, list: &mut Vec<String>, key: &str| {
        if !key.is_empty() && seen.insert(key.to_string()) {
            list.push(key.to_string());
        }
    };
    for doc in docs {
        for blocks in &doc.notes {
            blocks::visit(blocks, &mut |shown| match shown {
                Shown::Text(text) => {
                    for glyph in scanner.iter().flat_map(|scanner| scanner.missing(text)) {
                        add(&mut glyphs, &mut needed.glyphs, glyph);
                    }
                }
                Shown::Diagram(source) => add(&mut diagrams, &mut needed.diagrams, source.trim()),
                Shown::Picture(picture) => add(&mut pictures, &mut needed.pictures, &picture.path),
                Shown::Formula(source) => add(&mut formulas, &mut needed.formulas, source),
            });
        }
    }
    Ok(needed)
}

// --- Gathering documents (scope/combine/strip) -----------------------------

/// One export file name per note, all different. Notes that share a name get
/// their folder in front ("A - index"), so none overwrites another.
fn unique_names(rels: &[String]) -> Vec<String> {
    // Compared in lowercase: most drives treat "Index" and "index" as one file.
    let mut uses: HashMap<String, u32> = HashMap::new();
    for rel in rels {
        *uses.entry(note_name(rel).to_lowercase()).or_default() += 1;
    }
    let is_shared = |rel: &str| uses[&note_name(rel).to_lowercase()] > 1;

    // Names used by only one note are fixed; the others must avoid them.
    let mut taken: HashSet<String> = rels
        .iter()
        .filter(|rel| !is_shared(rel))
        .map(|rel| note_name(rel).to_lowercase())
        .collect();

    rels.iter()
        .map(|rel| {
            if !is_shared(rel) {
                return note_name(rel).to_string();
            }
            let base = strip_md_ext(rel).replace('/', " - ");
            let mut name = base.clone();
            let mut n = 2;
            while !taken.insert(name.to_lowercase()) {
                name = format!("{base} ({n})");
                n += 1;
            }
            name
        })
        .collect()
}

/// The files that an export makes: the name of each, and the notes that are in it.
fn files(root: &Path, scope: &str, path: &str, combine: bool) -> AppResult<Vec<(String, Vec<String>)>> {
    let rels: Vec<String> = match scope {
        "note" => vec![path.to_string()],
        "folder" => {
            let prefix = format!("{path}/");
            tree::collect_files(root)?
                .into_iter()
                .filter(|p| path.is_empty() || p.starts_with(&prefix))
                .collect()
        }
        _ => tree::collect_files(root)?,
    };
    if rels.is_empty() {
        return Err(AppError::NotFound("nothing to export".into()));
    }
    if !combine {
        let names = unique_names(&rels);
        return Ok(names.into_iter().zip(rels.into_iter().map(|rel| vec![rel])).collect());
    }
    let name = match scope {
        "note" => note_name(path),
        "folder" if !path.is_empty() => note_name(path),
        _ => root.file_name().and_then(|name| name.to_str()).unwrap_or("vault"),
    };
    Ok(vec![(name.to_string(), rels)])
}

/// Fails on an unreadable note: exporting it as an empty one would look fine until
/// someone opens it.
fn read(root: &Path, rel: &str) -> AppResult<String> {
    let abs = root.join(rel);
    std::fs::read_to_string(&abs).map_err(|e| AppError::io(&abs, e))
}

/// A file to export, with its notes as they are written.
#[derive(Debug, Serialize)]
pub struct SourceFile {
    pub name: String,
    pub notes: Vec<SourceNote>,
}

#[derive(Debug, Serialize)]
pub struct SourceNote {
    pub path: String,
    pub name: String,
    pub content: String,
}

/// The files that an export makes, for the webview to draw.
pub fn sources(root: &Path, scope: &str, path: &str, combine: bool) -> AppResult<Vec<SourceFile>> {
    let note = |path: String| -> AppResult<SourceNote> {
        Ok(SourceNote { name: note_name(&path).to_string(), content: read(root, &path)?, path })
    };
    files(root, scope, path, combine)?
        .into_iter()
        .map(|(name, notes)| Ok(SourceFile { name, notes: notes.into_iter().map(note).collect::<AppResult<_>>()? }))
        .collect()
}

/// Read the notes to export.
pub fn gather(root: &Path, options: &Options) -> AppResult<Vec<ExportDoc>> {
    let vault_images = OnceCell::new(); // looked up when there is one to find
    let find_picture = |note: &str, src: &str| {
        let known = vault_images.get_or_init(|| images::read_all(root).unwrap_or_default());
        images::find_known(root, known, note, src)
    };

    // Each is parsed on its own, so that an unclosed code block in one doesn't swallow
    // the notes after it.
    let read = |rel: &str, has_title: bool| -> AppResult<Vec<Block>> {
        let raw = read(root, rel)?;
        let (yaml, body) = markdown::split_frontmatter(&raw);
        let text = blocks::to_blocks(body, &|src| find_picture(rel, src));
        let mut out = Vec::new();
        let title = note_name(rel);
        if has_title && !starts_with_title(&text, title) {
            out.push(Block::Heading(1, vec![Span { text: title.to_string(), ..Span::default() }]));
        }
        if let Some(yaml) = yaml.filter(|yaml| !options.strip_frontmatter && !yaml.trim().is_empty()) {
            out.push(blocks::code_block(yaml, false));
        }
        out.extend(text);
        Ok(out)
    };

    files(root, &options.scope, &options.path, options.combine)?
        .into_iter()
        .map(|(_, rels)| {
            let has_title = options.title || rels.len() > 1;
            let notes = rels.iter().map(|rel| read(rel, has_title)).collect::<AppResult<_>>()?;
            Ok(ExportDoc { notes })
        })
        .collect()
}

/// Whether a note already begins with its own name.
fn starts_with_title(blocks: &[Block], title: &str) -> bool {
    let Some(Block::Heading(1, spans)) = blocks.first() else { return false };
    let text: String = spans.iter().map(|span| span.text.as_str()).collect();
    text.trim().to_lowercase() == title.trim().to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(body: &str) -> ExportDoc {
        let blocks = blocks::to_blocks(body, &|src| src.starts_with("pic").then(|| src.to_string()));
        ExportDoc { notes: vec![blocks] }
    }

    impl Options {
        /// A note on a page like the one that Word files had at first.
        pub fn for_tests(format: &str) -> Self {
            Self {
                scope: "vault".into(),
                path: String::new(),
                combine: true,
                strip_frontmatter: false,
                format: format.into(),
                title: false,
                contents: false,
                new_page: false,
                page_numbers: false,
                font_size: 10.0,
                page: Page { width: 595.3, height: 841.9, top: 99.25, right: 85.05, bottom: 85.05, left: 85.05 },
                fonts: Fonts { text: "Georgia".into(), headings: "Georgia".into(), code: "Courier New".into() },
            }
        }
    }

    fn gather(root: &Path, scope: &str, path: &str, combine: bool, strip_frontmatter: bool) -> AppResult<Vec<ExportDoc>> {
        let (scope, path) = (scope.to_string(), path.to_string());
        super::gather(root, &Options { scope, path, combine, strip_frontmatter, ..Options::for_tests("docx") })
    }

    fn convert(doc: &ExportDoc, format: &str, images: &Images) -> AppResult<Vec<u8>> {
        super::convert(doc, &Options::for_tests(format), images)
    }

    /// A PNG with an alpha channel, which a PDF can't have here.
    fn png(width: u32, height: u32) -> Vec<u8> {
        let pixels = image::ImageBuffer::from_fn(width, height, |_, _| image::Rgba([10u8, 20, 30, 128]));
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(pixels)
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageOutputFormat::Png)
            .unwrap();
        png
    }

    fn drawing(data: Vec<u8>) -> Drawing {
        Drawing { data, width: 20.0, height: 15.0 }
    }

    #[test]
    fn converts_everything_to_valid_containers() {
        let md = "# Title\n\nHello **bold** *italic* ~~old~~ `code` [link](https://x.hr).\n\n\
            - a\n  1. b\n\n     | t |\n     |---|\n     | 1 |\n- [ ] todo\n-\n- # heading\n\n\
            > quote\n> - in it\n\n```\nlet x = 1;\n\n```\n\n---\n\n\
            ```mermaid\ngraph TD; A-->B;\n```\n\n🎉 text\n\n| | |\n|---|---|\n\n\
            ![x](pic.png) # ![](pic2) and\n\n# ![](pic.png)\n\n| ![](pic.png) |\n|---|\n- [![](pic.png)](https://x.hr)";
        let mut images = Images::default();
        images.diagrams.insert("graph TD; A-->B;".into(), drawing(png(40, 30)));
        images.pictures.insert("pic.png".into(), drawing(png(40, 30)));
        images.glyphs.insert("🎉".into(), png(20, 20));
        for images in [images, Images::default()] {
            assert_eq!(&convert(&note(md), "docx", &images).unwrap()[..2], b"PK"); // a zip
            assert_eq!(&convert(&note(md), "pdf", &images).unwrap()[..5], b"%PDF-");
        }
        assert_eq!(&convert(&note(""), "pdf", &Images::default()).unwrap()[..5], b"%PDF-");
    }

    #[test]
    fn formulas_are_drawn_or_shown_as_written() {
        let md = "Tekst $a$, $b$.\n\n$$\nc\n$$\n\n# Naslov $a$\n\n| $a$ |\n|---|\n\n> $$c$$";
        let docs = [note(md)];
        for format in ["docx", "pdf"] {
            let needed = images_needed(&docs, format).unwrap();
            assert_eq!(needed.formulas, ["$a$", "$b$", "$$c$$"]);
        }
        let mut images = Images::default();
        for (source, data) in [("$a$", png(40, 30)), ("$b$", vec![1, 2]), ("$$c$$", png(4000, 300))] {
            let drawing = Drawing { data, width: 90.0, height: 1.5 };
            images.formulas.insert(source.into(), Formula { drawing, below: 0.5 });
        }
        for images in [images, Images::default()] {
            assert_eq!(&convert(&docs[0], "docx", &images).unwrap()[..2], b"PK");
            assert_eq!(&convert(&docs[0], "pdf", &images).unwrap()[..5], b"%PDF-");
        }
    }

    #[test]
    fn unreadable_image_does_not_stop_the_export() {
        let mut images = Images::default();
        images.diagrams.insert("graph TD; A-->B;".into(), drawing(b"not a png".to_vec()));
        images.pictures.insert("pic.png".into(), drawing(vec![0xff, 0xd8, 0xff]));
        let doc = note("```mermaid\ngraph TD; A-->B;\n```\n\n![](pic.png)");
        assert_eq!(&convert(&doc, "pdf", &images).unwrap()[..5], b"%PDF-");
        assert_eq!(&convert(&doc, "docx", &images).unwrap()[..2], b"PK");
    }

    #[test]
    fn asks_for_each_picture_once() {
        let docs = [
            note("Čćžšđ „a” — ☑ → 🎉 ❤️ 👨‍👩‍👧 日本\n\n- ```mermaid\n  graph TD;\n  ```\n\n```rust\n//🎉\n```"),
            note("🎉 🇭🇷\n\n```mermaid theme\ngraph TD;\n```\n> ![](pic1) ![[pic2.png]]\n\n| ![](pic1) |\n|---|"),
        ];
        let word = images_needed(&docs, "docx").unwrap();
        assert_eq!(word.glyphs, [""; 0]);
        let needed = images_needed(&docs, "pdf").unwrap();
        assert_eq!((&needed.diagrams, &needed.pictures), (&word.diagrams, &word.pictures));
        assert_eq!(needed.diagrams, ["graph TD;"]);
        assert_eq!(needed.pictures, ["pic1", "pic2.png"]);
        assert_eq!(needed.glyphs, ["🎉", "❤️", "👨‍👩‍👧", "日", "本", "🇭🇷"]);
    }

    fn tmp() -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "crewrite-export-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn write(root: &Path, rel: &str, content: &str) {
        let abs = root.join(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, content).unwrap();
    }

    #[test]
    fn gather_folder_combined_adds_titles() {
        let root = tmp();
        write(&root, "Book/01.md", "One");
        write(&root, "Book/02.md", "Two");
        write(&root, "Outside.md", "Nope");
        let docs = gather(&root, "folder", "Book", true, false).unwrap();
        assert_eq!(docs.len(), 1);
        let text = |text: &str| vec![Span { text: text.into(), ..Span::default() }];
        assert_eq!(
            docs[0].notes,
            [
                [Block::Heading(1, text("01")), Block::Para(text("One"))],
                [Block::Heading(1, text("02")), Block::Para(text("Two"))],
            ]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn frontmatter_is_shown_as_written_or_left_out() {
        let root = tmp();
        write(&root, "A.md", "---\ntitle: T\ntags: [a]\n---\nBody");
        let blocks = |strip: bool| gather(&root, "note", "A.md", true, strip).unwrap().remove(0).notes.remove(0);
        let body = || Block::Para(vec![Span { text: "Body".into(), ..Span::default() }]);
        assert_eq!(blocks(true), [body()]);
        assert_eq!(
            blocks(false),
            [Block::Code { text: "title: T\ntags: [a]".into(), mermaid: false }, body()]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_note_has_its_name_above_it_once() {
        let root = tmp();
        write(&root, "Ime.md", "Tekst");
        write(&root, "Drugo.md", "# drugo\n\nTekst");
        write(&root, "Treće.md", "# Nešto\n\nTekst");
        let headings = |path: &str, title: bool| {
            let options = Options { scope: "note".into(), path: path.into(), title, ..Options::for_tests("docx") };
            let docs = super::gather(&root, &options).unwrap();
            docs[0].notes[0].iter().filter(|block| matches!(block, Block::Heading(..))).count()
        };
        assert_eq!([headings("Ime.md", false), headings("Ime.md", true)], [0, 1]);
        assert_eq!([headings("Drugo.md", false), headings("Drugo.md", true)], [1, 1]);
        assert_eq!([headings("Treće.md", false), headings("Treće.md", true)], [1, 2]);

        let made = sources(&root, "vault", "", true).unwrap();
        assert_eq!(made.len(), 1);
        assert_eq!(Some(made[0].name.as_str()), root.file_name().and_then(|name| name.to_str()));
        let names: Vec<_> = made[0].notes.iter().map(|note| note.name.as_str()).collect();
        assert_eq!(names, ["Drugo", "Ime", "Treće"]);
        assert_eq!(made[0].notes[1].content, "Tekst");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unclosed_code_stays_in_its_own_note() {
        let root = tmp();
        write(&root, "1.md", "```\nopen");
        write(&root, "2.md", "# Next");
        let docs = gather(&root, "vault", "", true, false).unwrap();
        let blocks: Vec<_> = docs[0].notes.iter().flatten().collect();
        assert_eq!(blocks.iter().filter(|b| matches!(b, Block::Heading(..))).count(), 3);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn each_note_finds_its_own_images() {
        let root = tmp();
        for path in ["A/x.png", "B/x.png", "slike/y.png"] {
            write(&root, path, "");
        }
        write(&root, "A/1.md", "![](x.png) ![[y.png]]");
        write(&root, "B/2.md", "![](x.png) ![](nema.png)");
        let docs = gather(&root, "vault", "", true, false).unwrap();
        let needed = images_needed(&docs, "docx").unwrap();
        assert_eq!(needed.pictures, ["A/x.png", "slike/y.png", "B/x.png"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pictures_take_the_size_from_the_note() {
        let drawing = Drawing { data: Vec::new(), width: 400.0, height: 200.0 };
        let size = |width, height| drawing.size_for(&Picture { path: String::new(), width, height });
        assert_eq!(size(None, None), (400.0, 200.0));
        assert_eq!(size(Some(100), None), (100.0, 50.0));
        assert_eq!(size(None, Some(50)), (100.0, 50.0));
        assert_eq!(size(Some(10), Some(50)), (10.0, 50.0));
        assert_eq!(fit((400.0, 200.0), (100.0, 100.0)), (100.0, 50.0));
        assert_eq!(fit((40.0, 200.0), (100.0, 100.0)), (20.0, 100.0));
        assert_eq!(fit((40.0, 20.0), (100.0, 100.0)), (40.0, 20.0));
    }

    #[test]
    fn notes_with_the_same_name_export_to_different_files() {
        let names = |rels: &[&str]| {
            unique_names(&rels.iter().map(|r| r.to_string()).collect::<Vec<_>>())
        };
        assert_eq!(
            names(&["A/index.md", "B/Index.md", "solo.md"]),
            ["A - index", "B - Index", "solo"]
        );
        // A note already uses the name another would be given.
        assert_eq!(
            names(&["A - index.md", "A/index.md", "index.md"]),
            ["A - index", "A - index (2)", "index"]
        );
        assert_eq!(names(&["a.markdown", "a.md"]), ["a", "a (2)"]);
    }

    #[test]
    fn unreadable_note_fails_the_export() {
        let root = tmp();
        write(&root, "ok.md", "fine");
        std::fs::write(root.join("bad.md"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(gather(&root, "vault", "", true, false).is_err());
        assert!(gather(&root, "vault", "", false, false).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn gather_vault_separate() {
        let root = tmp();
        write(&root, "A.md", "aaa");
        write(&root, "sub/B.md", "bbb");
        let docs = gather(&root, "vault", "", false, false).unwrap();
        assert_eq!(docs.len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}
