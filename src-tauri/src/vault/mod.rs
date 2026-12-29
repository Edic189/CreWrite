//! Vault domain logic: everything that knows how a "vault" (a plain folder of
//! `.md` files) is laid out on disk.
//!
//! This module is intentionally free of any Tauri types so it can be unit
//! tested in isolation. The `commands` layer is the only place that bridges
//! these functions to the frontend.

#[cfg(any(mobile, test))]
pub mod deleted;
pub mod fs_ops;
pub mod images;
pub mod tree;

use std::path::{Component, Path, PathBuf};

use crate::error::{AppError, AppResult};

/// Resolve a frontend-supplied *relative* path against the vault `root`,
/// guaranteeing the result stays inside the vault.
///
/// Frontend paths are always relative to the vault root and use forward
/// slashes. We reject any component that could escape the vault (`..`, root
/// prefixes, Windows drive/UNC prefixes) *before* touching the filesystem, so
/// this is safe even for paths that don't exist yet (needed for create ops).
pub fn resolve_in_vault(root: &Path, relative: &str) -> AppResult<PathBuf> {
    let trimmed = relative.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidPath("path is empty".into()));
    }

    // Normalize separators so a single check works cross-platform.
    let normalized = trimmed.replace('\\', "/");
    let mut resolved = root.to_path_buf();

    for component in Path::new(&normalized).components() {
        match component {
            // A normal path segment — the only kind we allow.
            Component::Normal(seg) => resolved.push(seg),
            // Ignore a leading "./".
            Component::CurDir => continue,
            // Anything else (.., /, C:\, \\server) is an escape attempt.
            Component::ParentDir
            | Component::RootDir
            | Component::Prefix(_) => {
                return Err(AppError::PathOutsideVault(relative.to_string()));
            }
        }
    }

    // Defense in depth: if the path already exists, canonicalize and re-check
    // that it really lives under the (canonicalized) root. This catches
    // symlinks that point outside the vault.
    if let (Ok(canon_root), Ok(canon_target)) = (root.canonicalize(), resolved.canonicalize()) {
        if !canon_target.starts_with(&canon_root) {
            return Err(AppError::PathOutsideVault(relative.to_string()));
        }
    }

    Ok(resolved)
}

/// Convert an absolute path under `root` back into a forward-slash relative
/// path suitable for the frontend. Returns `None` if `path` is not under root.
pub fn to_relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let s = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(seg) => seg.to_str(),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/");
    Some(s)
}

/// `name` in the form names are compared in: without case, and with accents
/// written one way. macOS can store "č" as "c" plus an accent, which no typed
/// link or search would match.
pub fn name_key(name: &str) -> String {
    compose(name).to_lowercase()
}

/// `text` with each accented letter as one character, the way it is typed.
pub fn compose(text: &str) -> String {
    icu_normalizer::ComposingNormalizerBorrowed::new_nfc().normalize(text).into_owned()
}

/// Whether a path points at a Markdown file (by extension, case-insensitive).
pub fn is_markdown(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase),
        Some(ref ext) if ext == "md" || ext == "markdown"
    )
}

/// `path` without a trailing `.md`/`.markdown` (case-insensitive). Also takes
/// text the user typed, like a wikilink target, so it may hold any characters.
pub fn strip_md_ext(path: &str) -> &str {
    for ext in [".md", ".markdown"] {
        // `get` is None if the cut lands inside a multi-byte character ("š"),
        // where slicing would panic.
        let Some(cut) = path.len().checked_sub(ext.len()) else {
            continue;
        };
        if path.get(cut..).is_some_and(|end| end.eq_ignore_ascii_case(ext)) {
            return &path[..cut];
        }
    }
    path
}

/// Final path segment without its Markdown extension: a note's display name.
pub fn note_name(path: &str) -> &str {
    strip_md_ext(path.rsplit('/').next().unwrap_or(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_extension_from_any_text() {
        assert_eq!(strip_md_ext("a/Note.md"), "a/Note");
        assert_eq!(strip_md_ext("Note.MARKDOWN"), "Note");
        assert_eq!(strip_md_ext("Bilješke.md"), "Bilješke");
        assert_eq!(strip_md_ext("md"), "md");
        assert_eq!(strip_md_ext(""), "");
        assert_eq!(note_name("Škola/Vježba.md"), "Vježba");
        // Every length of multi-byte text, so each possible cut is covered.
        for text in ["Bilješke", "Vježba", "Čaj", "ž", "Plan 🎉", "🎉", "日本語のノート"] {
            assert_eq!(strip_md_ext(text), text);
            for tail in ["", "a", "ab", "abc", "abcd", "abcdefgh"] {
                let longer = format!("{text}{tail}");
                assert_eq!(strip_md_ext(&longer), longer);
            }
        }
    }

    #[test]
    fn rejects_parent_traversal() {
        let root = Path::new("/tmp/vault");
        assert!(resolve_in_vault(root, "../secret.md").is_err());
        assert!(resolve_in_vault(root, "notes/../../etc/passwd").is_err());
    }

    #[test]
    fn rejects_absolute_paths() {
        let root = Path::new("/tmp/vault");
        assert!(resolve_in_vault(root, "/etc/passwd").is_err());
    }

    #[test]
    fn accepts_nested_relative() {
        let root = Path::new("/tmp/vault");
        let p = resolve_in_vault(root, "a/b/c.md").unwrap();
        assert_eq!(p, Path::new("/tmp/vault/a/b/c.md"));
    }

    #[test]
    fn strips_leading_current_dir() {
        let root = Path::new("/tmp/vault");
        let p = resolve_in_vault(root, "./note.md").unwrap();
        assert_eq!(p, Path::new("/tmp/vault/note.md"));
    }
}

/// The folder that `path` is in: "" for the vault itself.
pub fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(folder, _)| folder)
}

/// `path` as seen from `folder`, or None if it leads out of the vault.
pub fn join(folder: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Whether `src` starts like `https:` or `//`. A single letter is a Windows drive.
pub fn is_web_address(src: &str) -> bool {
    let is_scheme = |scheme: &str| {
        scheme.len() > 1
            && scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b))
    };
    src.starts_with("//") || src.split_once(':').is_some_and(|(scheme, _)| is_scheme(scheme))
}
