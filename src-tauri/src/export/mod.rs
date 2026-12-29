//! Built-in export to DOCX / PDF — pure Rust, compiled into the app (no
//! external tools like Pandoc, nothing for the user to install).
//!
//! Markdown is parsed into a tree of blocks ([`blocks`]) and rendered to DOCX
//! ([`docx`]) or PDF ([`pdf`]). What only the webview can draw — Mermaid
//! diagrams, and characters the PDF fonts lack — it draws as PNGs beforehand
//! ([`images_needed`]). Those go into **PDF only**: Word shows any character by
//! itself, and gets diagrams as their source text.

mod blocks;
mod docx;
mod pdf;

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Serialize;

use self::blocks::{Block, Span};
use crate::error::{AppError, AppResult};
use crate::markdown;
use crate::vault::{note_name, strip_md_ext, tree};

/// One file to export: a note, or several put together.
#[derive(Debug, Clone)]
pub struct ExportDoc {
    pub name: String,
    sections: Vec<Section>,
}

/// One note within a file. Each is parsed on its own, so that an unclosed code
/// block in one doesn't swallow the notes after it.
#[derive(Debug, Clone, PartialEq)]
struct Section {
    /// Heading to put above it.
    title: Option<String>,
    /// YAML frontmatter, if it is exported.
    properties: Option<String>,
    body: String,
}

impl ExportDoc {
    fn blocks(&self) -> Vec<Block> {
        let mut out = Vec::new();
        for section in &self.sections {
            if let Some(title) = &section.title {
                out.push(Block::Heading(1, vec![Span { text: title.clone(), ..Span::default() }]));
            }
            if let Some(yaml) = &section.properties {
                out.push(blocks::code_block(yaml, false));
            }
            out.extend(blocks::to_blocks(&section.body));
        }
        out
    }
}

/// PNGs drawn by the webview, by what they show.
#[derive(Debug, Default)]
pub struct Images {
    /// Mermaid diagrams, by their trimmed source.
    pub diagrams: HashMap<String, Vec<u8>>,
    /// Characters the PDF fonts lack.
    pub glyphs: HashMap<String, Vec<u8>>,
}

/// What the webview must draw for a PDF of `docs`; the keys of [`Images`].
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImagesNeeded {
    pub diagrams: Vec<String>,
    pub glyphs: Vec<String>,
}

/// Convert `doc` to the bytes of a `format` ("docx" | "pdf") file.
pub fn convert(doc: &ExportDoc, format: &str, images: &Images) -> AppResult<Vec<u8>> {
    match format {
        "pdf" => pdf::render(&doc.blocks(), images),
        _ => docx::render(&doc.blocks()),
    }
}

/// Every diagram and missing character in `docs`, once each, in order.
pub fn images_needed(docs: &[ExportDoc]) -> AppResult<ImagesNeeded> {
    let scanner = pdf::GlyphScanner::new()?;
    let mut needed = ImagesNeeded::default();
    let (mut seen_diagrams, mut seen_glyphs) = (HashSet::new(), HashSet::new());
    for doc in docs {
        blocks::visit(
            &doc.blocks(),
            &mut |text| {
                for glyph in scanner.missing(text) {
                    if seen_glyphs.insert(glyph.to_string()) {
                        needed.glyphs.push(glyph.to_string());
                    }
                }
            },
            &mut |source| {
                let source = source.trim();
                if !source.is_empty() && seen_diagrams.insert(source.to_string()) {
                    needed.diagrams.push(source.to_string());
                }
            },
        );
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

    // Fails on an unreadable note: exporting it as an empty one would look fine
    // until someone opens it.
    let read = |rel: &str, title: Option<&str>| -> AppResult<Section> {
        let abs = root.join(rel);
        let raw = std::fs::read_to_string(&abs).map_err(|e| AppError::io(&abs, e))?;
        let (yaml, body) = markdown::split_frontmatter(&raw);
        Ok(Section {
            title: title.map(str::to_string),
            properties: yaml
                .filter(|yaml| !strip_frontmatter && !yaml.trim().is_empty())
                .map(str::to_string),
            body: body.to_string(),
        })
    };

    if !combine {
        return rels
            .iter()
            .zip(unique_names(&rels))
            .map(|(rel, name)| Ok(ExportDoc { name, sections: vec![read(rel, None)?] }))
            .collect();
    }

    let multi = rels.len() > 1;
    let sections = rels
        .iter()
        .map(|rel| read(rel, multi.then(|| note_name(rel))))
        .collect::<AppResult<_>>()?;
    let name = match scope {
        "note" => note_name(path).to_string(),
        "folder" if !path.is_empty() => note_name(path).to_string(),
        _ => "vault".to_string(),
    };
    Ok(vec![ExportDoc { name, sections }])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(body: &str) -> ExportDoc {
        let section = Section { title: None, properties: None, body: body.to_string() };
        ExportDoc { name: "n".into(), sections: vec![section] }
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

    #[test]
    fn converts_everything_to_valid_containers() {
        let md = "# Title\n\nHello **bold** *italic* ~~old~~ `code` [link](https://x.hr).\n\n\
            - a\n  1. b\n\n     | t |\n     |---|\n     | 1 |\n- [ ] todo\n-\n- # heading\n\n\
            > quote\n> - in it\n\n```\nlet x = 1;\n\n```\n\n---\n\n\
            ```mermaid\ngraph TD; A-->B;\n```\n\n🎉 text\n\n| | |\n|---|---|";
        let mut images = Images::default();
        images.diagrams.insert("graph TD; A-->B;".into(), png(40, 30));
        images.glyphs.insert("🎉".into(), png(20, 20));
        for images in [images, Images::default()] {
            assert_eq!(&convert(&note(md), "docx", &images).unwrap()[..2], b"PK"); // a zip
            assert_eq!(&convert(&note(md), "pdf", &images).unwrap()[..5], b"%PDF-");
        }
        assert_eq!(&convert(&note(""), "pdf", &Images::default()).unwrap()[..5], b"%PDF-");
    }

    #[test]
    fn unreadable_image_does_not_stop_the_export() {
        let mut images = Images::default();
        images.diagrams.insert("graph TD; A-->B;".into(), b"not a png".to_vec());
        let doc = note("```mermaid\ngraph TD; A-->B;\n```");
        assert_eq!(&convert(&doc, "pdf", &images).unwrap()[..5], b"%PDF-");
    }

    #[test]
    fn asks_for_each_picture_once() {
        let docs = [
            note("Čćžšđ „a” — ☑ → 🎉 ❤️ 👨‍👩‍👧 日本\n\n- ```mermaid\n  graph TD;\n  ```\n\n```rust\n//🎉\n```"),
            note("🎉 🇭🇷\n\n```mermaid theme\ngraph TD;\n```"),
        ];
        let needed = images_needed(&docs).unwrap();
        assert_eq!(needed.diagrams, ["graph TD;"]);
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
        let section = |title: &str, body: &str| Section {
            title: Some(title.into()),
            properties: None,
            body: body.into(),
        };
        assert_eq!(docs[0].sections, [section("01", "One"), section("02", "Two")]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn frontmatter_is_shown_as_written_or_left_out() {
        let root = tmp();
        write(&root, "A.md", "---\ntitle: T\ntags: [a]\n---\nBody");
        let blocks = |strip: bool| gather(&root, "note", "A.md", true, strip).unwrap()[0].blocks();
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
        let blocks = gather(&root, "vault", "", true, false).unwrap()[0].blocks();
        assert_eq!(blocks.iter().filter(|b| matches!(b, Block::Heading(..))).count(), 3);
        let _ = std::fs::remove_dir_all(&root);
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
