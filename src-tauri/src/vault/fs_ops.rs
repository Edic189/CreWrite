//! Filesystem CRUD primitives for notes and folders.
//!
//! Every function takes the already-validated vault `root` plus a frontend
//! relative path, runs it through [`resolve_in_vault`] for safety, and then
//! performs the operation with path-tagged error handling.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use super::{is_markdown, resolve_in_vault};
use crate::error::{AppError, AppResult};

/// Replace a file's contents all-or-nothing: whatever fails (full disk, crash,
/// power loss), `path` holds either the old contents or the new ones. Writing in
/// place would empty the file first and could leave it that way.
pub fn write_atomic(path: &Path, content: &[u8]) -> AppResult<()> {
    static COUNTER: AtomicU32 = AtomicU32::new(0);

    // Replace the file a symlink points to, not the link itself.
    let target = if path.is_symlink() {
        path.canonicalize().map_err(|e| AppError::io(path, e))?
    } else {
        path.to_path_buf()
    };
    // Same folder, because a rename only works within one drive. The leading dot
    // keeps it out of the file tree.
    let temp = target.with_file_name(format!(
        ".crewrite-{}-{}.tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));

    let result = write_temp(&target, &temp, content).and_then(|()| std::fs::rename(&temp, &target));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result.map_err(|e| AppError::io(path, e))
}

fn write_temp(target: &Path, temp: &Path, content: &[u8]) -> std::io::Result<()> {
    if target.exists() {
        // Start from a copy so permissions, Finder tags and the creation date
        // survive the replacement.
        std::fs::copy(target, temp)?;
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(temp)?;
    file.write_all(content)?;
    match file.sync_all() {
        // Some network and external drives can't flush on demand.
        Err(e) if !matches!(e.kind(), std::io::ErrorKind::Unsupported | std::io::ErrorKind::InvalidInput) => Err(e),
        _ => Ok(()),
    }
}

/// Read the UTF-8 contents of a Markdown note.
pub fn read_note(root: &Path, relative: &str) -> AppResult<String> {
    let path = resolve_in_vault(root, relative)?;
    if !is_markdown(&path) {
        return Err(AppError::NotMarkdown(relative.to_string()));
    }
    if !path.is_file() {
        return Err(AppError::NotFound(format!("note '{relative}' does not exist")));
    }
    std::fs::read_to_string(&path).map_err(|e| AppError::io(&path, e))
}

/// Write (create or overwrite) a Markdown note's contents.
///
/// Parent directories are created as needed so the UI can save a note into a
/// folder that the user just typed in a "new note" dialog.
pub fn write_note(root: &Path, relative: &str, content: &str) -> AppResult<()> {
    let path = resolve_in_vault(root, relative)?;
    if !is_markdown(&path) {
        return Err(AppError::NotMarkdown(relative.to_string()));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    write_atomic(&path, content.as_bytes())
}

/// Save a note, but only if the file still holds `expected` — the content the
/// editor last read or wrote. Another app (or a sync client) may have changed it
/// since, and overwriting that would silently lose the other version. A missing
/// file is not a conflict: writing it back loses nothing.
pub fn save_note(root: &Path, relative: &str, content: &str, expected: &str) -> AppResult<()> {
    let path = resolve_in_vault(root, relative)?;
    match std::fs::read(&path) {
        Ok(disk) if disk != expected.as_bytes() && disk != content.as_bytes() => {
            return Err(AppError::Conflict(relative.to_string()));
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            return Err(AppError::io(&path, e));
        }
        _ => {}
    }
    write_note(root, relative, content)
}

/// Create a new, empty Markdown note. Fails if it already exists so we never
/// silently clobber the user's work.
pub fn create_note(root: &Path, relative: &str) -> AppResult<()> {
    let path = resolve_in_vault(root, relative)?;
    if !is_markdown(&path) {
        return Err(AppError::NotMarkdown(relative.to_string()));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    match std::fs::File::create_new(&path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(AppError::AlreadyExists(relative.to_string()))
        }
        Err(e) => Err(AppError::io(&path, e)),
    }
}

/// Create a new folder (and any missing ancestors) inside the vault.
pub fn create_folder(root: &Path, relative: &str) -> AppResult<()> {
    let path = resolve_in_vault(root, relative)?;
    std::fs::create_dir_all(&path).map_err(|e| AppError::io(&path, e))
}

/// Rename/move a note or folder within the vault.
pub fn rename_entry(root: &Path, from: &str, to: &str) -> AppResult<()> {
    let from_path = resolve_in_vault(root, from)?;
    let to_path = resolve_in_vault(root, to)?;
    if !from_path.exists() {
        return Err(AppError::NotFound(format!("'{from}' does not exist")));
    }
    if to_path.exists() && !is_same_entry(&from_path, &to_path) {
        return Err(AppError::AlreadyExists(to.to_string()));
    }
    if let Some(parent) = to_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    std::fs::rename(&from_path, &to_path).map_err(|e| AppError::io(&to_path, e))
}

/// Whether two existing paths are one file or folder written differently, as in
/// "note.md" → "Note.md" on a drive that ignores case (the usual on macOS).
fn is_same_entry(a: &Path, b: &Path) -> bool {
    let key = |path: &Path| path.file_name().map(|name| crate::vault::name_key(&name.to_string_lossy()));
    let is_link = |path: &Path| path.is_symlink();
    // Links are left out: a link and what it leads to are two things.
    a.parent() == b.parent()
        && key(a) == key(b)
        && !is_link(a)
        && !is_link(b)
        && matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// "Delete" a note or folder by moving it to the operating-system Trash
/// (recoverable via Finder/Explorer "Put Back").
pub fn delete_entry(root: &Path, relative: &str) -> AppResult<()> {
    let path = resolve_in_vault(root, relative)?;
    if !path.exists() {
        return Err(AppError::NotFound(format!("'{relative}' does not exist")));
    }
    move_to_trash(root, &[path])
}

/// Move files/folders to the folder for deleted ones, as phones have no Trash. It is beside
/// the vault, so it isn't in its Git repository.
#[cfg(mobile)]
pub fn move_to_trash(root: &Path, paths: &[PathBuf]) -> AppResult<()> {
    keep_deleted(root, paths)
}

/// Each deletion gets a folder of its own, named by its time. In it, everything is at the
/// path that it had in the vault.
#[cfg(any(mobile, test))]
fn keep_deleted(root: &Path, paths: &[PathBuf]) -> AppResult<()> {
    let name = root.file_name().unwrap_or_default().to_string_lossy();
    let trash = root.with_file_name(format!("{name}.trash"));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
    let mut time = now.as_millis();
    while trash.join(time.to_string()).exists() {
        time += 1;
    }
    let folder = trash.join(time.to_string());
    for path in paths {
        let relative = path.strip_prefix(root).map_err(|_| AppError::PathOutsideVault(path.display().to_string()))?;
        let kept = folder.join(relative);
        let parent = kept.parent().unwrap_or(&folder);
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
        std::fs::rename(path, &kept).map_err(|e| AppError::io(path, e))?;
    }
    Ok(())
}

/// Move files/folders to the operating-system Trash.
#[cfg(desktop)]
pub fn move_to_trash(_root: &Path, paths: &[PathBuf]) -> AppResult<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let result = trash::delete_all(paths);

    // By default macOS asks Finder to do it, which gives the user "Put Back" but
    // fails if they (or the system) don't let the app control Finder. The direct
    // way needs no permission.
    #[cfg(target_os = "macos")]
    let result = result.or_else(|_| {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut direct = trash::TrashContext::new();
        direct.set_delete_method(DeleteMethod::NsFileManager);
        direct.delete_all(paths.iter().filter(|p| p.is_symlink() || p.exists()))
    });

    result.map_err(|e| AppError::io(&paths[0], std::io::Error::other(e.to_string())))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Unique per call so parallel tests never share (and clobber) a directory.
    fn tmp_vault() -> std::path::PathBuf {
        static COUNTER: AtomicU32 = AtomicU32::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "crewrite-test-{}-{}",
            std::process::id(),
            n
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn create_read_write_roundtrip() {
        let root = tmp_vault();
        create_note(&root, "sub/hello.md").unwrap();
        assert_eq!(read_note(&root, "sub/hello.md").unwrap(), "");
        write_note(&root, "sub/hello.md", "# Hi").unwrap();
        assert_eq!(read_note(&root, "sub/hello.md").unwrap(), "# Hi");
        let _ = std::fs::remove_dir_all(&root);
        // Note: delete is intentionally NOT exercised here — it now moves to the
        // OS Trash, and unit tests shouldn't pollute the developer's Trash.
    }

    #[test]
    fn deleted_notes_are_kept_beside_the_vault() {
        let parent = tmp_vault();
        let root = parent.join("Notes");
        let kept = |path: &str| -> Vec<String> {
            let folders = std::fs::read_dir(parent.join("Notes.trash")).unwrap();
            folders.filter_map(|folder| std::fs::read_to_string(folder.unwrap().path().join(path)).ok()).collect()
        };
        write_note(&root, "Projects/a.md", "first").unwrap();
        keep_deleted(&root, &[root.join("Projects/a.md")]).unwrap();
        assert!(!root.join("Projects/a.md").exists());
        // One with the same name doesn't replace it, not even at the same moment.
        write_note(&root, "Projects/a.md", "second").unwrap();
        write_note(&root, "b.md", "other").unwrap();
        keep_deleted(&root, &[root.join("Projects"), root.join("b.md")]).unwrap();
        let mut both = kept("Projects/a.md");
        both.sort();
        assert_eq!(both, ["first", "second"]);
        assert_eq!(kept("b.md"), ["other"]);
        assert!(root.is_dir() && !root.join("Projects").exists());
        let _ = std::fs::remove_dir_all(&parent);
    }

    #[test]
    fn a_rename_can_change_only_the_case() {
        let root = tmp_vault();
        write_note(&root, "bilješka.md", "x").unwrap();
        write_note(&root, "mapa/a.md", "a").unwrap();
        rename_entry(&root, "bilješka.md", "Bilješka.md").unwrap();
        rename_entry(&root, "mapa", "Mapa").unwrap();
        let mut names: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["Bilješka.md", "Mapa"]);
        assert_eq!(read_note(&root, "Bilješka.md").unwrap(), "x");

        // Any other note in the way still stops it.
        write_note(&root, "other.md", "y").unwrap();
        assert!(rename_entry(&root, "Bilješka.md", "other.md").is_err());
        assert_eq!(read_note(&root, "other.md").unwrap(), "y");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_never_renamed_over_its_target() {
        let root = tmp_vault();
        write_note(&root, "note.md", "x").unwrap();
        std::os::unix::fs::symlink(root.join("note.md"), root.join("link.md")).unwrap();
        assert!(rename_entry(&root, "link.md", "note.md").is_err());
        assert_eq!(read_note(&root, "note.md").unwrap(), "x");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_failed_write_leaves_the_old_contents() {
        let root = tmp_vault();
        write_note(&root, "a.md", "the only copy").unwrap();
        // Writing in place would have emptied the note before noticing.
        let mut locked = std::fs::metadata(&root).unwrap().permissions();
        locked.set_readonly(true);
        std::fs::set_permissions(&root, locked).unwrap();
        let result = write_note(&root, "a.md", "new");
        let mut open = std::fs::metadata(&root).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        open.set_readonly(false);
        std::fs::set_permissions(&root, open).unwrap();

        // Windows ignores read-only on folders, so there the write goes through.
        if result.is_err() {
            assert_eq!(read_note(&root, "a.md").unwrap(), "the only copy");
        }
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1, "no temp file left");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn writing_keeps_permissions_and_symlinks() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp_vault();
        write_note(&root, "real.md", "old").unwrap();
        std::fs::set_permissions(root.join("real.md"), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(root.join("real.md"), root.join("link.md")).unwrap();

        write_note(&root, "link.md", "new").unwrap();
        assert!(root.join("link.md").is_symlink());
        assert_eq!(read_note(&root, "real.md").unwrap(), "new");
        let mode = std::fs::metadata(root.join("real.md")).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn create_never_replaces_an_existing_note() {
        let root = tmp_vault();
        write_note(&root, "a.md", "text").unwrap();
        assert!(matches!(create_note(&root, "a.md"), Err(AppError::AlreadyExists(_))));
        assert_eq!(read_note(&root, "a.md").unwrap(), "text");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn save_refuses_to_overwrite_an_outside_change() {
        let root = tmp_vault();
        write_note(&root, "a.md", "v1").unwrap();

        // Unchanged since we read it: saved.
        save_note(&root, "a.md", "v2", "v1").unwrap();
        assert_eq!(read_note(&root, "a.md").unwrap(), "v2");

        // Changed by someone else: refused, and their version is intact.
        write_note(&root, "a.md", "theirs").unwrap();
        let err = save_note(&root, "a.md", "mine", "v2").unwrap_err();
        assert!(matches!(err, AppError::Conflict(_)));
        assert_eq!(read_note(&root, "a.md").unwrap(), "theirs");

        // Already holds what we're saving: nothing to lose.
        save_note(&root, "a.md", "theirs", "v2").unwrap();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn save_recreates_a_note_deleted_outside() {
        let root = tmp_vault();
        save_note(&root, "gone.md", "mine", "old").unwrap();
        assert_eq!(read_note(&root, "gone.md").unwrap(), "mine");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_missing_errors() {
        // The error path doesn't touch the OS Trash, so it's safe to test.
        let root = tmp_vault();
        assert!(delete_entry(&root, "ghost.md").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_non_markdown() {
        let root = tmp_vault();
        assert!(create_note(&root, "notes.txt").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }
}
