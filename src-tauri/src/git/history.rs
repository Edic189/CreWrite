//! Earlier versions of a vault: what changed in each, and getting them back.
//!
//! Going back never drops anything: what is there now is committed first, and the old
//! contents become a new version on top.

use std::path::Path;

use git2::build::{CheckoutBuilder, TreeUpdateBuilder};
use git2::{Commit, Delta, Diff, DiffFindOptions, DiffOptions, FileMode, Oid, Patch, Repository, Tree};
use serde::{Deserialize, Serialize};

use super::{commit_everything, commit_tree, git_err, open, writing};
use crate::error::{AppError, AppResult};
use crate::vault::{compose, fs_ops, note_name, resolve_in_vault};

/// Versions given at once.
const PAGE: usize = 50;
/// Files of one version whose changes are given, and lines of one file.
const MAX_FILES: usize = 300;
const MAX_LINES: usize = 1000;

/// A version, and the name a file had in it (`None`: the whole vault).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Place {
    pub id: String,
    pub path: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Version {
    #[serde(flatten)]
    pub place: Place,
    pub title: String,
    pub description: String,
    /// When it was committed, in milliseconds since 1970.
    pub time: i64,
    pub files: usize,
    pub added: usize,
    pub removed: usize,
}

#[derive(Debug, Default, Serialize)]
pub struct History {
    /// The newest first.
    pub versions: Vec<Version>,
    /// Where the older ones start.
    pub next: Option<Place>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// The name before, if it was renamed.
    pub old_path: Option<String>,
    /// "new" | "changed" | "deleted"
    pub kind: &'static str,
    pub added: usize,
    pub removed: usize,
    pub is_text: bool,
    /// The changed parts of the text, each with a few lines around it.
    pub parts: Vec<Vec<Line>>,
    /// There are more changed lines than given.
    pub is_cut: bool,
    /// Where the file can be got back from: this version, or the one before if it was
    /// deleted in this one. For changes that aren't committed: the last commit.
    pub source: Option<Place>,
}

/// A line of text, and whether it was added ('+'), removed ('-') or neither (' ').
#[derive(Debug, Serialize)]
pub struct Line(pub char, pub String);

#[derive(Debug, Serialize)]
pub struct Changes {
    pub files: Vec<FileChange>,
    /// How many more files have changed.
    pub more: usize,
}

/// The versions of the vault, or those in which the note `path` changed, also under
/// earlier names. Continues at `from`, the `next` of the ones before.
pub fn history(root: &Path, path: Option<&str>, from: Option<Place>) -> AppResult<History> {
    let repo = open(root)?;
    let Some(head) = head_commit(&repo) else {
        return Ok(History::default());
    };
    let (mut commit, mut path) = match from {
        Some(place) => (find_commit(&repo, &place.id)?, place.path),
        None => {
            let path = path.map(|path| committed_name(&repo, &head, path)).transpose()?;
            (head, path)
        }
    };

    let mut versions = Vec::new();
    loop {
        if versions.len() == PAGE {
            return Ok(History { versions, next: Some(Place { id: commit.id().to_string(), path }) });
        }
        // Only the first parent: what a merge brought is one version, the merge.
        let parent = commit.parent(0).ok();
        let tree = commit.tree().map_err(git_err)?;
        let before = parent.as_ref().map(Commit::tree).transpose().map_err(git_err)?;
        match path.clone() {
            None => versions.push(version(&commit, None, &compare(&repo, before.as_ref(), Some(&tree))?)?),
            Some(name) => {
                let id = |tree: &Tree| tree.get_path(Path::new(&name)).ok().map(|entry| entry.id());
                let old = before.as_ref().and_then(id);
                let new = id(&tree);
                if new.is_some() && new != old {
                    let diff = compare(&repo, before.as_ref(), Some(&tree))?;
                    let index = diff.deltas().position(|delta| new_name(&delta) == name);
                    let mut version = version(&commit, Some(&name), &diff)?;
                    if let Some(index) = index {
                        (version.added, version.removed) = line_counts(&diff, index)?;
                        if old.is_none() {
                            path = old_name(&diff.get_delta(index).unwrap()).or(path);
                        }
                    }
                    versions.push(Version { files: 1, ..version });
                }
            }
        }
        match parent {
            Some(parent) => commit = parent,
            None => return Ok(History { versions, next: None }),
        }
    }
}

/// What changed in a version, or since the last one if `id` is `None`. Only in the file
/// that is called `path` after it, if that is given.
pub fn changes(root: &Path, id: Option<&str>, path: Option<&str>) -> AppResult<Changes> {
    let repo = open(root)?;
    let (before, tree) = match id {
        Some(id) => {
            let commit = find_commit(&repo, id)?;
            (commit.parent(0).ok(), Some(commit.tree().map_err(git_err)?))
        }
        None => (head_commit(&repo), None),
    };
    let old = before.as_ref().map(Commit::tree).transpose().map_err(git_err)?;
    let diff = compare(&repo, old.as_ref(), tree.as_ref())?;

    let mut files = Vec::new();
    let mut more = 0;
    for (index, delta) in diff.deltas().enumerate() {
        if path.is_some_and(|path| compose(path) != compose(&new_name(&delta))) {
            continue;
        }
        if files.len() == MAX_FILES {
            more += 1;
            continue;
        }
        let mut file = file_change(&diff, index)?;
        let earlier = file.old_path.as_ref().unwrap_or(&file.path);
        file.source = match (id, file.kind) {
            (Some(id), "new" | "changed") => Some((id.to_string(), &file.path)),
            (None, "new") => None,
            _ => before.as_ref().map(|commit| (commit.id().to_string(), earlier)),
        }
        .map(|(id, path)| Place { id, path: Some(path.clone()) });
        files.push(file);
    }
    Ok(Changes { files, more })
}

/// The text of a file in a version.
pub fn text(root: &Path, place: &Place) -> AppResult<String> {
    Ok(String::from_utf8_lossy(&contents(&open(root)?, place)?).into_owned())
}

/// Put a file from a version back, as `to`. With `keep`, what `to` holds now and what it
/// gets are both committed; otherwise it is just overwritten. Returns whether it changed.
pub fn restore(root: &Path, place: &Place, to: &str, keep: bool) -> AppResult<bool> {
    let _lock = writing();
    let repo = open(root)?;
    let bytes = contents(&repo, place)?;
    let target = resolve_in_vault(root, to)?;
    if to.split(['/', '\\']).any(|part| part.eq_ignore_ascii_case(".git")) {
        return Err(AppError::InvalidPath(to.to_string()));
    }
    if std::fs::read(&target).is_ok_and(|disk| disk == bytes) {
        return Ok(false);
    }

    let name = note_name(to);
    let title = title(&find_commit(&repo, &place.id)?);
    if keep {
        not_busy(&repo)?;
        commit_file(&repo, root, to, &format!("“{name}” before going back to “{title}”"))?;
    }
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| AppError::io(parent, e))?;
    }
    fs_ops::write_atomic(&target, &bytes)?;
    if keep {
        commit_file(&repo, root, to, &format!("“{name}” back to “{title}”"))?;
    }
    Ok(true)
}

/// Make the whole vault what it was in a version. Returns whether it changed.
pub fn go_back(root: &Path, id: &str) -> AppResult<bool> {
    let _lock = writing();
    let repo = open(root)?;
    not_busy(&repo)?;
    let commit = find_commit(&repo, id)?;
    let tree = commit.tree().map_err(git_err)?;
    let title = title(&commit);

    let head = head_commit(&repo).map(|head| head.tree()).transpose().map_err(git_err)?;
    if compare(&repo, head.as_ref(), None)?.deltas().len() > 0 {
        commit_everything(&repo, &format!("Before going back to “{title}”"))?;
    }
    if head_commit(&repo).is_some_and(|head| head.tree_id() == tree.id()) {
        return Ok(false);
    }
    // Safe: stops before the first change if a file holds something that isn't committed
    // (one that Git ignores, for example).
    repo.checkout_tree(tree.as_object(), Some(CheckoutBuilder::new().safe().overwrite_ignored(false)))
        .map_err(git_err)?;
    commit_tree(&repo, &tree, &format!("Back to “{title}”"))?;
    Ok(true)
}

/// The differences between two trees, with `None` for an empty one before, and for the
/// files on the disk after. A renamed file is one difference, not two.
pub(super) fn compare<'r>(repo: &'r Repository, old: Option<&Tree>, new: Option<&Tree>) -> AppResult<Diff<'r>> {
    let mut opts = DiffOptions::new();
    opts.context_lines(2);
    let mut diff = match new {
        Some(new) => repo.diff_tree_to_tree(old, Some(new), Some(&mut opts)),
        None => {
            // show_untracked_content makes libgit2 read new files' content so their
            // lines count as insertions (not just a changed-file entry).
            opts.include_untracked(true).recurse_untracked_dirs(true).show_untracked_content(true);
            repo.diff_tree_to_workdir_with_index(old, Some(&mut opts))
        }
    }
    .map_err(git_err)?;

    let has = |kinds: &[Delta]| diff.deltas().any(|delta| kinds.contains(&delta.status()));
    if has(&[Delta::Deleted]) && has(&[Delta::Added, Delta::Untracked]) {
        let mut find = DiffFindOptions::new();
        find.renames(true).for_untracked(true).rename_limit(200);
        diff.find_similar(Some(&mut find)).map_err(git_err)?;
    }
    Ok(diff)
}

pub(super) fn head_commit(repo: &Repository) -> Option<Commit<'_>> {
    repo.head().ok()?.peel_to_commit().ok()
}

fn find_commit<'r>(repo: &'r Repository, id: &str) -> AppResult<Commit<'r>> {
    repo.find_commit(Oid::from_str(id).map_err(git_err)?).map_err(git_err)
}

fn title(commit: &Commit) -> String {
    commit.summary().unwrap_or("").to_string()
}

/// What the note `path` is called in the last commit: another name, if it was renamed
/// since, or written with its accents apart.
fn committed_name(repo: &Repository, head: &Commit, path: &str) -> AppResult<String> {
    let tree = head.tree().map_err(git_err)?;
    let is_there = |path: &str| tree.get_path(Path::new(path)).is_ok();
    let composed = compose(path);
    if is_there(&composed) {
        return Ok(composed);
    }
    if is_there(path) {
        return Ok(path.to_string());
    }
    let diff = compare(repo, Some(&tree), None)?;
    let renamed = diff.deltas().find(|delta| compose(&new_name(delta)) == composed);
    Ok(renamed.and_then(|delta| old_name(&delta)).unwrap_or(composed))
}

fn new_name(delta: &git2::DiffDelta) -> String {
    let path = delta.new_file().path().or(delta.old_file().path());
    path.map(|path| path.to_string_lossy().replace('\\', "/")).unwrap_or_default()
}

/// The name before, if the difference is (also) a rename.
fn old_name(delta: &git2::DiffDelta) -> Option<String> {
    let old = delta.old_file().path()?.to_string_lossy().replace('\\', "/");
    (delta.status() == Delta::Renamed).then_some(old)
}

fn version(commit: &Commit, path: Option<&str>, diff: &Diff) -> AppResult<Version> {
    let stats = diff.stats().map_err(git_err)?;
    Ok(Version {
        place: Place { id: commit.id().to_string(), path: path.map(str::to_string) },
        title: title(commit),
        description: commit.body().unwrap_or("").trim().to_string(),
        time: commit.time().seconds() * 1000,
        files: stats.files_changed(),
        added: stats.insertions(),
        removed: stats.deletions(),
    })
}

fn line_counts(diff: &Diff, index: usize) -> AppResult<(usize, usize)> {
    let patch = Patch::from_diff(diff, index).map_err(git_err)?;
    let (_, added, removed) = patch.map_or(Ok((0, 0, 0)), |patch| patch.line_stats()).map_err(git_err)?;
    Ok((added, removed))
}

fn file_change(diff: &Diff, index: usize) -> AppResult<FileChange> {
    let patch = Patch::from_diff(diff, index).map_err(git_err)?;
    let (added, removed) = line_counts(diff, index)?;
    // After the patch was made: only then is it known whether the file is text.
    let delta = diff.get_delta(index).unwrap();
    let mut change = FileChange {
        path: new_name(&delta),
        old_path: old_name(&delta),
        kind: match delta.status() {
            Delta::Added | Delta::Untracked => "new",
            Delta::Deleted => "deleted",
            _ => "changed",
        },
        added,
        removed,
        is_text: patch.as_ref().is_none_or(|patch| !patch.delta().flags().is_binary()),
        parts: Vec::new(),
        is_cut: false,
        source: None,
    };
    let Some(patch) = patch else { return Ok(change) };
    let mut left = MAX_LINES;
    for hunk in 0..patch.num_hunks() {
        let count = patch.num_lines_in_hunk(hunk).map_err(git_err)?;
        let mut part = Vec::new();
        for line in 0..count {
            let line = patch.line_in_hunk(hunk, line).map_err(git_err)?;
            // The other kinds say that the last line has no line break.
            if !matches!(line.origin(), '+' | '-' | ' ') {
                continue;
            }
            if left == 0 {
                change.is_cut = true;
                break;
            }
            left -= 1;
            let text = String::from_utf8_lossy(line.content());
            part.push(Line(line.origin(), text.trim_end_matches(['\n', '\r']).to_string()));
        }
        if !part.is_empty() {
            change.parts.push(part);
        }
    }
    Ok(change)
}

fn contents(repo: &Repository, place: &Place) -> AppResult<Vec<u8>> {
    let path = place.path.as_deref().unwrap_or_default();
    let entry = find_commit(repo, &place.id)?
        .tree()
        .and_then(|tree| tree.get_path(Path::new(path)))
        .map_err(|_| AppError::NotFound(format!("'{path}' isn't in that version")))?;
    // Not a link or another repository, whose contents aren't what a file would hold.
    if ![0o100644, 0o100664, 0o100755].contains(&entry.filemode()) {
        return Err(AppError::Git(format!("'{path}' isn't a file in that version")));
    }
    Ok(repo.find_blob(entry.id()).map_err(git_err)?.content().to_vec())
}

/// A merge or a rebase begun by another program must be ended there first.
pub(super) fn not_busy(repo: &Repository) -> AppResult<()> {
    match repo.state() {
        git2::RepositoryState::Clean => Ok(()),
        _ => Err(AppError::Git("another Git operation (like a merge) isn't finished yet".into())),
    }
}

/// Commit one file as it is on the disk, and nothing else. No commit if it is missing or
/// the same as in the last one.
fn commit_file(repo: &Repository, root: &Path, path: &str, message: &str) -> AppResult<()> {
    let file = root.join(path);
    if !file.is_file() {
        return Ok(());
    }
    let head = head_commit(repo).ok_or_else(|| AppError::Git("no commit yet".into()))?;
    let tree = head.tree().map_err(git_err)?;
    // On macOS, Git writes accented letters as one character.
    let composed = if cfg!(target_os = "macos") { compose(path) } else { path.to_string() };
    let entry = [composed.as_str(), path]
        .into_iter()
        .find_map(|name| Some((name, tree.get_path(Path::new(name)).ok()?)));
    let blob = repo.blob_path(&file).map_err(git_err)?;
    let (name, mode) = match &entry {
        Some((_, entry)) if entry.id() == blob => return Ok(()),
        Some((name, entry)) if entry.filemode() == 0o100755 => (*name, FileMode::BlobExecutable),
        Some((name, _)) => (*name, FileMode::Blob),
        None => (composed.as_str(), FileMode::Blob),
    };

    let updated = TreeUpdateBuilder::new()
        .upsert(name, blob, mode)
        .create_updated(repo, &tree)
        .and_then(|id| repo.find_tree(id))
        .map_err(git_err)?;
    let mut index = repo.index().map_err(git_err)?;
    index.add_path(Path::new(name)).map_err(git_err)?;
    index.write().map_err(git_err)?;
    commit_tree(repo, &updated, message)
}

#[cfg(test)]
mod tests {
    use super::super::{commit_all, init, status, tests::tmp};
    use super::*;

    /// A vault where "plan.md" was written, changed, renamed and changed again.
    fn vault() -> std::path::PathBuf {
        let root = tmp();
        init(&root).unwrap();
        write(&root, "plan.md", "one\ntwo\nthree\nfour\n");
        write(&root, "other.md", "other\n");
        commit_all(&root, "First", "").unwrap();
        write(&root, "plan.md", "one\n2\nthree\nfour\n");
        commit_all(&root, "Second", "With a\n\ndescription").unwrap();
        std::fs::create_dir(root.join("trips")).unwrap();
        std::fs::rename(root.join("plan.md"), root.join("trips/vis.md")).unwrap();
        commit_all(&root, "Third", "").unwrap();
        write(&root, "other.md", "changed\n");
        commit_all(&root, "Fourth", "").unwrap();
        write(&root, "trips/vis.md", "one\n2\nthree\nfour\nfive\n");
        root
    }

    fn write(root: &Path, path: &str, text: &str) {
        std::fs::write(root.join(path), text).unwrap();
    }
    fn read(root: &Path, path: &str) -> String {
        std::fs::read_to_string(root.join(path)).unwrap()
    }
    fn titles(root: &Path, path: Option<&str>) -> Vec<String> {
        history(root, path, None).unwrap().versions.into_iter().map(|v| v.title).collect()
    }
    fn is_clean(root: &Path) -> bool {
        status(root).unwrap().files_changed == 0
    }

    #[test]
    fn versions_of_the_vault_and_of_one_note() {
        let root = vault();
        assert_eq!(titles(&root, None), ["Fourth", "Third", "Second", "First"]);
        let second = &history(&root, None, None).unwrap().versions[2];
        assert_eq!(second.description, "With a\n\ndescription");
        assert_eq!((second.files, second.added, second.removed), (1, 1, 1));

        // Also from before it was renamed.
        let versions = history(&root, Some("trips/vis.md"), None).unwrap().versions;
        let seen: Vec<_> = versions
            .iter()
            .map(|v| (v.title.as_str(), v.place.path.as_deref().unwrap(), v.added, v.removed))
            .collect();
        let want = [("Third", "trips/vis.md", 0, 0), ("Second", "plan.md", 1, 1), ("First", "plan.md", 4, 0)];
        assert_eq!(seen, want);

        // Renamed again, and that isn't committed yet.
        std::fs::rename(root.join("trips/vis.md"), root.join("Šibenik.md")).unwrap();
        assert_eq!(titles(&root, Some("S\u{30c}ibenik.md")), ["Third", "Second", "First"]);
        assert_eq!(status(&root).unwrap().files_changed, 1, "one file, not a new and a deleted one");
        assert!(titles(&root, Some("never-was.md")).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn long_histories_come_in_pages() {
        let root = tmp();
        init(&root).unwrap();
        assert!(titles(&root, None).is_empty(), "no commit yet");
        for number in 0..PAGE + 2 {
            write(&root, "a.md", &format!("{number}\n"));
            commit_all(&root, &format!("v{number}"), "").unwrap();
        }
        for path in [None, Some("a.md")] {
            let first = history(&root, path, None).unwrap();
            assert_eq!(first.versions.len(), PAGE);
            let rest = history(&root, path, first.next).unwrap();
            let titles: Vec<_> = rest.versions.iter().map(|v| v.title.as_str()).collect();
            assert_eq!(titles, ["v1", "v0"]);
            assert!(rest.next.is_none());
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn what_changed_in_a_version_and_since_the_last() {
        let root = vault();
        let versions = history(&root, None, None).unwrap().versions;
        let second = changes(&root, Some(&versions[2].place.id), None).unwrap().files;
        let lines: Vec<_> = second[0].parts[0].iter().map(|l| format!("{}{}", l.0, l.1)).collect();
        assert_eq!(lines, [" one", "-two", "+2", " three", " four"]);

        let third = &changes(&root, Some(&versions[1].place.id), None).unwrap().files[0];
        assert_eq!((third.path.as_str(), third.old_path.as_deref()), ("trips/vis.md", Some("plan.md")));

        std::fs::remove_file(root.join("other.md")).unwrap();
        std::fs::write(root.join("slika.png"), [0u8, 159, 146, 150]).unwrap();
        let now = changes(&root, None, None).unwrap().files;
        let seen: Vec<_> = now.iter().map(|f| (f.path.as_str(), f.kind, f.is_text, f.source.is_some())).collect();
        let want = [
            ("other.md", "deleted", true, true),
            ("slika.png", "new", false, false),
            ("trips/vis.md", "changed", true, true),
        ];
        assert_eq!(seen, want);
        let only = changes(&root, None, Some("trips/vis.md")).unwrap().files;
        assert_eq!(only.len(), 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_note_goes_back_and_nothing_is_lost() {
        let root = vault();
        write(&root, "other.md", "not committed\n");
        let first = history(&root, Some("trips/vis.md"), None).unwrap().versions.pop().unwrap().place;
        assert_eq!(text(&root, &first).unwrap(), "one\ntwo\nthree\nfour\n");

        assert!(restore(&root, &first, "trips/vis.md", true).unwrap());
        assert_eq!(read(&root, "trips/vis.md"), "one\ntwo\nthree\nfour\n");
        assert_eq!(read(&root, "other.md"), "not committed\n");
        assert_eq!(status(&root).unwrap().files_changed, 1, "the other note stays uncommitted");
        let versions = history(&root, Some("trips/vis.md"), None).unwrap().versions;
        assert_eq!(versions[0].title, "“vis” back to “First”");
        assert_eq!(versions[1].title, "“vis” before going back to “First”");
        assert!(text(&root, &versions[1].place).unwrap().ends_with("five\n"));

        assert!(!restore(&root, &first, "trips/vis.md", true).unwrap(), "it is that already");
        assert!(restore(&root, &first, "../out.md", true).is_err());
        assert!(restore(&root, &first, ".git/config", true).is_err());

        // Without `keep`: like discarding, no commits.
        let head = titles(&root, None).len();
        let source = changes(&root, None, Some("other.md")).unwrap().files.remove(0).source.unwrap();
        assert!(restore(&root, &source, "other.md", false).unwrap());
        assert!(is_clean(&root) && titles(&root, None).len() == head);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_deleted_note_can_be_brought_back() {
        let root = vault();
        std::fs::remove_dir_all(root.join("trips")).unwrap();
        commit_all(&root, "Deleted", "").unwrap();
        let id = history(&root, None, None).unwrap().versions.remove(0).place.id;
        let file = changes(&root, Some(&id), None).unwrap().files.remove(0);
        assert_eq!(file.kind, "deleted");
        assert!(restore(&root, &file.source.unwrap(), &file.path, true).unwrap());
        assert_eq!(read(&root, "trips/vis.md"), "one\n2\nthree\nfour\n");
        assert!(is_clean(&root));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_vault_goes_back_and_forth() {
        let root = vault();
        write(&root, "new.md", "since then\n");
        let versions = history(&root, None, None).unwrap().versions;
        assert!(go_back(&root, &versions[3].place.id).unwrap());
        assert_eq!(read(&root, "plan.md"), "one\ntwo\nthree\nfour\n");
        assert_eq!(read(&root, "other.md"), "other\n");
        assert!(!root.join("trips/vis.md").exists() && !root.join("new.md").exists());
        assert!(is_clean(&root));
        assert_eq!(titles(&root, None)[..2], ["Back to “First”", "Before going back to “First”"]);
        assert!(!go_back(&root, &versions[3].place.id).unwrap(), "it is that already");

        let before = history(&root, None, None).unwrap().versions.remove(1).place.id;
        assert!(go_back(&root, &before).unwrap());
        assert!(read(&root, "trips/vis.md").ends_with("five\n"));
        assert_eq!(read(&root, "new.md"), "since then\n");
        assert!(!root.join("plan.md").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn going_back_leaves_ignored_files_alone() {
        let root = vault();
        let first = history(&root, None, None).unwrap().versions.pop().unwrap().place.id;
        // "plan.md" was in the first version. Now it is another file, which Git ignores.
        write(&root, ".gitignore", "plan.md\n");
        write(&root, "plan.md", "mine\n");
        assert!(go_back(&root, &first).is_err());
        assert_eq!(read(&root, "plan.md"), "mine\n");
        assert!(root.join("trips/vis.md").exists(), "nothing else went back either");
        let _ = std::fs::remove_dir_all(&root);
    }
}
