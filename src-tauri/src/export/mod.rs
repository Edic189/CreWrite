//! Built-in export to DOCX / PDF — pure Rust, compiled into the app (no
//! external tools like Pandoc, nothing for the user to install).
//!
//! Markdown is parsed into a tree of blocks ([`blocks`]) and rendered to DOCX
//! ([`docx`]) or PDF ([`pdf`]). What only the webview can draw, it draws
//! beforehand ([`images_needed`]): Mermaid diagrams, the images in the vault (it
//! knows all their formats), formulas, and characters that the PDF fonts lack.

mod blocks;
mod docx;
mod pdf;
mod raster;

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Serialize;

use self::blocks::{Block, Picture, Shown, Span};
use crate::error::{AppError, AppResult};
use crate::markdown;
use crate::vault::{images, note_name, strip_md_ext, tree};

/// One file to export: a note, or several put together.
#[derive(Debug)]
pub struct ExportDoc {
    pub name: String,
    blocks: Vec<Block>,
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

/// Convert `doc` to the bytes of a `format` ("docx" | "pdf") file.
pub fn convert(doc: &ExportDoc, format: &str, images: &Images) -> AppResult<Vec<u8>> {
    match format {
        "pdf" => pdf::render(&doc.blocks, images),
        _ => docx::render(&doc.blocks, images),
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
        blocks::visit(&doc.blocks, &mut |shown| match shown {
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

/// Collect documents to export (see the command for parameter meaning).
pub fn gather(
    root: &Path,
    scope: &str,
    path: &str,
    combine: bool,
    strip_frontmatter: bool,
) -> AppResult<Vec<ExportDoc>> {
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

    let vault_images = OnceCell::new(); // looked up when there is one to find
    let find_picture = |note: &str, src: &str| {
        let known = vault_images.get_or_init(|| images::read_all(root).unwrap_or_default());
        images::find_known(root, known, note, src)
    };

    // Fails on an unreadable note: exporting it as an empty one would look fine
    // until someone opens it. Each is parsed on its own, so that an unclosed code
    // block in one doesn't swallow the notes after it.
    let read = |rel: &str, title: Option<&str>| -> AppResult<Vec<Block>> {
        let abs = root.join(rel);
        let raw = std::fs::read_to_string(&abs).map_err(|e| AppError::io(&abs, e))?;
        let (yaml, body) = markdown::split_frontmatter(&raw);
        let mut out = Vec::new();
        if let Some(title) = title {
            out.push(Block::Heading(1, vec![Span { text: title.to_string(), ..Span::default() }]));
        }
        if let Some(yaml) = yaml.filter(|yaml| !strip_frontmatter && !yaml.trim().is_empty()) {
            out.push(blocks::code_block(yaml, false));
        }
        out.extend(blocks::to_blocks(body, &|src| find_picture(rel, src)));
        Ok(out)
    };

    if !combine {
        return rels
            .iter()
            .zip(unique_names(&rels))
            .map(|(rel, name)| Ok(ExportDoc { name, blocks: read(rel, None)? }))
            .collect();
    }

    let multi = rels.len() > 1;
    let notes = rels
        .iter()
        .map(|rel| read(rel, multi.then(|| note_name(rel))))
        .collect::<AppResult<Vec<_>>>()?;
    let name = match scope {
        "note" => note_name(path).to_string(),
        "folder" if !path.is_empty() => note_name(path).to_string(),
        _ => "vault".to_string(),
    };
    Ok(vec![ExportDoc { name, blocks: notes.into_iter().flatten().collect() }])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(body: &str) -> ExportDoc {
        let blocks = blocks::to_blocks(body, &|src| src.starts_with("pic").then(|| src.to_string()));
        ExportDoc { name: "n".into(), blocks }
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
            docs[0].blocks,
            [
                Block::Heading(1, text("01")),
                Block::Para(text("One")),
                Block::Heading(1, text("02")),
                Block::Para(text("Two")),
            ]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn frontmatter_is_shown_as_written_or_left_out() {
        let root = tmp();
        write(&root, "A.md", "---\ntitle: T\ntags: [a]\n---\nBody");
        let blocks = |strip: bool| gather(&root, "note", "A.md", true, strip).unwrap().remove(0).blocks;
        let body = || Block::Para(vec![Span { text: "Body".into(), ..Span::default() }]);
        assert_eq!(blocks(true), [body()]);
        assert_eq!(
            blocks(false),
            [Block::Code { text: "title: T\ntags: [a]".into(), mermaid: false }, body()]
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unclosed_code_stays_in_its_own_note() {
        let root = tmp();
        write(&root, "1.md", "```\nopen");
        write(&root, "2.md", "# Next");
        let blocks = &gather(&root, "vault", "", true, false).unwrap()[0].blocks;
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
