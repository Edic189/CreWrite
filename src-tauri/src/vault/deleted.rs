//! Deleted notes, where the system has no Trash: on phones.
//!
//! They are kept in a folder beside the vault, so they aren't in its Git repository. Each
//! deletion has a folder of its own there, named by its time, in which everything is at the
//! path that it had in the vault.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::error::{AppError, AppResult};

/// What was deleted at once: a note, or a folder with what was in it.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    /// When it was, in milliseconds since 1970. No two have the same.
    pub time: u64,
    /// The files, by the paths that they had.
    pub files: Vec<String>,
}

fn trash_of(root: &Path) -> PathBuf {
    let name = root.file_name().unwrap_or_default().to_string_lossy();
    root.with_file_name(format!("{name}.trash"))
}

/// Move notes and folders of the vault there.
pub fn keep(root: &Path, paths: &[PathBuf]) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let trash = trash_of(root);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut time = now.as_millis();
    while trash.join(time.to_string()).exists() {
        time += 1;
    }
    let folder = trash.join(time.to_string());
    for path in paths {
        let relative = path.strip_prefix(root).map_err(|_| AppError::PathOutsideVault(path.display().to_string()))?;
        move_file(path, &folder.join(relative))?;
    }
    Ok(())
}

/// What has been deleted, the last first.
pub fn list(root: &Path) -> AppResult<Vec<Deletion>> {
    let trash = trash_of(root);
    if !trash.is_dir() {
        return Ok(Vec::new());
    }
    let mut all = Vec::new();
    for entry in std::fs::read_dir(&trash).map_err(|e| AppError::io(&trash, e))?.flatten() {
        let Ok(time) = entry.file_name().to_string_lossy().parse() else { continue };
        let files = files_in(&entry.path())?;
        if !files.is_empty() {
            all.push(Deletion { time, files });
        }
    }
    all.sort_by_key(|deletion| std::cmp::Reverse(deletion.time));
    Ok(all)
}

/// The text of a deleted note.
pub fn read(root: &Path, time: u64, file: &str) -> AppResult<String> {
    super::fs_ops::read_note(&trash_of(root).join(time.to_string()), file)
}

/// Put everything from one deletion back where it was. A file gets another name if there is
/// one with its own by now. Returns where the files are.
pub fn restore(root: &Path, time: u64) -> AppResult<Vec<String>> {
    let folder = trash_of(root).join(time.to_string());
    let mut restored = Vec::new();
    for file in files_in(&folder)? {
        let free = free_path(root, &file);
        move_file(&folder.join(&file), &root.join(&free))?;
        restored.push(free);
    }
    remove(root, time)?;
    Ok(restored)
}

/// Delete for good.
pub fn remove(root: &Path, time: u64) -> AppResult<()> {
    let folder = trash_of(root).join(time.to_string());
    std::fs::remove_dir_all(&folder).map_err(|e| AppError::io(&folder, e))
}

fn move_file(from: &Path, to: &Path) -> AppResult<()> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    std::fs::rename(from, to).map_err(|e| AppError::io(from, e))
}

/// `file`, with a number after its name if that is taken.
fn free_path(root: &Path, file: &str) -> String {
    let (name, ext) = match file.rsplit_once('.') {
        Some((name, ext)) if !ext.contains('/') => (name, format!(".{ext}")),
        _ => (file, String::new()),
    };
    let mut free = file.to_string();
    let mut number = 2;
    while root.join(&free).exists() {
        free = format!("{name} {number}{ext}");
        number += 1;
    }
    free
}

/// All files below a folder, by their paths in it, in order.
fn files_in(folder: &Path) -> AppResult<Vec<String>> {
    fn walk(dir: &Path, prefix: &str, files: &mut Vec<String>) -> AppResult<()> {
        for entry in std::fs::read_dir(dir).map_err(|e| AppError::io(dir, e))? {
            let entry = entry.map_err(|e| AppError::io(dir, e))?;
            let path = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if entry.file_type().map_err(|e| AppError::io(&entry.path(), e))?.is_dir() {
                walk(&entry.path(), &format!("{path}/"), files)?;
            } else {
                files.push(path);
            }
        }
        Ok(())
    }
    let mut files = Vec::new();
    walk(folder, "", &mut files)?;
    files.sort();
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::fs_ops::{read_note, write_note};

    /// A vault in a folder that is there only for this test.
    fn vault(test: &str) -> (PathBuf, PathBuf) {
        let parent = std::env::temp_dir().join(format!("crewrite-deleted-{test}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&parent);
        let root = parent.join("Notes");
        std::fs::create_dir_all(&root).unwrap();
        (parent, root)
    }

    #[test]
    fn what_is_deleted_can_be_read_and_put_back() {
        let (parent, root) = vault("back");
        assert_eq!(list(&root).unwrap(), []);
        write_note(&root, "Projects/a.md", "first").unwrap();
        keep(&root, &[root.join("Projects/a.md")]).unwrap();
        assert!(!root.join("Projects/a.md").exists());

        let all = list(&root).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].files, ["Projects/a.md"]);
        assert_eq!(read(&root, all[0].time, "Projects/a.md").unwrap(), "first");
        assert!(read(&root, all[0].time, "../../Notes/x.md").is_err());

        assert_eq!(restore(&root, all[0].time).unwrap(), ["Projects/a.md"]);
        assert_eq!(read_note(&root, "Projects/a.md").unwrap(), "first");
        assert_eq!(list(&root).unwrap(), []);
        let _ = std::fs::remove_dir_all(&parent);
    }

    #[test]
    fn nothing_is_replaced_by_one_with_the_same_name() {
        let (parent, root) = vault("same");
        // Not among the deleted ones, not even at the same moment.
        for text in ["first", "second"] {
            write_note(&root, "Projects/a.md", text).unwrap();
            write_note(&root, "Projects/v1.0/b.md", text).unwrap();
            keep(&root, &[root.join("Projects")]).unwrap();
            assert!(!root.join("Projects").exists());
        }
        let all = list(&root).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all[0].time > all[1].time);
        assert_eq!(all[0].files, ["Projects/a.md", "Projects/v1.0/b.md"]);

        // Nor in the vault.
        restore(&root, all[1].time).unwrap();
        assert_eq!(restore(&root, all[0].time).unwrap(), ["Projects/a 2.md", "Projects/v1.0/b 2.md"]);
        assert_eq!(read_note(&root, "Projects/a.md").unwrap(), "first");
        assert_eq!(read_note(&root, "Projects/a 2.md").unwrap(), "second");
        let _ = std::fs::remove_dir_all(&parent);
    }

    #[test]
    fn only_what_is_chosen_is_deleted_for_good() {
        let (parent, root) = vault("good");
        for name in ["a.md", "b.md"] {
            write_note(&root, name, name).unwrap();
            keep(&root, &[root.join(name)]).unwrap();
        }
        let all = list(&root).unwrap();
        remove(&root, all[0].time).unwrap();
        assert_eq!(list(&root).unwrap()[0].files, ["a.md"]);
        assert!(remove(&root, all[0].time).is_err());
        let _ = std::fs::remove_dir_all(&parent);
    }
}
