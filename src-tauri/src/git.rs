//! Optional Git versioning for a vault, via libgit2 (the `git2` crate) — compiled
//! into the app, so no system `git` binary is required. Everything here is on this
//! computer: init, status (changed-file count + added/removed line counts), commit-all,
//! discard (restore the working tree to the last commit), and earlier versions
//! (`history`). Only a vault that the user has connected to GitHub is sent there
//! (`sync`).

pub mod history;
pub mod merge;
pub mod sync;
mod transport;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use git2::{Commit, IndexAddOption, Repository, ResetType, Signature, Status, StatusOptions, Tree};
use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::vault::fs_ops;

/// Snapshot of a vault's Git state for the sidebar panel.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    /// The vault is its own Git repository (has a `.git` directory).
    pub is_repo: bool,
    /// At least one commit exists (so "Discard" has a baseline to restore).
    pub has_head: bool,
    /// Number of files changed since the last commit (incl. untracked).
    pub files_changed: u32,
    /// Lines inserted since the last commit.
    pub added: u32,
    /// Lines deleted since the last commit.
    pub removed: u32,
    /// Where the vault is on GitHub, if it is connected.
    pub github: Option<Shared>,
}

/// A vault that is on GitHub too.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shared {
    /// The address of the repository.
    pub url: String,
    /// Commits that GitHub doesn't have yet.
    pub unsent: usize,
    /// Files that are too big for it.
    pub left_out: Vec<String>,
}

fn git_err(e: git2::Error) -> AppError {
    AppError::Git(e.message().to_string())
}

fn open(root: &Path) -> AppResult<Repository> {
    Repository::open(root).map_err(git_err)
}

/// Held by whatever commits or changes files, so that a timed commit can't come in the
/// middle of going back to a version.
fn writing() -> MutexGuard<'static, ()> {
    static WRITING: Mutex<()> = Mutex::new(());
    WRITING.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Inspect the vault's Git state. Only the vault's *own* repo counts — we check
/// for `root/.git` so we don't accidentally report a parent directory's repo.
pub fn status(root: &Path) -> AppResult<GitStatus> {
    if !root.join(".git").exists() {
        return Ok(GitStatus::default()); // is_repo: false
    }
    let repo = open(root)?;
    let has_head = repo.head().is_ok();

    // From the last commit's tree (or from nothing, if there are no commits yet) to the
    // working directory + index = all uncommitted changes.
    let tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let diff = history::compare(&repo, tree.as_ref(), None)?;

    let stats = diff.stats().map_err(git_err)?;
    Ok(GitStatus {
        is_repo: true,
        has_head,
        files_changed: stats.files_changed() as u32,
        added: stats.insertions() as u32,
        removed: stats.deletions() as u32,
        github: sync::link(&repo).map(|link| Shared {
            unsent: sync::unsent(&repo, &link),
            left_out: sync::left_out(&repo),
            url: link.url,
        }),
    })
}

/// Initialize a Git repository at the vault root (no-op if one already exists).
/// Seeds a minimal `.gitignore` so macOS `.DS_Store` files don't add noise.
pub fn init(root: &Path) -> AppResult<()> {
    Repository::init(root).map_err(git_err)?;
    let ignore = root.join(".gitignore");
    if !ignore.exists() {
        let _ = std::fs::write(&ignore, ".DS_Store\n");
    }
    Ok(())
}

/// Stage every change (additions, modifications, and deletions) and commit it. The
/// description may be empty.
pub fn commit_all(root: &Path, title: &str, description: &str) -> AppResult<()> {
    let _lock = writing();
    commit_everything(&open(root)?, format!("{title}\n\n{description}").trim())
}

fn commit_everything(repo: &Repository, message: &str) -> AppResult<()> {
    sync::leave_out_big(repo)?;
    let mut index = repo.index().map_err(git_err)?;
    // An empty pathspec matches ALL files in libgit2 (incl. dotfiles like
    // .gitignore, which the "*" glob misses). add_all stages new/modified
    // (respecting .gitignore); update_all stages deletions of tracked files.
    let all: Vec<&str> = Vec::new();
    index
        .add_all(all.iter(), IndexAddOption::DEFAULT, None)
        .map_err(git_err)?;
    index.update_all(all.iter(), None).map_err(git_err)?;
    index.write().map_err(git_err)?;

    let tree = repo
        .find_tree(index.write_tree().map_err(git_err)?)
        .map_err(git_err)?;
    commit_tree(repo, &tree, message)
}

/// Make `tree` the next version.
fn commit_tree(repo: &Repository, tree: &Tree, message: &str) -> AppResult<()> {
    let sig = signature(repo)?;
    let parent = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    let parents: Vec<&Commit> = parent.iter().collect();
    repo.commit(Some("HEAD"), &sig, &sig, message, tree, &parents)
        .map_err(git_err)?;
    Ok(())
}

/// The repo/global git identity if configured, else a CreWrite default.
fn signature(repo: &Repository) -> AppResult<Signature<'static>> {
    repo.signature().or_else(|_| Signature::now("CreWrite", "crewrite@localhost")).map_err(git_err)
}

/// Files created since the last commit, vault-relative: what [`discard`] moves to
/// the Trash. Any type, including ones the app doesn't show (images, PDFs).
pub fn new_files(root: &Path) -> AppResult<Vec<String>> {
    let repo = open(root)?;
    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .include_ignored(false);
    let statuses = repo.statuses(Some(&mut opts)).map_err(git_err)?;
    Ok(statuses
        .iter()
        // INDEX_NEW: staged but never committed, so a hard reset deletes it too.
        .filter(|entry| entry.status().intersects(Status::WT_NEW | Status::INDEX_NEW))
        .filter_map(|entry| entry.path().map(str::to_string))
        // Leave other repositories inside the vault alone (listed as folders).
        .filter(|rel| {
            std::fs::symlink_metadata(root.join(rel)).is_ok_and(|meta| !meta.is_dir())
        })
        .collect())
}

/// Restore the working tree to the last commit: revert modified/deleted tracked
/// files and move files created since the commit to the Trash. The reverted edits
/// are gone for good, so the frontend confirms first. Errors if there is no
/// commit to restore to.
pub fn discard(root: &Path) -> AppResult<()> {
    let _lock = writing();
    discard_with(root, |paths| fs_ops::move_to_trash(root, paths))
}

/// [`discard`] with a replaceable Trash, so tests don't fill the real one.
fn discard_with(root: &Path, to_trash: impl Fn(&[PathBuf]) -> AppResult<()>) -> AppResult<()> {
    let repo = open(root)?;
    let head_commit = repo
        .head()
        .and_then(|h| h.peel_to_commit())
        .map_err(|_| AppError::Git("nothing to discard — no commit yet".into()))?;

    // First, so that nothing has been touched if it fails.
    let new_files: Vec<PathBuf> = new_files(root)?.iter().map(|rel| root.join(rel)).collect();
    to_trash(&new_files)?;

    // Restore tracked files (revert modifications, bring back deletions).
    repo.reset(head_commit.as_object(), ResetType::Hard, None)
        .map_err(git_err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn tmp() -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!(
            "crewrite-git-{}-{}",
            std::process::id(),
            N.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Renames to "<name>.trashed" outside the vault instead of using the OS Trash.
    fn fake_trash(paths: &[PathBuf]) -> AppResult<()> {
        for path in paths {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let dir = path.ancestors().find(|p| p.join(".git").exists()).unwrap();
            let bin = dir.with_extension("trash");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::rename(path, bin.join(name)).unwrap();
        }
        Ok(())
    }

    #[test]
    fn discard_moves_every_new_file_to_the_trash() {
        let root = tmp();
        init(&root).unwrap();
        std::fs::write(root.join("note.md"), "v1").unwrap();
        commit_all(&root, "first", "").unwrap();

        std::fs::write(root.join("note.md"), "v2").unwrap();
        std::fs::create_dir_all(root.join("slike")).unwrap();
        std::fs::write(root.join("slike/ljetovanje.png"), "png").unwrap();
        std::fs::write(root.join("ugovor.pdf"), "pdf").unwrap();
        // Staged by another tool: a hard reset alone would delete it.
        let repo = Repository::open(&root).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("ugovor.pdf")).unwrap();
        index.write().unwrap();

        let mut listed = new_files(&root).unwrap();
        listed.sort();
        assert_eq!(listed, ["slike/ljetovanje.png", "ugovor.pdf"]);

        // The Trash is unavailable: nothing is lost or reverted.
        let failed = discard_with(&root, |_| Err(AppError::Git("no trash".into())));
        assert!(failed.is_err());
        assert_eq!(std::fs::read_to_string(root.join("note.md")).unwrap(), "v2");
        assert!(root.join("ugovor.pdf").exists());

        discard_with(&root, fake_trash).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("note.md")).unwrap(), "v1");
        let bin = root.with_extension("trash");
        assert_eq!(std::fs::read_to_string(bin.join("ljetovanje.png")).unwrap(), "png");
        assert_eq!(std::fs::read_to_string(bin.join("ugovor.pdf")).unwrap(), "pdf");
        assert!(new_files(&root).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&bin);
    }

    #[test]
    fn init_commit_status_discard_roundtrip() {
        let root = tmp();

        // Not a repo yet.
        assert!(!status(&root).unwrap().is_repo);

        // Init + a file → status shows it as added, no HEAD yet.
        init(&root).unwrap();
        std::fs::write(root.join("note.md"), "hello\nworld\n").unwrap();
        let s = status(&root).unwrap();
        assert!(s.is_repo && !s.has_head);
        assert!(s.added >= 2 && s.files_changed >= 1);

        // Commit → clean tree, HEAD exists.
        commit_all(&root, "first", "").unwrap();
        let s = status(&root).unwrap();
        assert!(s.has_head);
        assert_eq!((s.files_changed, s.added, s.removed), (0, 0, 0));

        // Modify + create → changes show; discard restores the committed state.
        std::fs::write(root.join("note.md"), "hello\nworld\nmore\n").unwrap();
        std::fs::write(root.join("new.md"), "brand new\n").unwrap();
        assert!(status(&root).unwrap().files_changed >= 1);
        discard_with(&root, fake_trash).unwrap();
        let s = status(&root).unwrap();
        assert_eq!((s.files_changed, s.added, s.removed), (0, 0, 0));
        assert_eq!(std::fs::read_to_string(root.join("note.md")).unwrap(), "hello\nworld\n");
        assert!(!root.join("new.md").exists()); // moved to the Trash

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(root.with_extension("trash"));
    }
}
