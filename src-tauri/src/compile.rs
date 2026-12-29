//! Folder "compile": concatenate all notes under a folder into one document.
//!
//! Walks every `.md` under `dir` (recursive, tree order), strips each note's
//! YAML frontmatter, and prefixes it with an `# H1` of its filename. Links and images
//! are changed to lead to the same files from the result. The result
//! typically goes to a file *outside* the folder. The `output` path is excluded
//! so re-compiling never ingests its own result.
//!
//! Tauri-free and unit-tested.

use std::path::Path;

use crate::error::{AppError, AppResult};
use crate::markdown;
use crate::relink::{self, Files};
use crate::vault::{fs_ops, note_name, resolve_in_vault, tree};

/// Compile `dir` into the note `output`. If that note exists, `overwrite` must be
/// set: the usual output, `<folder>.md`, is also a common name for a note the
/// user wrote about that folder.
pub fn compile_to_note(root: &Path, dir: &str, output: &str, overwrite: bool) -> AppResult<()> {
    let compiled = compile_folder(root, dir, output)?;
    if !overwrite && resolve_in_vault(root, output)?.exists() {
        return Err(AppError::AlreadyExists(output.to_string()));
    }
    fs_ops::write_note(root, output, &compiled)
}

/// Build the compiled document for `dir` ("" = whole vault), excluding the
/// `output` path. Returns an error if the folder contains no notes.
fn compile_folder(root: &Path, dir: &str, output: &str) -> AppResult<String> {
    let files = tree::collect_files(root)?; // vault-relative, sorted (tree order)
    let prefix = if dir.is_empty() {
        String::new()
    } else {
        format!("{dir}/")
    };

    let known = Files::new(&files, &tree::collect_images(root).unwrap_or_default());
    let mut sections: Vec<String> = Vec::new();
    for rel in &files {
        if rel == output {
            continue; // never include the compile target itself
        }
        if !prefix.is_empty() && !rel.starts_with(&prefix) {
            continue;
        }

        let abs = root.join(rel);
        let content = std::fs::read_to_string(&abs).map_err(|e| AppError::io(&abs, e))?;
        let relinked = markdown::retarget_links(&content, |target| {
            relink::retarget(target, (rel, &known), (output, &known), str::to_string).unwrap_or(None)
        });
        let content = relinked.unwrap_or(content);
        let body = markdown::body_without_frontmatter(&content).trim();

        let mut section = format!("# {}\n", note_name(rel));
        if !body.is_empty() {
            section.push('\n');
            section.push_str(body);
        }
        sections.push(section);
    }

    if sections.is_empty() {
        let where_ = if dir.is_empty() { "the vault" } else { dir };
        return Err(AppError::NotFound(format!("no notes to compile in {where_}")));
    }

    // Blank line between sections, trailing newline at EOF.
    Ok(format!("{}\n", sections.join("\n\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, content: &str) {
        let abs = root.join(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, content).unwrap();
    }

    fn tmp() -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "crewrite-compile-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn links_lead_to_the_same_notes() {
        let root = tmp();
        write(&root, "k/a.md", "[b](x/b.md) [[b]] [Dom](../Dom.md) [web](https://x.hr/b.md)");
        write(&root, "k/x/b.md", "---\nt: 1\n---\n[a](../a.md#h) [b](b.md)");
        write(&root, "Dom.md", "");
        let out = compile_folder(&root, "k", "k.md").unwrap();
        assert!(out.contains("[b](k/x/b.md) [[b]] [Dom](Dom.md) [web](https://x.hr/b.md)"), "{out}");
        assert!(out.contains("[a](k/a.md#h) [b](k/x/b.md)") && !out.contains("t: 1"), "{out}");

        write(&root, "k/x/s.png", "");
        write(&root, "k/x/b.md", "![s](s.png) ![[s.png]]");
        let out = compile_folder(&root, "k", "k.md").unwrap();
        assert!(out.contains("![s](k/x/s.png) ![[s.png]]"), "{out}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn compiles_recursively_stripping_frontmatter_with_titles() {
        let root = tmp();
        write(&root, "Book/01 Intro.md", "---\ntitle: x\n---\nHello intro.");
        write(&root, "Book/Part/02 Body.md", "Body text.");
        write(&root, "Outside.md", "Should be excluded.");

        let out = compile_folder(&root, "Book", "Book.md").unwrap();
        assert!(out.contains("# 01 Intro\n\nHello intro."));
        assert!(out.contains("# 02 Body\n\nBody text."));
        assert!(!out.contains("title: x")); // frontmatter stripped
        assert!(!out.contains("Should be excluded")); // outside the folder
        // Tree order: "01 Intro" before "02 Body".
        assert!(out.find("01 Intro").unwrap() < out.find("02 Body").unwrap());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn replaces_an_existing_note_only_when_told_to() {
        let root = tmp();
        write(&root, "Knjiga/1.md", "Tekst");
        write(&root, "Knjiga.md", "my own notes");

        let err = compile_to_note(&root, "Knjiga", "Knjiga.md", false).unwrap_err();
        assert!(matches!(err, AppError::AlreadyExists(_)));
        assert_eq!(std::fs::read_to_string(root.join("Knjiga.md")).unwrap(), "my own notes");

        compile_to_note(&root, "Knjiga", "Knjiga.md", true).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("Knjiga.md")).unwrap(), "# 1\n\nTekst\n");
        compile_to_note(&root, "Knjiga", "New.md", false).unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn excludes_the_output_file() {
        let root = tmp();
        write(&root, "Book/a.md", "A");
        write(&root, "Book/Book.md", "stale previous compile");
        // Output lives inside the folder; it must not ingest itself.
        let out = compile_folder(&root, "Book", "Book/Book.md").unwrap();
        assert!(out.contains("# a\n\nA"));
        assert!(!out.contains("stale previous compile"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn errors_when_empty() {
        let root = tmp();
        std::fs::create_dir_all(root.join("Empty")).unwrap();
        assert!(compile_folder(&root, "Empty", "Empty.md").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
