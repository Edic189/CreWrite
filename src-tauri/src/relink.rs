//! Renaming and moving notes without breaking the `[[wikilinks]]` to them.
//!
//! A link names a note by its name or its path in the vault, so both renaming and
//! moving can leave it leading nowhere, or to another note of the same name. After
//! the change, every link that no longer leads where it did gets a new target. All
//! other links, and everything around them, stay as they were written.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::index::Resolver;
use crate::markdown;
use crate::vault::{fs_ops, note_name, resolve_in_vault, strip_md_ext, to_relative, tree};

/// The note open in the editor, which may have text that isn't saved yet.
#[derive(Debug, Deserialize)]
pub struct OpenNote {
    pub path: String,
    pub content: String,
}

/// What happened to the links when something was renamed.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relinked {
    /// How many notes were changed on disk.
    pub updated: usize,
    /// Notes with links that need changing, but that couldn't be written.
    pub failed: Vec<String>,
    /// The new name can't be written in a link, so some links are broken now.
    pub unlinkable: bool,
    /// Old target → new target, for the links in the open note. That one isn't
    /// changed on disk: the editor has its text.
    pub open_links: HashMap<String, String>,
}

/// Rename or move a note or folder, and update the links that this would break.
pub fn rename(root: &Path, from: &str, to: &str, open: Option<&OpenNote>) -> AppResult<Relinked> {
    // As the vault's own paths are written.
    let clean = |path: &str| -> AppResult<String> {
        Ok(to_relative(root, &resolve_in_vault(root, path)?).unwrap_or_default())
    };
    let (from, to) = (clean(from)?, clean(to)?);

    let old_paths = tree::collect_readable_files(root)?;
    fs_ops::rename_entry(root, &from, &to)?;
    let mut paths: Vec<String> = old_paths.iter().map(|path| moved(path, &from, &to)).collect();
    paths.sort();

    let before = Resolver::new(old_paths.iter().map(String::as_str));
    let after = Resolver::new(paths.iter().map(String::as_str));
    let mut out = Relinked::default();

    for path in &paths {
        let open = open.filter(|note| moved(&note.path, &from, &to) == *path);
        let content = match open {
            Some(note) => note.content.clone(),
            // Not text, or not readable: nothing in it can be updated.
            None => match std::fs::read_to_string(root.join(path)) {
                Ok(content) => content,
                Err(_) => continue,
            },
        };
        if !content.contains("[[") {
            continue;
        }

        let mut links = HashMap::new();
        let updated = markdown::retarget_wikilinks(&content, |target| {
            let note = moved(before.resolve(target)?, &from, &to);
            if after.resolve(target) == Some(&note) {
                return None; // still leads there
            }
            let new = target_for(&note, target, &after);
            match &new {
                Some(new) => drop(links.insert(target.to_string(), new.clone())),
                None => out.unlinkable = true,
            }
            new
        });
        let Some(updated) = updated else { continue };
        if open.is_some() {
            out.open_links = links;
        } else if fs_ops::save_note(root, path, &updated, &content).is_ok() {
            out.updated += 1;
        } else {
            out.failed.push(path.clone());
        }
    }
    Ok(out)
}

/// Where `path` is after `from` (a note, or a folder it may be in) became `to`.
fn moved(path: &str, from: &str, to: &str) -> String {
    match path.strip_prefix(from) {
        Some("") => to.to_string(),
        Some(rest) if rest.starts_with('/') => format!("{to}{rest}"),
        _ => path.to_string(),
    }
}

/// A link target that leads to `note`, written the way `old` was: a bare name if
/// that is enough, and with the extension if it had one. None if there is none.
fn target_for(note: &str, old: &str, resolver: &Resolver) -> Option<String> {
    let path = strip_md_ext(note);
    let name = note_name(note);
    let extension = &old[strip_md_ext(old).len()..];
    let candidates = if old.contains('/') { [path, name] } else { [name, path] };
    candidates
        .into_iter()
        .map(|target| format!("{target}{extension}"))
        .find(|target| {
            target.trim() == target
                && !target.contains(['[', ']', '|', '#', '^', '\\', '\n'])
                && resolver.resolve(target) == Some(note)
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};

    /// A vault on disk, removed at the end of the test.
    struct Vault(std::path::PathBuf);

    impl Vault {
        fn new(notes: &[(&str, &str)]) -> Self {
            static COUNTER: AtomicU32 = AtomicU32::new(0);
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!("crewrite-relink-{}-{n}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            for (path, content) in notes {
                fs_ops::write_note(&root, path, content).unwrap();
            }
            Self(root)
        }

        fn rename(&self, from: &str, to: &str) -> Relinked {
            rename(&self.0, from, to, None).unwrap()
        }

        fn read(&self, path: &str) -> String {
            fs_ops::read_note(&self.0, path).unwrap()
        }
    }

    impl Drop for Vault {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn links_follow_a_renamed_note() {
        let vault = Vault::new(&[
            ("Čaj.md", "sebi: [[Čaj]]"),
            ("a.md", "[[Čaj]] [[čaj|zeleni]] [[Čaj#Kako se kuha|x]] [[ Čaj ]] [[Čaj.md]] ![[Čaj]] [[Čajnik]]\r\n"),
            ("b.md", "| a |\n|---|\n| [[Čaj\\|alias]] |\n\n`[[Čaj]]`\n\n```\n[[Čaj]]\n```\n"),
            ("c.md", "---\nrelated: \"[[Čaj]]\"\n---\nnema"),
            ("d.md", "Čaj, [[Nema]] i [Čaj](Čaj.md)"),
        ]);
        let out = vault.rename("Čaj.md", "Kava.md");
        assert_eq!((out.updated, out.failed.len(), out.unlinkable), (4, 0, false));
        assert_eq!(vault.read("Kava.md"), "sebi: [[Kava]]");
        assert_eq!(
            vault.read("a.md"),
            "[[Kava]] [[Kava|zeleni]] [[Kava#Kako se kuha|x]] [[ Kava ]] [[Kava.md]] ![[Kava]] [[Čajnik]]\r\n"
        );
        assert_eq!(
            vault.read("b.md"),
            "| a |\n|---|\n| [[Kava\\|alias]] |\n\n`[[Čaj]]`\n\n```\n[[Čaj]]\n```\n"
        );
        assert_eq!(vault.read("c.md"), "---\nrelated: \"[[Kava]]\"\n---\nnema");
        assert_eq!(vault.read("d.md"), "Čaj, [[Nema]] i [Čaj](Čaj.md)");
    }

    #[test]
    fn links_change_only_when_they_have_to() {
        let vault = Vault::new(&[
            ("x/Plan.md", ""),
            ("a.md", "[[Plan]] [[x/Plan]]"),
            ("b.md", "[[Plan]] [[plan]]"),
        ]);
        // By name, a note is found in any folder.
        assert_eq!(vault.rename("x/Plan.md", "y/Plan.md").updated, 1);
        assert_eq!(vault.read("a.md"), "[[Plan]] [[y/Plan]]");
        // Moving the folder, and changing only the case of a letter.
        assert_eq!(vault.rename("y", "Arhiva/2026").updated, 1);
        assert_eq!(vault.read("a.md"), "[[Plan]] [[Arhiva/2026/Plan]]");
        assert_eq!(vault.rename("Arhiva/2026/Plan.md", "Arhiva/2026/PLAN.md").updated, 0);
        assert_eq!(vault.read("b.md"), "[[Plan]] [[plan]]");
    }

    #[test]
    fn a_taken_name_does_not_redirect_links() {
        let vault = Vault::new(&[
            ("x/Plan.md", "stari"),
            ("Ideja.md", "novi"),
            ("a.md", "[[Plan]] [[Ideja]]"),
        ]);
        // "Plan" alone now means the note in the main folder.
        vault.rename("Ideja.md", "Plan.md");
        assert_eq!(vault.read("a.md"), "[[x/Plan]] [[Plan]]");
        // The other way round, a bare name isn't enough for the renamed note.
        vault.rename("x/Plan.md", "x/y/Plan.md");
        assert_eq!(vault.read("a.md"), "[[x/y/Plan]] [[Plan]]");
    }

    #[test]
    fn the_open_note_is_left_to_the_editor() {
        let vault = Vault::new(&[("Stara.md", ""), ("a.md", "[[Stara]]"), ("b.md", "[[Stara]]")]);
        let open = OpenNote { path: "a.md".into(), content: "nespremljeno [[Stara|s]]".into() };
        let out = rename(&vault.0, "Stara.md", "Nova.md", Some(&open)).unwrap();
        assert_eq!(out.updated, 1);
        assert_eq!(vault.read("a.md"), "[[Stara]]");
        let updated = markdown::retarget_wikilinks(&open.content, |t| out.open_links.get(t).cloned());
        assert_eq!(updated.unwrap(), "nespremljeno [[Nova|s]]");

        // The open note is the one renamed, and links to itself.
        let open = OpenNote { path: "Nova.md".into(), content: "[[Nova#a]]".into() };
        let out = rename(&vault.0, "Nova.md", "x/Treća.md", Some(&open)).unwrap();
        assert_eq!(out.open_links["Nova"], "Treća");
        assert_eq!(vault.read("b.md"), "[[Treća]]");
    }

    #[test]
    fn says_when_a_name_cannot_be_linked_to() {
        let vault = Vault::new(&[("Jezik.md", ""), ("a.md", "[[Jezik]]")]);
        let out = vault.rename("Jezik.md", "C# osnove.md");
        assert!(out.unlinkable);
        assert_eq!((out.updated, vault.read("a.md")), (0, "[[Jezik]]".into()));
    }

    #[test]
    fn a_failed_rename_changes_nothing() {
        let vault = Vault::new(&[("a.md", "[[b]]"), ("b.md", ""), ("c.md", "")]);
        assert!(rename(&vault.0, "b.md", "c.md", None).is_err());
        assert!(rename(&vault.0, "b.md", "../b.md", None).is_err());
        assert_eq!(vault.read("a.md"), "[[b]]");
    }

    #[test]
    fn every_link_still_leads_where_it_did() {
        // Many notes with few names, so that they often share one.
        let mut seed = 12345u64;
        let mut random = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 33) as usize % n
        };
        let (dirs, names) = (["", "x/", "y/", "x/z/"], ["A", "B", "Č", "a b"]);
        for _ in 0..150 {
            let mut notes: Vec<(String, String)> = Vec::new();
            for dir in dirs {
                for name in names {
                    if random(3) > 0 {
                        let links: Vec<String> = (0..4)
                            .map(|_| format!("[[{}{}]]", dirs[random(4) * random(2)], names[random(4)]))
                            .collect();
                        notes.push((format!("{dir}{name}.md"), links.join("\n")));
                    }
                }
            }
            if notes.is_empty() {
                continue;
            }
            let refs: Vec<(&str, &str)> = notes.iter().map(|(p, c)| (p.as_str(), c.as_str())).collect();
            let vault = Vault::new(&refs);
            let leads_to = |vault: &Vault| -> Vec<(String, Vec<Option<String>>)> {
                let index = crate::index::build(&vault.0).unwrap();
                let files = tree::collect_files(&vault.0).unwrap();
                files
                    .into_iter()
                    .map(|path| {
                        let text = vault.read(&path);
                        let targets = text.lines().map(|l| index.resolve(l.trim_matches(['[', ']']))).collect();
                        (path, targets)
                    })
                    .collect()
            };
            let before = leads_to(&vault);

            let note = &notes[random(notes.len())].0;
            let (from, to) = match random(3) {
                0 => (note.clone(), format!("{}{}.md", dirs[random(4)], names[random(4)])),
                1 => (note.clone(), format!("{}Nova.md", dirs[random(4)])),
                _ => (["x", "y", "x/z"][random(3)].to_string(), ["w", "y/q", "z"][random(3)].to_string()),
            };
            if rename(&vault.0, &from, &to, None).is_err() {
                continue; // no such folder, or the name is taken
            }
            let mut want: Vec<(String, Vec<Option<String>>)> = before
                .into_iter()
                .map(|(path, targets)| {
                    let follow = |path: String| moved(&path, &from, &to);
                    (follow(path), targets.into_iter().map(|t| t.map(follow)).collect())
                })
                .collect();
            want.sort();
            for ((path, want), (got_path, got)) in want.into_iter().zip(leads_to(&vault)) {
                assert_eq!(path, got_path);
                for (want, got) in want.into_iter().zip(got) {
                    // A link that led nowhere may find a note now.
                    assert!(want.is_none() || want == got, "{from} → {to}, in {path}: {want:?}, {got:?}");
                }
            }
        }
    }
}
