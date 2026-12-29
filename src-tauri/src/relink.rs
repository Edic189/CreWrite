//! Renaming and moving notes without breaking the links to them.
//!
//! A link names a note by its name or its path, so both renaming and moving can
//! leave it leading nowhere, or to another note of the same name. The path in a
//! Markdown link starts at the note with the link, so it matters where that one is
//! too, and the same goes for images. After the change, every link that no longer
//! leads where it did gets a new target. All other links, and everything around them,
//! stay as they were written.

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::AppResult;
use crate::index::{Found, Resolver};
use crate::markdown::{self, Target};
use crate::vault::{fs_ops, images, note_name, parent, resolve_in_vault, strip_md_ext, to_relative, tree};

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
    /// What to change in the open note, if anything. That one isn't changed on disk:
    /// the editor has its text.
    pub open_links: Option<LinkChanges>,
}

/// Old target → new target, for the links in one note.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct LinkChanges {
    /// Of wikilinks.
    names: HashMap<String, String>,
    /// Of Markdown links.
    files: HashMap<String, String>,
}

impl LinkChanges {
    pub fn get(&self, target: Target) -> Option<String> {
        match target {
            Target::Name(name) => self.names.get(name),
            Target::File(file) => self.files.get(file),
        }
        .cloned()
    }

    fn add(&mut self, target: Target, new: String) {
        match target {
            Target::Name(name) => self.names.insert(name.to_string(), new),
            Target::File(file) => self.files.insert(file.to_string(), new),
        };
    }
}

/// Rename or move a note or folder, and update the links that this would break.
pub fn rename(root: &Path, from: &str, to: &str, open: Option<&OpenNote>) -> AppResult<Relinked> {
    // As the vault's own paths are written.
    let clean = |path: &str| -> AppResult<String> {
        Ok(to_relative(root, &resolve_in_vault(root, path)?).unwrap_or_default())
    };
    let (from, to) = (clean(from)?, clean(to)?);

    let old_paths = tree::collect_readable_files(root)?;
    let images = tree::collect_images(root).unwrap_or_default();
    fs_ops::rename_entry(root, &from, &to)?;
    let all_moved = |paths: &[String]| {
        let mut paths: Vec<String> = paths.iter().map(|path| moved(path, &from, &to)).collect();
        paths.sort();
        paths
    };

    let before = Files::new(&old_paths, &images);
    let after = Files::new(&all_moved(&old_paths), &all_moved(&images));
    let mut out = Relinked::default();

    for old_path in &old_paths {
        let path = &moved(old_path, &from, &to);
        let open = open.filter(|note| moved(&note.path, &from, &to) == *path);
        let content = match open {
            Some(note) => note.content.clone(),
            // Not text, or not readable: nothing in it can be updated.
            None => match std::fs::read_to_string(root.join(path)) {
                Ok(content) => content,
                Err(_) => continue,
            },
        };
        if !["[[", "](", "]:"].iter().any(|link| content.contains(link)) {
            continue;
        }

        let mut links = LinkChanges::default();
        let updated = markdown::retarget_links(&content, |target| {
            let new = retarget(target, (old_path, &before), (path, &after), |there| moved(there, &from, &to));
            let new = new.unwrap_or_else(|Unlinkable| {
                out.unlinkable = true;
                None
            });
            if let Some(new) = &new {
                links.add(target, new.clone());
            }
            new
        });
        let Some(updated) = updated else { continue };
        if open.is_some() {
            out.open_links = Some(links);
        } else if fs_ops::save_note(root, path, &updated, &content).is_ok() {
            out.updated += 1;
        } else {
            out.failed.push(path.clone());
        }
    }
    Ok(out)
}

/// A link leads to `note`, from the note at `from`. `target` is None if it is the same note.
fn leads_to(note: &str, from: &str, target: Option<Target>, notes: &Resolver) -> bool {
    match target {
        None => from == note,
        Some(Target::Name(name)) => notes.resolve(name).as_deref() == Some(note),
        Some(Target::File(file)) => notes.follow(from, file).is_some_and(|(there, _)| there == note),
    }
}

/// What the links to headings of `note` call them, once for each link.
pub fn heading_links(root: &Path, note: &str, open: Option<&OpenNote>) -> AppResult<Vec<String>> {
    let mut found = Vec::new();
    in_all_notes(root, open, |path, content, notes| {
        markdown::rename_headings(content, |target, heading| {
            if leads_to(note, path, target, notes) {
                found.push(heading.to_string());
            }
            None
        });
    })?;
    Ok(found)
}

/// Change what the links to headings of `note` call them, old → new, except in the open
/// note, whose text the editor has.
pub fn rename_headings(
    root: &Path,
    note: &str,
    names: &HashMap<String, String>,
    open: Option<&str>,
) -> AppResult<Relinked> {
    let mut out = Relinked::default();
    in_all_notes(root, None, |path, content, notes| {
        if open == Some(path) {
            return;
        }
        let Some(updated) = with_new_headings(content, path, note, names, notes) else { return };
        if fs_ops::save_note(root, path, &updated, content).is_ok() {
            out.updated += 1;
        } else {
            out.failed.push(path.to_string());
        }
    })?;
    Ok(out)
}

/// [`rename_headings`] for the text of the open note.
pub fn rename_headings_in(
    root: &Path,
    open: &OpenNote,
    note: &str,
    names: &HashMap<String, String>,
) -> AppResult<Option<String>> {
    let paths = tree::collect_readable_files(root)?;
    let notes = Resolver::new(paths.iter().map(String::as_str));
    Ok(with_new_headings(&open.content, &open.path, note, names, &notes))
}

fn with_new_headings(
    content: &str,
    path: &str,
    note: &str,
    names: &HashMap<String, String>,
    notes: &Resolver,
) -> Option<String> {
    markdown::rename_headings(content, |target, heading| {
        names.get(heading).filter(|_| leads_to(note, path, target, notes)).cloned()
    })
}

/// Call `look` with the path and text of each note that can have a link to a heading.
fn in_all_notes(
    root: &Path,
    open: Option<&OpenNote>,
    mut look: impl FnMut(&str, &str, &Resolver),
) -> AppResult<()> {
    let paths = tree::collect_readable_files(root)?;
    let notes = Resolver::new(paths.iter().map(String::as_str));
    for path in &paths {
        let content = match open.filter(|note| note.path == *path) {
            Some(note) => note.content.clone(),
            None => match std::fs::read_to_string(root.join(path)) {
                Ok(content) => content,
                Err(_) => continue, // not text, or not readable
            },
        };
        if content.contains('#') && ["[[", "](", "]:"].iter().any(|link| content.contains(link)) {
            look(path, &content, &notes);
        }
    }
    Ok(())
}

/// Where `path` is after `from` (a note, or a folder it may be in) became `to`.
fn moved(path: &str, from: &str, to: &str) -> String {
    match path.strip_prefix(from) {
        Some("") => to.to_string(),
        Some(rest) if rest.starts_with('/') => format!("{to}{rest}"),
        _ => path.to_string(),
    }
}

/// What links can lead to: the notes and the images in the vault.
pub struct Files {
    notes: Resolver,
    images: Resolver,
}

impl Files {
    /// From their paths, sorted.
    pub fn new(notes: &[String], images: &[String]) -> Self {
        let resolver = |paths: &[String]| Resolver::new(paths.iter().map(String::as_str));
        Self { notes: resolver(notes), images: resolver(images) }
    }
}

/// There is no way to write a link that leads to the file.
#[derive(Debug)]
pub struct Unlinkable;

/// What `target`, in a note at the path and among the files in `from`, has to become
/// for the ones in `to`, where each file is now where `moved` says. None if it still
/// leads to the same file, or never led to any.
pub fn retarget(
    target: Target,
    from: (&str, &Files),
    to: (&str, &Files),
    moved: impl Fn(&str) -> String,
) -> Result<Option<String>, Unlinkable> {
    let ((old_path, before), (path, after)) = (from, to);
    let new = match target {
        Target::Name(name) => {
            let note = before.notes.resolve(name).map(&moved);
            let image = || images::follow(&before.images, old_path, name).map(|(image, _)| moved(image));
            let is_note = note.is_some();
            let Some(file) = note.or_else(image) else { return Ok(None) };
            let leads_there = |target: &str| match is_note {
                true => after.notes.resolve(target) == Some(&file),
                false => images::follow(&after.images, path, target).is_some_and(|(there, _)| there == file),
            };
            if leads_there(name) {
                return Ok(None);
            }
            name_for(&file, name, leads_there)
        }
        Target::File(file) => {
            let note = before.notes.follow(old_path, file).map(|found| (found, &after.notes));
            let is_note = note.is_some();
            let image = || images::follow(&before.images, old_path, file).map(|found| (found, &after.images));
            let Some(((there, found), known)) = note.or_else(image) else { return Ok(None) };
            let there = moved(there);
            let follow = if is_note { Resolver::follow } else { images::follow };
            // Other apps may not look for it as widely, so it must not become harder to
            // find either.
            if follow(known, path, file).is_some_and(|(now, by)| now == there && by <= found) {
                return Ok(None);
            }
            file_for(&there, file, found, path, known)
        }
    };
    new.map(Some).ok_or(Unlinkable)
}

/// A wikilink target for which `leads_there` (to `file`) is true, written the way `old`
/// was: a bare name if that is enough, and with the extension if it had one. None if
/// there is none.
fn name_for(file: &str, old: &str, leads_there: impl Fn(&str) -> bool) -> Option<String> {
    let path = strip_md_ext(file);
    let name = note_name(file);
    let extension = &old[strip_md_ext(old).len()..];
    let [first, second] = if old.contains('/') { [path, name] } else { [name, path] };
    // The last one is for an image that has a namesake next to the note.
    let candidates = [first.to_string(), second.to_string(), format!("/{path}")];
    candidates.into_iter().map(|target| target + extension).find(|target| {
        target.trim() == target
            && !target.contains(['[', ']', '|', '#', '^', '\\', '\n'])
            && leads_there(target)
    })
}

/// A Markdown link target that leads from the note at `from` to `file`, written the
/// way `old` was, which was `found` so. None if there is none.
fn file_for(file: &str, old: &str, found: Found, from: &str, resolver: &Resolver) -> Option<String> {
    let has_extension = strip_md_ext(old) != old;
    let path = if has_extension { file } else { strip_md_ext(file) };
    let as_before = match found {
        Found::FromNote => None,
        Found::InVault if old.starts_with('/') => Some(format!("/{path}")),
        Found::InVault => Some(path.to_string()),
        Found::ByName => path.rsplit('/').next().map(str::to_string),
    };
    as_before
        .into_iter()
        .chain([path_from(parent(from), path)])
        .find(|target| resolver.follow(from, target).is_some_and(|(there, _)| there == file))
}

/// The path that leads from `folder` to `path`, both in the vault.
fn path_from(folder: &str, path: &str) -> String {
    let folders: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    let parts: Vec<&str> = path.split('/').collect();
    let shared = folders.iter().zip(&parts[..parts.len() - 1]).take_while(|(a, b)| a == b).count();
    "../".repeat(folders.len() - shared) + &parts[shared..].join("/")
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

        fn with_images(self, paths: &[&str]) -> Self {
            for path in paths {
                let path = self.0.join(path);
                std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                std::fs::write(path, "x").unwrap();
            }
            self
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
    fn links_follow_a_renamed_heading() {
        let vault = Vault::new(&[
            ("Čaj.md", "[[#Kako se kuha|x]] [tu](#kako-se-kuha) [[#^a]]\n\n## Kako se kuha\n"),
            ("a.md", "[[Čaj#Kako se kuha]] [[ Čaj # Kako se kuha |x]] ![[Čaj#Kako se kuha]] [[Čaj#Drugo]] [[Čaj]]\r\n"),
            ("b.md", "| [[Čaj#Kako se kuha\\|x]] |\n|---|\n\n`[[Čaj#Kako se kuha]]` [[Kava#Kako se kuha]] [[#Kako se kuha]]"),
            ("m/c.md", "[a](../%C4%8Caj.md#kako-se-kuha) [b](<../Čaj.md#Kako se kuha>) [c](../Čaj#Kako%20se%20kuha \"t\")\n\n[d]: ../Čaj.md#kako-se-kuha\n"),
            ("d.md", "---\nrelated: \"[[Čaj#Kako se kuha]]\"\n---\n[x](https://a.hr/Čaj.md#kako-se-kuha) # [[Čaj^Kako se kuha]]"),
            ("Kava.md", "## Kako se kuha"),
        ]);
        let found = heading_links(&vault.0, "Čaj.md", None).unwrap();
        let count = |name: &str| found.iter().filter(|heading| *heading == name).count();
        assert_eq!((count("Kako se kuha"), count("kako-se-kuha"), count("Drugo"), count("^a")), (8, 3, 1, 1));
        assert_eq!(found.len(), 13);

        let names = HashMap::from([
            ("Kako se kuha".to_string(), "Priprema (nova)".to_string()),
            ("kako-se-kuha".to_string(), "priprema-nova".to_string()),
        ]);
        let out = rename_headings(&vault.0, "Čaj.md", &names, Some("a.md")).unwrap();
        assert_eq!((out.updated, out.failed.len()), (4, 0));
        assert_eq!(vault.read("Čaj.md"), "[[#Priprema (nova)|x]] [tu](#priprema-nova) [[#^a]]\n\n## Kako se kuha\n");
        assert!(vault.read("a.md").starts_with("[[Čaj#Kako se kuha]]"), "the editor has it");
        assert_eq!(
            vault.read("b.md"),
            "| [[Čaj#Priprema (nova)\\|x]] |\n|---|\n\n`[[Čaj#Kako se kuha]]` [[Kava#Kako se kuha]] [[#Kako se kuha]]"
        );
        assert_eq!(
            vault.read("m/c.md"),
            "[a](../%C4%8Caj.md#priprema-nova) [b](<../Čaj.md#Priprema (nova)>) [c](../Čaj#Priprema%20%28nova%29 \"t\")\n\n[d]: ../Čaj.md#priprema-nova\n"
        );
        assert_eq!(
            vault.read("d.md"),
            "---\nrelated: \"[[Čaj#Priprema (nova)]]\"\n---\n[x](https://a.hr/Čaj.md#kako-se-kuha) # [[Čaj^Kako se kuha]]"
        );

        let open = OpenNote { path: "a.md".into(), content: vault.read("a.md") };
        assert_eq!(
            rename_headings_in(&vault.0, &open, "Čaj.md", &names).unwrap().unwrap(),
            "[[Čaj#Priprema (nova)]] [[ Čaj # Priprema (nova) |x]] ![[Čaj#Priprema (nova)]] [[Čaj#Drugo]] [[Čaj]]\r\n"
        );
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
        assert_eq!((out.updated, out.failed.len(), out.unlinkable), (5, 0, false));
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
        assert_eq!(vault.read("d.md"), "Čaj, [[Nema]] i [Čaj](Kava.md)");
    }

    #[test]
    fn markdown_links_follow_notes() {
        let vault = Vault::new(&[
            ("x/Plan.md", "[dom](../Dom.md) [dom](/Dom.md) [q](y/Q.md#a) [q]( <y/Q.md> \"t\") [Q](Q.md)"),
            ("x/y/Q.md", "[natrag](../Plan.md) [ja](Q.md) [x](x/Plan.md) [web](https://x.hr/Plan.md)"),
            ("Dom.md", "[p](x/Plan.md) [p](x/Plan) [nema](x/Nema.md) [d][1]\n\n[1]: x/y/Q.md 'q'\n"),
        ]);
        // The note moves, so both the links to it and the links in it change.
        assert_eq!(vault.rename("x/Plan.md", "z/Novi plan (1).md").updated, 3);
        assert_eq!(
            vault.read("z/Novi plan (1).md"),
            "[dom](../Dom.md) [dom](/Dom.md) [q](../x/y/Q.md#a) [q]( <../x/y/Q.md> \"t\") [Q](Q.md)"
        );
        assert_eq!(
            vault.read("x/y/Q.md"),
            "[natrag](../../z/Novi%20plan%20%281%29.md) [ja](Q.md) [x](z/Novi%20plan%20%281%29.md) [web](https://x.hr/Plan.md)"
        );
        assert_eq!(
            vault.read("Dom.md"),
            "[p](z/Novi%20plan%20%281%29.md) [p](z/Novi%20plan%20%281%29) [nema](x/Nema.md) [d][1]\n\n[1]: x/y/Q.md 'q'\n"
        );
        // A folder moves: links within it stay.
        assert_eq!(vault.rename("x/y", "y").updated, 3);
        assert!(vault.read("y/Q.md").starts_with("[natrag](../z/Novi%20plan%20%281%29.md) [ja](Q.md)"));
        assert!(vault.read("Dom.md").ends_with("[1]: y/Q.md 'q'\n"));
        // A name that a wikilink can't have is fine here.
        assert!(!vault.rename("Dom.md", "C# [dom].md").unlinkable);
        assert!(vault.read("z/Novi plan (1).md").starts_with("[dom](../C%23%20[dom].md) [dom](/C%23%20[dom].md)"));
    }

    #[test]
    fn images_stay_in_notes_that_move() {
        let vault = Vault::new(&[
            ("x/a.md", "![s](slike/š%201.png \"t\") ![[slike/š 1.png|300]] ![[š 1.png]] ![](/x/slike/š%201.png) ![](nema.png) ![](https://x.hr/a.png)"),
            ("b.md", "[![s](x/slike/š%201.png)](x/a.md) `![](x/slike/š%201.png)` ![s][r]\n\n[r]: <x/slike/š 1.png>"),
        ])
        .with_images(&["x/slike/š 1.png"]);
        // The note moves away from them.
        assert_eq!(vault.rename("x/a.md", "y/z/a.md").updated, 2);
        assert_eq!(
            vault.read("y/z/a.md"),
            "![s](../../x/slike/š%201.png \"t\") ![[slike/š 1.png|300]] ![[š 1.png]] ![](/x/slike/š%201.png) ![](nema.png) ![](https://x.hr/a.png)"
        );
        // Their folder moves.
        assert_eq!(vault.rename("x/slike", "Sve slike").updated, 2);
        assert_eq!(
            vault.read("y/z/a.md"),
            "![s](../../Sve%20slike/š%201.png \"t\") ![[slike/š 1.png|300]] ![[š 1.png]] ![](/Sve%20slike/š%201.png) ![](nema.png) ![](https://x.hr/a.png)"
        );
        assert_eq!(
            vault.read("b.md"),
            "[![s](Sve%20slike/š%201.png)](y/z/a.md) `![](x/slike/š%201.png)` ![s][r]\n\n[r]: <Sve slike/š 1.png>"
        );
        // A note and its images move together: nothing in it has to change.
        assert_eq!(vault.rename("Sve slike", "y/z/slike").updated, 2);
        let before = vault.read("y/z/a.md");
        assert!(before.starts_with("![s](slike/š%201.png \"t\")"), "{before}");
        assert_eq!(vault.rename("y/z", "w").updated, 2);
        assert_eq!(vault.read("w/a.md"), before.replace("/y/z/", "/w/"));
    }

    #[test]
    fn a_markdown_link_does_not_get_harder_to_find() {
        // By name it would still be found here, but not in other apps.
        let vault = Vault::new(&[("a.md", "[p](Plan.md)"), ("Plan.md", ""), ("b/c.md", "[a](a.md)")]);
        vault.rename("a.md", "x/a.md");
        assert_eq!(vault.read("x/a.md"), "[p](../Plan.md)");
        assert_eq!(vault.read("b/c.md"), "[a](x/a.md)");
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
        let open = OpenNote { path: "a.md".into(), content: "nespremljeno [[Stara|s]] [s](Stara.md)".into() };
        let out = rename(&vault.0, "Stara.md", "Nova.md", Some(&open)).unwrap();
        assert_eq!(out.updated, 1);
        assert_eq!(vault.read("a.md"), "[[Stara]]");
        let changes = out.open_links.unwrap();
        let updated = markdown::retarget_links(&open.content, |target| changes.get(target));
        assert_eq!(updated.unwrap(), "nespremljeno [[Nova|s]] [s](Nova.md)");

        // The open note is the one renamed, and links to itself.
        let open = OpenNote { path: "Nova.md".into(), content: "[[Nova#a]]".into() };
        let out = rename(&vault.0, "Nova.md", "x/Treća.md", Some(&open)).unwrap();
        assert_eq!(out.open_links.unwrap().names["Nova"], "Treća");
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
                        let mut links: Vec<String> = (0..4)
                            .map(|_| format!("[[{}{}]]", dirs[random(4) * random(2)], names[random(4)]))
                            .collect();
                        links.extend((0..4).map(|_| {
                            let start = ["", "", "../", "/"][random(4)];
                            format!("[x](<{start}{}{}.md>)", dirs[random(4) * random(2)], names[random(4)])
                        }));
                        links.extend((0..4).map(|_| {
                            let start = ["", "", "../", "/"][random(4)];
                            let image = format!("{}{}.png", dirs[random(4) * random(2)], names[random(4)]);
                            if random(2) > 0 { format!("![[{image}]]") } else { format!("![](<{start}{image}>)") }
                        }));
                        notes.push((format!("{dir}{name}.md"), links.join("\n")));
                    }
                }
            }
            if notes.is_empty() {
                continue;
            }
            let refs: Vec<(&str, &str)> = notes.iter().map(|(p, c)| (p.as_str(), c.as_str())).collect();
            let mut images: Vec<String> = Vec::new();
            for dir in dirs {
                images.extend(names.iter().filter(|_| random(3) > 1).map(|name| format!("{dir}{name}.png")));
            }
            let images: Vec<&str> = images.iter().map(String::as_str).collect();
            let vault = Vault::new(&refs).with_images(&images);
            let leads_to = |vault: &Vault| -> Vec<(String, Vec<Option<String>>)> {
                let index = crate::index::build(&vault.0).unwrap();
                let files = tree::collect_files(&vault.0).unwrap();
                let image = |path: &str, src: &str| {
                    let src = src.replace('%', "%25");
                    images::find(&vault.0, index.images(), path, &src).map(|path| path.replace(".png", ".image"))
                };
                let lead = |path: &str, link: &str| match link.strip_prefix("[x](<") {
                    None if link.starts_with("![[") => image(path, link.trim_matches(['!', '[', ']'])),
                    None if link.starts_with("![") => {
                        let src = link.trim_start_matches("![](").trim_end_matches(')').trim_matches(['<', '>']);
                        image(path, &percent_encoding::percent_decode_str(src).decode_utf8().unwrap())
                    }
                    Some(file) => index.follow(path, file.strip_suffix(">)").unwrap())?.path,
                    None => index.resolve(link.trim_matches(['[', ']'])),
                };
                files
                    .into_iter()
                    .map(|path| {
                        let text = vault.read(&path);
                        let targets = text.lines().map(|link| lead(&path, link)).collect();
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
