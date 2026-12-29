//! The same versions here and on GitHub: getting those from there, putting them together
//! with the ones here, and sending what they don't have.
//!
//! Nothing there is ever overwritten, and nothing here without a commit of it before.

use std::collections::BTreeSet;
use std::path::Path;
use std::time::{Duration, UNIX_EPOCH};

use git2::build::{CheckoutBuilder, RepoBuilder};
use git2::{
    AutotagOption, Commit, Direction, ErrorCode, FetchOptions, Index, IndexEntry, IndexTime, MergeOptions, Oid,
    PushOptions, RemoteCallbacks, Repository, Status, StatusOptions,
};
use serde::{Deserialize, Serialize};

use super::history::{compare, head_commit, not_busy};
use super::merge::{merge, settle, Pick, Piece};
use super::transport::signed;
use super::{commit_everything, git_err, init, open, signature, writing};
use crate::error::{AppError, AppResult};

/// In the configuration of a repository: the remote that CreWrite keeps it the same as. A
/// remote that another program has added is left alone.
const MARK: &str = "crewrite.github";

/// GitHub refuses larger files, and with them the whole version.
const TOO_BIG: u64 = if cfg!(test) { 10_000 } else { 100 << 20 };
const TOO_BIG_NOTE: &str = "# Too big for GitHub, so CreWrite leaves it on this computer:";

/// Where a vault is on GitHub.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    remote: String,
    pub url: String,
    /// The branch there, which can have another name than the one here.
    branch: String,
}

/// A note that both sides changed in the same places.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Clash {
    pub path: String,
    pub pieces: Vec<Piece>,
}

/// What the user decided about the clashes between two versions.
#[derive(Debug, Deserialize)]
pub struct Answer {
    pub ours: String,
    pub theirs: String,
    pub files: Vec<Picks>,
}

#[derive(Debug, Deserialize)]
pub struct Picks {
    pub path: String,
    pub picks: Vec<Pick>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    /// All of it is here: `got` files have changed.
    Same { got: usize },
    /// The user has to choose first. `ours` and `theirs` are the two versions.
    Clashes { ours: String, theirs: String, files: Vec<Clash> },
}

/// Where the vault is on GitHub, if it is connected.
pub fn link(repo: &Repository) -> Option<Link> {
    let config = repo.config().ok()?;
    let remote = config.get_string(MARK).ok()?;
    let url = repo.find_remote(&remote).ok()?.url()?.to_string();
    let local = local_branch(repo).ok()?;
    let branch = config
        .get_string(&format!("branch.{local}.merge"))
        .ok()
        .and_then(|name| name.strip_prefix("refs/heads/").map(str::to_string))
        .unwrap_or(local);
    Some(Link { remote, url, branch })
}

/// The address of GitHub that the vault has from another program, to suggest it.
pub fn known_url(root: &Path, start: &str) -> Option<String> {
    let repo = Repository::open(root).ok()?;
    let names = repo.remotes().ok()?;
    let urls = names.iter().flatten().filter_map(|name| Some(repo.find_remote(name).ok()?.url()?.to_string()));
    urls.into_iter().find(|url| url.starts_with(start))
}

/// How many versions GitHub doesn't have yet.
pub fn unsent(repo: &Repository, link: &Link) -> usize {
    let Some(head) = head_commit(repo) else { return 0 };
    let count = match theirs(repo, link) {
        Some(theirs) => repo.graph_ahead_behind(head.id(), theirs.id()).map(|(ahead, _)| ahead).map_err(git_err),
        None => outgoing(repo, &head, None).map(|commits| commits.len()),
    };
    count.unwrap_or(0)
}

/// Keep the vault the same as the repository at `url` from now on. If that one has files
/// that don't come from this vault, returns how many, and connects it only with `joins`.
/// Nothing is taken or sent yet.
pub fn connect(root: &Path, url: &str, who: (&str, &str), token: Option<&str>, joins: bool) -> AppResult<Option<usize>> {
    if !root.join(".git").exists() {
        init(root)?;
    }
    let repo = open(root)?;
    not_busy(&repo)?;
    let local = local_branch(&repo)?;
    if repo.signature().is_err() {
        // Without a name of their own the versions get the one on GitHub.
        let mut config = repo.config().map_err(git_err)?;
        config.set_str("user.name", who.0).and_then(|()| config.set_str("user.email", who.1)).map_err(git_err)?;
    }

    let same = |other: &str| address(other) == address(url);
    let names = repo.remotes().map_err(git_err)?;
    let names: Vec<&str> = names.iter().flatten().collect();
    let known = names.iter().find(|name| repo.find_remote(name).is_ok_and(|remote| remote.url().is_some_and(same)));
    let (name, is_new) = match known {
        Some(name) => (name.to_string(), false),
        None => {
            let free = ["origin", "github", "crewrite"].iter().find(|name| !names.contains(*name));
            (free.ok_or_else(|| AppError::Git("the repository has too many remotes".into()))?.to_string(), true)
        }
    };
    if is_new {
        repo.remote(&name, url).map_err(git_err)?;
    }
    let result = join(&repo, Link { remote: name.clone(), url: url.to_string(), branch: local.clone() }, token, joins);
    if is_new && !matches!(result, Ok(None)) {
        let _ = disconnect(root);
        let _ = repo.remote_delete(&name);
    }
    result
}

fn join(repo: &Repository, mut link: Link, token: Option<&str>, joins: bool) -> AppResult<Option<usize>> {
    fetch(repo, &link, token)?;
    let mut remote = repo.find_remote(&link.remote).map_err(git_err)?;
    // An empty repository has none. (To ask for the list of them then ends the program.)
    let main = signed(token, || {
        remote.connect(Direction::Fetch)?;
        let main = remote.default_branch();
        remote.disconnect()?;
        Ok(main.ok().and_then(|name| name.as_str().map(str::to_string)))
    })?;
    let start = format!("refs/remotes/{}/", link.remote);
    let names = repo.references_glob(&format!("{start}*")).map_err(git_err)?;
    let branches: Vec<String> = names.flatten().filter_map(|name| Some(name.name()?.strip_prefix(&start)?.to_string())).collect();
    let main = main.and_then(|name| name.strip_prefix("refs/heads/").map(str::to_string));
    let main = main.filter(|name| branches.contains(name)).or_else(|| branches.first().cloned());

    let local = link.branch.clone();
    if let Some(main) = main {
        link.branch = main;
        let head = head_commit(repo);
        let theirs = theirs(repo, &link).ok_or_else(|| AppError::Git(format!("no branch “{}”", link.branch)))?;
        let is_related = head.is_some_and(|head| repo.merge_base(head.id(), theirs.id()).is_ok());
        let tree = theirs.tree().map_err(git_err)?;
        let files = compare_count(repo, None, &tree)?;
        if !is_related && !joins && files > 0 {
            return Ok(Some(files));
        }
    }
    let mut config = repo.config().map_err(git_err)?;
    config
        .set_str(MARK, &link.remote)
        .and_then(|()| config.set_str(&format!("branch.{local}.remote"), &link.remote))
        .and_then(|()| config.set_str(&format!("branch.{local}.merge"), &format!("refs/heads/{}", link.branch)))
        .map_err(git_err)?;
    {
        let _lock = writing();
        commit_if_changed(repo, if head_commit(repo).is_some() { "Before connecting to GitHub" } else { "First version" })?;
    }
    if let Some(head) = head_commit(repo) {
        refuse_big(repo, &outgoing(repo, &head, theirs(repo, &link).as_ref())?)?;
    }
    Ok(None)
}

/// Stop keeping the vault the same. What is here and what is there both stay.
pub fn disconnect(root: &Path) -> AppResult<()> {
    let mut config = open(root)?.config().and_then(|config| config.open_level(git2::ConfigLevel::Local)).map_err(git_err)?;
    match config.remove(MARK) {
        Err(error) if error.code() != ErrorCode::NotFound => Err(git_err(error)),
        _ => Ok(()),
    }
}

/// Make a vault of the repository at `url` in `folder`, which mustn't be there yet.
pub fn copy(url: &str, folder: &Path, who: (&str, &str), token: Option<&str>) -> AppResult<()> {
    if folder.exists() {
        return Err(AppError::AlreadyExists(folder.display().to_string()));
    }
    let result = signed(token, || {
        let mut options = FetchOptions::new();
        options.download_tags(AutotagOption::None);
        RepoBuilder::new().fetch_options(options).clone(url, folder)
    })
    .and_then(|repo| {
        let mut config = repo.config().map_err(git_err)?;
        config.set_str(MARK, "origin").map_err(git_err)?;
        if head_commit(&repo).is_none() {
            // Its main branch can be one that isn't there, while the notes are on another.
            let names = repo.references_glob("refs/remotes/origin/*").map_err(git_err)?;
            let start = "refs/remotes/origin/";
            let branch = names.flatten().find_map(|name| Some(name.name()?.strip_prefix(start)?.to_string()));
            if let Some(branch) = branch.filter(|branch| branch != "HEAD") {
                repo.set_head(&format!("refs/heads/{branch}")).map_err(git_err)?;
                integrate(&repo, &Link { remote: "origin".into(), url: url.into(), branch }, None)?;
            }
        }
        if repo.signature().is_err() {
            config.set_str("user.name", who.0).and_then(|()| config.set_str("user.email", who.1)).map_err(git_err)?;
        }
        if let Some(head) = head_commit(&repo) {
            date_files(&repo, None, &head.tree().map_err(git_err)?)?;
        }
        Ok(())
    });
    if result.is_err() {
        let _ = std::fs::remove_dir_all(folder); // it wasn't there before
    }
    result
}

/// Get what is new on GitHub, but only next to the vault: nothing in it changes. Returns
/// whether there is something for it.
pub fn look(root: &Path, token: Option<&str>) -> AppResult<bool> {
    let repo = open(root)?;
    let link = link(&repo).ok_or_else(not_connected)?;
    fetch(&repo, &link, token)?;
    let Some(theirs) = theirs(&repo, &link) else { return Ok(false) };
    let Some(head) = head_commit(&repo) else { return Ok(true) };
    let (_, behind) = repo.graph_ahead_behind(head.id(), theirs.id()).map_err(git_err)?;
    Ok(behind > 0)
}

/// Put what [`look`] has found together with what is here. Nothing is sent.
pub fn take(root: &Path, answer: Option<&Answer>) -> AppResult<Outcome> {
    let repo = open(root)?;
    let link = link(&repo).ok_or_else(not_connected)?;
    integrate(&repo, &link, answer)
}

/// Send the versions that GitHub doesn't have. `None` if there is something new there, which
/// has to be taken first.
pub fn send(root: &Path, token: Option<&str>) -> AppResult<Option<usize>> {
    let repo = open(root)?;
    let link = link(&repo).ok_or_else(not_connected)?;
    push(&repo, &link, token)
}

/// All of it at once, and how many files came and versions went.
#[cfg(test)]
pub fn sync(root: &Path, token: Option<&str>, answer: Option<&Answer>) -> AppResult<Result<(usize, usize), Outcome>> {
    let repo = open(root)?;
    let link = link(&repo).ok_or_else(not_connected)?;
    let mut got = 0;
    // Another computer can send something between getting and sending.
    for _ in 0..4 {
        fetch(&repo, &link, token)?;
        match integrate(&repo, &link, answer)? {
            Outcome::Same { got: files } => got += files,
            clashes => return Ok(Err(clashes)),
        }
        if let Some(sent) = push(&repo, &link, token)? {
            return Ok(Ok((got, sent)));
        }
    }
    Err(AppError::GitHub("the notes there keep changing. Try again in a moment".into()))
}

fn not_connected() -> AppError {
    AppError::Git("this vault isn't connected to GitHub".into())
}

fn fetch(repo: &Repository, link: &Link, token: Option<&str>) -> AppResult<()> {
    let mut remote = repo.find_remote(&link.remote).map_err(git_err)?;
    signed(token, || {
        let mut options = FetchOptions::new();
        options.download_tags(AutotagOption::None);
        let branches = format!("+refs/heads/*:refs/remotes/{}/*", link.remote);
        remote.fetch(&[branches], Some(&mut options), None)
    })
}

/// Bring what was fetched into the vault.
fn integrate(repo: &Repository, link: &Link, answer: Option<&Answer>) -> AppResult<Outcome> {
    let _lock = writing();
    not_busy(repo)?;
    let same = |got| Ok(Outcome::Same { got });
    let Some(theirs) = theirs(repo, link) else { return same(0) };
    let mut is_committed = false;
    loop {
        let ours = head_commit(repo);
        let is_ahead = |one: Oid, other: Oid| repo.graph_descendant_of(one, other).map_err(git_err);
        let (tree, parents) = match &ours {
            Some(ours) if ours.id() == theirs.id() || is_ahead(ours.id(), theirs.id())? => return same(0),
            Some(ours) if !is_ahead(theirs.id(), ours.id())? => match put_together(repo, ours, &theirs, answer)? {
                Ok(tree) => (repo.find_tree(tree).map_err(git_err)?, vec![ours, &theirs]),
                Err(files) => {
                    return Ok(Outcome::Clashes { ours: ours.id().to_string(), theirs: theirs.id().to_string(), files })
                }
            },
            _ => (theirs.tree().map_err(git_err)?, vec![]),
        };
        // Safe: stops before the first change if a file holds something that isn't committed.
        match repo.checkout_tree(tree.as_object(), Some(CheckoutBuilder::new().safe().overwrite_ignored(false))) {
            Err(error) if error.code() == ErrorCode::Conflict && !is_committed => {
                is_committed = true;
                if commit_if_changed(repo, "Before getting changes from GitHub")? {
                    continue;
                }
                return Err(git_err(error));
            }
            result => result.map_err(git_err)?,
        }
        if parents.is_empty() {
            let branch = format!("refs/heads/{}", local_branch(repo)?);
            repo.reference(&branch, theirs.id(), true, "crewrite: from GitHub").map_err(git_err)?;
        } else {
            let who = signature(repo)?;
            let message = "Put together with the changes from GitHub";
            repo.commit(Some("HEAD"), &who, &who, message, &tree, &parents).map_err(git_err)?;
        }
        let before = ours.map(|ours| ours.tree()).transpose().map_err(git_err)?;
        if let Err(error) = date_files(repo, before.as_ref(), &tree) {
            eprintln!("[crewrite] the notes keep the time when they came: {error}");
        }
        return same(compare_count(repo, before.as_ref(), &tree)?);
    }
}

/// How far back to look for the version that a file is from.
const FAR: usize = 5000;

/// Give the files that differ from `before` the time of the version they came with. Git
/// doesn't, so that in a new copy every note would be from today.
fn date_files(repo: &Repository, before: Option<&git2::Tree>, now: &git2::Tree) -> AppResult<()> {
    let Some(root) = repo.workdir() else { return Ok(()) };
    let diff = repo.diff_tree_to_tree(before, Some(now), None).map_err(git_err)?;
    let mut left: BTreeSet<_> = diff.deltas().filter_map(|delta| delta.new_file().path().map(Path::to_path_buf)).collect();
    let mut walk = repo.revwalk().map_err(git_err)?;
    walk.set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL).and_then(|()| walk.push_head()).map_err(git_err)?;
    for id in walk.take(FAR) {
        let commit = repo.find_commit(id.map_err(git_err)?).map_err(git_err)?;
        if left.is_empty() {
            break;
        }
        if commit.parent_count() > 1 {
            continue; // what is new in it was written before
        }
        let tree = commit.tree().map_err(git_err)?;
        let parent = commit.parent(0).ok().and_then(|parent| parent.tree().ok());
        let time = UNIX_EPOCH + Duration::from_secs(commit.time().seconds().max(0) as u64);
        for delta in repo.diff_tree_to_tree(parent.as_ref(), Some(&tree), None).map_err(git_err)?.deltas() {
            let Some(path) = delta.new_file().path().filter(|path| left.remove(*path)) else { continue };
            // One that is gone, or can't be opened, has no use for a time.
            if let Ok(file) = std::fs::File::options().write(true).open(root.join(path)) {
                let _ = file.set_modified(time);
            }
        }
    }
    // Otherwise Git would read all of them again each time, to see whether they changed.
    let mut index = repo.index().map_err(git_err)?;
    index.update_all(["*"], None).and_then(|()| index.write()).map_err(git_err)
}

/// The files of both versions as one tree, or the clashes that `answer` doesn't decide.
fn put_together(repo: &Repository, ours: &Commit, theirs: &Commit, answer: Option<&Answer>) -> AppResult<Result<Oid, Vec<Clash>>> {
    let mut options = MergeOptions::new();
    options.find_renames(true);
    let mut index = repo.merge_commits(ours, theirs, Some(&options)).map_err(git_err)?;
    // An answer is only for the versions that it was given about.
    let answer = answer.filter(|a| a.ours == ours.id().to_string() && a.theirs == theirs.id().to_string());

    let conflicts: Vec<_> = index.conflicts().and_then(Iterator::collect).map_err(git_err)?;
    let mut clashes = Vec::new();
    let mut files: Vec<IndexEntry> = Vec::new();
    for conflict in conflicts {
        for (entry, stage) in [(&conflict.ancestor, 1), (&conflict.our, 2), (&conflict.their, 3)] {
            if let Some(entry) = entry {
                let _ = index.remove(Path::new(&path_of(entry)), stage);
            }
        }
        let (our, their) = match (conflict.our, conflict.their) {
            (Some(our), Some(their)) => (our, their),
            // Deleted on one side and changed on the other: what was written stays.
            (Some(kept), None) | (None, Some(kept)) => {
                files.push(kept);
                continue;
            }
            (None, None) => continue,
        };
        let path = path_of(&our);
        let text = |id: Oid| Ok::<_, AppError>(String::from_utf8(repo.find_blob(id).map_err(git_err)?.content().to_vec()).ok());
        let base = conflict.ancestor.map(|entry| text(entry.id)).transpose()?.flatten();
        let (Some(our_text), Some(their_text)) = (text(our.id)?.filter(|t| !t.contains('\0')), text(their.id)?) else {
            // Images and the like can't be put together, so there are two of them then.
            files.extend([their, our]);
            continue;
        };
        let pieces = merge(base.as_deref(), &our_text, &their_text)?;
        let picks = answer.and_then(|answer| answer.files.iter().find(|file| file.path == path));
        match settle(&pieces, picks.map_or(&[], |file| &file.picks)) {
            Some(text) => {
                let id = repo.blob(text.as_bytes()).map_err(git_err)?;
                files.push(IndexEntry { id, ..our });
            }
            None => clashes.push(Clash { path, pieces }),
        }
    }
    if !clashes.is_empty() {
        return Ok(Err(clashes));
    }
    // From the last, so that of two with one name the one from here keeps it.
    for entry in files.iter().rev() {
        let path = free_path(&index, &path_of(entry));
        index.add(&settled_entry(entry, path)).map_err(git_err)?;
    }
    index.write_tree_to(repo).map(Ok).map_err(git_err)
}

/// The file of `entry` under another name, and no longer a part of a conflict.
fn settled_entry(entry: &IndexEntry, path: String) -> IndexEntry {
    let time = IndexTime::new(0, 0);
    IndexEntry {
        path: path.into_bytes(),
        id: entry.id,
        mode: entry.mode,
        ctime: time,
        mtime: time,
        dev: 0,
        ino: 0,
        uid: 0,
        gid: 0,
        file_size: 0,
        flags: 0,
        flags_extended: 0,
    }
}

fn path_of(entry: &IndexEntry) -> String {
    String::from_utf8_lossy(&entry.path).into_owned()
}

/// `path`, or with "(GitHub)" after the name if there is such a file.
fn free_path(index: &Index, path: &str) -> String {
    let is_free = |path: &String| index.get_path(Path::new(path), 0).is_none();
    let (stem, ending) = match path.rfind('.').filter(|dot| *dot > path.rfind('/').map_or(0, |slash| slash + 1)) {
        Some(dot) => path.split_at(dot),
        None => (path, ""),
    };
    let names = std::iter::once(path.to_string()).chain((1..).map(|n| match n {
        1 => format!("{stem} (GitHub){ending}"),
        n => format!("{stem} (GitHub {n}){ending}"),
    }));
    names.into_iter().find(is_free).unwrap_or_default()
}

/// Send the versions that aren't there. `None` if something new came there meanwhile.
fn push(repo: &Repository, link: &Link, token: Option<&str>) -> AppResult<Option<usize>> {
    let Some(head) = head_commit(repo) else { return Ok(Some(0)) };
    let commits = outgoing(repo, &head, theirs(repo, link).as_ref())?;
    if commits.is_empty() {
        return Ok(Some(0));
    }
    refuse_big(repo, &commits)?;

    let mut remote = repo.find_remote(&link.remote).map_err(git_err)?;
    let mut refusal = None;
    let result = signed(token, || {
        let mut callbacks = RemoteCallbacks::new();
        callbacks.push_update_reference(|_, status| {
            refusal = status.map(str::to_string);
            Ok(())
        });
        let mut options = PushOptions::new();
        options.remote_callbacks(callbacks);
        // Without a "+" GitHub takes it only if it follows what is there.
        let branch = local_branch(repo).map_err(|error| git2::Error::from_str(&error.to_string()))?;
        match remote.push(&[format!("refs/heads/{branch}:refs/heads/{}", link.branch)], Some(&mut options)) {
            Err(error) if error.code() == ErrorCode::NotFastForward => Ok(false),
            result => result.map(|()| true),
        }
    });
    match (result?, refusal) {
        (false, _) => Ok(None),
        (true, None) => {
            // Known from here on, also where the remote has other rules for its branches.
            let name = format!("refs/remotes/{}/{}", link.remote, link.branch);
            repo.reference(&name, head.id(), true, "crewrite: sent").map_err(git_err)?;
            Ok(Some(commits.len()))
        }
        (true, Some(reason)) if reason.contains("fast-forward") || reason.contains("fetch first") || reason.contains("lock") => Ok(None),
        (true, Some(reason)) => Err(AppError::GitHub(format!("GitHub didn't take the notes: {reason}"))),
    }
}

/// The versions up to `head` that `known` doesn't have.
fn outgoing(repo: &Repository, head: &Commit, known: Option<&Commit>) -> AppResult<Vec<Oid>> {
    let mut walk = repo.revwalk().map_err(git_err)?;
    walk.push(head.id()).map_err(git_err)?;
    if let Some(known) = known {
        walk.hide(known.id()).map_err(git_err)?;
    }
    walk.collect::<Result<_, _>>().map_err(git_err)
}

/// Say which file is too big, instead of having GitHub refuse everything.
fn refuse_big(repo: &Repository, commits: &[Oid]) -> AppResult<()> {
    let odb = repo.odb().map_err(git_err)?;
    let mut seen = BTreeSet::new();
    for id in commits {
        let commit = repo.find_commit(*id).map_err(git_err)?;
        let (tree, before) = (commit.tree().map_err(git_err)?, commit.parent(0).ok().and_then(|parent| parent.tree().ok()));
        for delta in repo.diff_tree_to_tree(before.as_ref(), Some(&tree), None).map_err(git_err)?.deltas() {
            let file = delta.new_file();
            if file.id().is_zero() || !seen.insert(file.id()) {
                continue;
            }
            let size = odb.read_header(file.id()).map_or(0, |(size, _)| size as u64);
            if size > TOO_BIG {
                let path = file.path().map(|path| path.display().to_string()).unwrap_or_default();
                return Err(AppError::GitHub(format!(
                    "“{path}” is larger than 100 MB and in the history of this vault. GitHub doesn't take such files"
                )));
            }
        }
    }
    Ok(())
}

/// In a vault that is on GitHub, have Git ignore new files that are too big for it.
pub fn leave_out_big(repo: &Repository) -> AppResult<()> {
    let (Some(root), Some(_)) = (repo.workdir(), link(repo)) else { return Ok(()) };
    let mut options = StatusOptions::new();
    options.include_untracked(true).recurse_untracked_dirs(true);
    let statuses = repo.statuses(Some(&mut options)).map_err(git_err)?;
    let big: Vec<String> = statuses
        .iter()
        .filter(|entry| entry.status().contains(Status::WT_NEW))
        .filter_map(|entry| entry.path().map(str::to_string))
        .filter(|path| std::fs::metadata(root.join(path)).is_ok_and(|meta| meta.is_file() && meta.len() > TOO_BIG))
        .collect();
    if big.is_empty() {
        return Ok(());
    }
    let list = repo.path().join("info/exclude");
    let mut rules = std::fs::read_to_string(&list).unwrap_or_default();
    if !rules.is_empty() && !rules.ends_with('\n') {
        rules.push('\n');
    }
    for path in big {
        rules += &format!("{TOO_BIG_NOTE}\n/{}\n", escape(&path));
    }
    std::fs::create_dir_all(repo.path().join("info")).and_then(|()| std::fs::write(&list, rules)).map_err(|e| AppError::io(&list, e))
}

/// The files that were left out for their size, and are still there.
pub fn left_out(repo: &Repository) -> Vec<String> {
    let rules = std::fs::read_to_string(repo.path().join("info/exclude")).unwrap_or_default();
    let mut lines = rules.lines();
    let mut paths = Vec::new();
    while lines.any(|line| line == TOO_BIG_NOTE) {
        paths.extend(lines.next().and_then(|rule| rule.strip_prefix('/')).map(unescape));
    }
    paths.retain(|path| repo.workdir().is_some_and(|root| root.join(path).is_file()));
    paths
}

/// A name as a rule of `.gitignore`, where some signs mean something.
fn escape(path: &str) -> String {
    let mut rule: String = path
        .chars()
        .flat_map(|c| if "\\*?[]!# ".contains(c) { vec!['\\', c] } else { vec![c] })
        .collect();
    rule.shrink_to_fit();
    rule
}
fn unescape(rule: &str) -> String {
    let mut chars = rule.chars();
    std::iter::from_fn(|| chars.next().map(|c| if c == '\\' { chars.next().unwrap_or(c) } else { c })).collect()
}

/// Commit what isn't committed. Returns whether there was something.
fn commit_if_changed(repo: &Repository, message: &str) -> AppResult<bool> {
    let head = head_commit(repo).map(|head| head.tree()).transpose().map_err(git_err)?;
    let has_changed = compare(repo, head.as_ref(), None)?.deltas().len() > 0;
    if has_changed {
        commit_everything(repo, message)?;
    }
    Ok(has_changed)
}

fn compare_count(repo: &Repository, old: Option<&git2::Tree>, new: &git2::Tree) -> AppResult<usize> {
    Ok(repo.diff_tree_to_tree(old, Some(new), None).map_err(git_err)?.deltas().len())
}

/// The newest version there, as of the last look.
fn theirs<'r>(repo: &'r Repository, link: &Link) -> Option<Commit<'r>> {
    let name = format!("refs/remotes/{}/{}", link.remote, link.branch);
    repo.find_reference(&name).ok()?.peel_to_commit().ok()
}

/// Also where there is no version yet.
fn local_branch(repo: &Repository) -> AppResult<String> {
    let head = repo.find_reference("HEAD").map_err(git_err)?;
    let name = head.symbolic_target().and_then(|name| name.strip_prefix("refs/heads/"));
    name.map(str::to_string).ok_or_else(|| AppError::Git("the vault is at an earlier version, not on a branch".into()))
}

/// What is the same for two ways to write an address.
fn address(url: &str) -> String {
    let url = url.trim_end_matches('/').to_lowercase();
    url.strip_suffix(".git").map(str::to_string).unwrap_or(url)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::super::{commit_all, status, tests::tmp};
    use super::*;

    const WHO: (&str, &str) = ("ana", "1+ana@users.noreply.github.com");

    /// An empty repository that stands in for the one on GitHub, and its address.
    fn hub() -> (PathBuf, String) {
        let path = tmp();
        Repository::init_bare(&path).unwrap();
        let url = path.display().to_string();
        (path, url)
    }
    fn vault(files: &[(&str, &str)]) -> PathBuf {
        let root = tmp();
        for (path, text) in files {
            write(&root, path, text);
        }
        root
    }
    fn write(root: &Path, path: &str, text: &str) {
        let file = root.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }
    fn read(root: &Path, path: &str) -> String {
        std::fs::read_to_string(root.join(path)).unwrap()
    }
    fn commit(root: &Path, title: &str) {
        commit_all(root, title, "").unwrap();
    }
    type Result_ = Result<(usize, usize), Outcome>;
    fn go(root: &Path) -> Result_ {
        sync(root, None, None).unwrap()
    }
    fn same(got: usize, sent: usize) -> Result_ {
        Ok((got, sent))
    }
    /// The vault on two computers.
    fn two(files: &[(&str, &str)]) -> (PathBuf, PathBuf, PathBuf) {
        let (hub, url) = hub();
        let one = vault(files);
        assert_eq!(connect(&one, &url, WHO, None, false).unwrap(), None);
        assert_eq!(go(&one), same(0, 1));
        let other = tmp();
        std::fs::remove_dir(&other).unwrap();
        copy(&url, &other, WHO, None).unwrap();
        (hub, one, other)
    }
    fn is_same(one: &Path, other: &Path) -> bool {
        let tree = |root: &Path| head_commit(&open(root).unwrap()).unwrap().tree_id();
        assert_eq!((status(one).unwrap().files_changed, status(other).unwrap().files_changed), (0, 0));
        tree(one) == tree(other)
    }

    #[test]
    fn notes_go_there_and_to_another_computer() {
        let (_, one, other) = two(&[("Plan.md", "a\n"), ("Put/Čaj.md", "čaj\n")]);
        assert_eq!(read(&other, "Put/Čaj.md"), "čaj\n");
        assert!(is_same(&one, &other));
        assert_eq!((go(&one), go(&other)), (same(0, 0), same(0, 0)));

        // There and back.
        write(&other, "Novo.md", "x\n");
        std::fs::remove_file(other.join("Plan.md")).unwrap();
        commit(&other, "Laptop");
        let repo = open(&other).unwrap();
        assert_eq!(unsent(&repo, &link(&repo).unwrap()), 1);
        assert_eq!(go(&other), same(0, 1));
        assert_eq!(unsent(&repo, &link(&repo).unwrap()), 0);
        assert!(!look(&other, None).unwrap() && look(&one, None).unwrap());
        assert!(one.join("Plan.md").exists()); // only looked
        assert_eq!(take(&one, None).unwrap(), Outcome::Same { got: 2 });
        assert_eq!(send(&one, None).unwrap(), Some(0));
        assert!(!one.join("Plan.md").exists());
        assert!(is_same(&one, &other));
        // It wasn't in need of a version of its own.
        assert_eq!(head_commit(&open(&one).unwrap()).unwrap().summary(), Some("Laptop"));
    }

    #[test]
    fn notes_come_with_the_time_they_were_written() {
        let (_, url) = hub();
        let one = vault(&[("Stara.md", "s\n"), ("Nova.md", "n\n")]);
        init(&one).unwrap();
        commit(&one, "First");
        // As if that was long ago.
        let repo = open(&one).unwrap();
        let old = git2::Signature::new("ana", "a@b", &git2::Time::new(1_700_000_000, 60)).unwrap();
        head_commit(&repo).unwrap().amend(Some("HEAD"), Some(&old), Some(&old), None, None, None).unwrap();
        write(&one, "Nova.md", "n2\n");
        commit(&one, "Second");
        connect(&one, &url, WHO, None, false).unwrap();
        go(&one).unwrap();

        let other = tmp().join("kopija");
        copy(&url, &other, WHO, None).unwrap();
        let written = |root: &Path, path: &str| std::fs::metadata(root.join(path)).unwrap().modified().unwrap().duration_since(UNIX_EPOCH).unwrap().as_secs();
        assert_eq!(written(&other, "Stara.md"), 1_700_000_000);
        assert!(written(&other, "Nova.md") > 1_700_000_000);
        assert_eq!(status(&other).unwrap().files_changed, 0);
        assert_eq!(read(&other, "Nova.md"), "n2\n");
    }

    #[test]
    fn changes_on_both_are_put_together() {
        let (_, one, other) = two(&[("Plan.md", "1\n2\n3\n4\n5\n"), ("Drugo.md", "d\n")]);
        write(&one, "Plan.md", "1\n2\n3\n4\npet\n");
        write(&one, "Samo ovdje.md", "o\n");
        commit(&one, "Here");
        write(&other, "Plan.md", "jedan\n2\n3\n4\n5\n");
        commit(&other, "There");
        assert_eq!(go(&other), same(0, 1));
        assert_eq!(go(&one), same(1, 2)); // its own version, and the one of both
        assert_eq!(read(&one, "Plan.md"), "jedan\n2\n3\n4\npet\n");
        assert_eq!(go(&other), same(2, 0));
        assert!(is_same(&one, &other));
    }

    #[test]
    fn what_is_not_committed_is_never_overwritten() {
        let (_, one, other) = two(&[("Plan.md", "1\n2\n3\n"), ("Drugo.md", "d\n")]);
        write(&other, "Plan.md", "1\n2\ntri\n");
        write(&other, "Isto.md", "s laptopa\n");
        commit(&other, "There");
        go(&other).unwrap();

        // Another note is being written: that isn't touched, and not committed either.
        write(&one, "Drugo.md", "d\njoš\n");
        assert_eq!(go(&one), same(2, 0));
        assert_eq!((read(&one, "Drugo.md"), read(&one, "Plan.md")), ("d\njoš\n".into(), "1\n2\ntri\n".into()));
        assert_eq!(status(&one).unwrap().files_changed, 1);
        commit(&one, "Mine");
        go(&one).unwrap();

        // The same note, and a new one with the same name.
        write(&one, "Plan.md", "1\n2\ntri\nčetiri\n");
        write(&one, "Novi.md", "ovdje\n");
        go(&other).unwrap();
        write(&other, "Plan.md", "jedan\n2\ntri\n");
        write(&other, "Novi.md", "ovdje\ni ondje\n");
        commit(&other, "There again");
        go(&other).unwrap();
        assert_eq!(go(&one), same(2, 2));
        assert_eq!(read(&one, "Plan.md"), "jedan\n2\ntri\nčetiri\n");
        assert_eq!(read(&one, "Novi.md"), "ovdje\ni ondje\n");
        go(&other).unwrap();
        assert!(is_same(&one, &other));
    }

    #[test]
    fn the_same_place_waits_for_the_user() {
        let (_, one, other) = two(&[("Plan.md", "# P\nstaro\nkraj\n"), ("Čaj.md", "x\n")]);
        write(&one, "Plan.md", "# P\novdje\nkraj\n");
        write(&one, "Čaj.md", "zeleni\n");
        commit(&one, "Here");
        write(&other, "Plan.md", "# P\nondje\nkraj\n");
        write(&other, "Čaj.md", "crni\n");
        write(&other, "Novo.md", "n\n");
        commit(&other, "There");
        go(&other).unwrap();

        let Err(Outcome::Clashes { ours, theirs, files }) = go(&one) else { panic!() };
        assert_eq!(files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["Plan.md", "Čaj.md"]);
        assert_eq!(files[0].pieces.len(), 3);
        // Nothing has changed until then, here or there.
        assert_eq!((read(&one, "Plan.md"), one.join("Novo.md").exists()), ("# P\novdje\nkraj\n".into(), false));
        assert_eq!(go(&other), same(0, 0));

        let picks = |path: &str, pick| Picks { path: path.into(), picks: vec![pick] };
        let mut answer = Answer { ours, theirs, files: vec![picks("Plan.md", Pick::Both)] };
        let Err(Outcome::Clashes { files, .. }) = sync(&one, None, Some(&answer)).unwrap() else { panic!() };
        assert_eq!(files.len(), 1); // the other one
        answer.files.push(picks("Čaj.md", Pick::Theirs));

        // An answer about other versions doesn't count.
        let old = Answer { ours: answer.theirs.clone(), theirs: answer.theirs.clone(), files: vec![] };
        assert!(matches!(sync(&one, None, Some(&old)).unwrap(), Err(Outcome::Clashes { .. })));

        assert_eq!(sync(&one, None, Some(&answer)).unwrap(), same(3, 2));
        assert_eq!((read(&one, "Plan.md"), read(&one, "Čaj.md")), ("# P\novdje\nondje\nkraj\n".into(), "crni\n".into()));
        go(&other).unwrap();
        assert!(is_same(&one, &other));
    }

    #[test]
    fn what_was_changed_stays_although_the_other_side_deleted_it() {
        let (_, one, other) = two(&[("A.md", "a\n"), ("B.md", "b\n"), ("Slika.png", "\0prva")]);
        std::fs::remove_file(one.join("A.md")).unwrap();
        write(&one, "B.md", "b ovdje\n");
        write(&one, "Slika.png", "\0ovdje");
        commit(&one, "Here");
        write(&other, "A.md", "a ondje\n");
        std::fs::remove_file(other.join("B.md")).unwrap();
        write(&other, "Slika.png", "\0ondje");
        commit(&other, "There");
        go(&other).unwrap();
        go(&one).unwrap();
        assert_eq!((read(&one, "A.md"), read(&one, "B.md")), ("a ondje\n".into(), "b ovdje\n".into()));
        assert_eq!((read(&one, "Slika.png"), read(&one, "Slika (GitHub).png")), ("\0ovdje".into(), "\0ondje".into()));
        go(&other).unwrap();
        assert!(is_same(&one, &other));
    }

    #[test]
    fn a_repository_with_other_files_asks_first() {
        let (_, url) = hub();
        let first = vault(&[("README.md", "# notes\n"), ("Plan.md", "tuđi\n")]);
        connect(&first, &url, WHO, None, false).unwrap();
        go(&first).unwrap();

        let mine = vault(&[("Plan.md", "moj\n"), ("Drugo.md", "d\n")]);
        init(&mine).unwrap();
        assert_eq!(connect(&mine, &url, WHO, None, false).unwrap(), Some(3)); // with .gitignore
        let repo = open(&mine).unwrap();
        assert!(link(&repo).is_none() && repo.remotes().unwrap().is_empty() && head_commit(&repo).is_none());

        assert_eq!(connect(&mine, &url, WHO, None, true).unwrap(), None);
        let Err(Outcome::Clashes { ours, theirs, files }) = go(&mine) else { panic!() };
        assert_eq!(files[0].path, "Plan.md");
        let answer = Answer { ours, theirs, files: vec![Picks { path: "Plan.md".into(), picks: vec![Pick::Ours] }] };
        assert_eq!(sync(&mine, None, Some(&answer)).unwrap(), same(1, 2));
        assert_eq!((read(&mine, "Plan.md"), read(&mine, "README.md")), ("moj\n".into(), "# notes\n".into()));

        // The same vault again, after it was disconnected.
        disconnect(&mine).unwrap();
        disconnect(&mine).unwrap();
        assert!(link(&repo).is_none());
        assert!(sync(&mine, None, None).is_err());
        assert_eq!(connect(&mine, &format!("{url}/"), WHO, None, false).unwrap(), None);
        assert_eq!(go(&mine), same(0, 0));
        assert_eq!(repo.remotes().unwrap().len(), 1);
    }

    #[test]
    fn an_empty_vault_gets_everything() {
        let (_, url) = hub();
        let full = vault(&[("Plan.md", "p\n")]);
        connect(&full, &url, WHO, None, false).unwrap();
        go(&full).unwrap();
        let empty = tmp();
        // It has a `.gitignore` of its own by then, so there is a version of both.
        assert_eq!(connect(&empty, &url, WHO, None, true).unwrap(), None);
        assert_eq!(go(&empty), same(1, 2));
        assert_eq!(read(&empty, "Plan.md"), "p\n");
        // And from an empty one there is nothing to copy yet.
        let (_, url) = hub();
        let copied = tmp().join("nova");
        copy(&url, &copied, WHO, None).unwrap();
        assert_eq!(go(&copied), same(0, 0));
        write(&copied, "Prva.md", "1\n");
        commit(&copied, "First");
        assert_eq!(go(&copied), same(0, 1));
        assert!(copy(&url, &copied, WHO, None).is_err()); // it is there already
        // The main branch there has another name than the one with the notes.
        let (bare, url) = hub();
        connect(&full, &url, WHO, None, false).unwrap();
        go(&full).unwrap();
        Repository::open(&bare).unwrap().set_head("refs/heads/nothing").unwrap();
        let copied = tmp().join("treća");
        copy(&url, &copied, WHO, None).unwrap();
        assert_eq!(read(&copied, "Plan.md"), "p\n");
        write(&copied, "Prva.md", "1\n");
        commit(&copied, "First");
        assert_eq!(go(&copied), same(0, 1));

        let missing = tmp().join("nema");
        assert!(copy("/nowhere/at/all", &missing, WHO, None).is_err() && !missing.exists());
    }

    #[test]
    fn files_that_are_too_big_stay_here() {
        let big = "x".repeat(TOO_BIG as usize + 1);
        let (_, one, other) = two(&[("Plan.md", "p\n")]);
        write(&one, "Filmovi/Ljeto [1] #a!.mov", &big);
        write(&one, "Novo.md", "n\n");
        commit(&one, "With a film");
        assert_eq!(left_out(&open(&one).unwrap()), ["Filmovi/Ljeto [1] #a!.mov"]);
        assert_eq!(status(&one).unwrap().files_changed, 0);
        assert_eq!(go(&one), same(0, 1));
        assert_eq!(go(&other), same(1, 0));
        assert!(one.join("Filmovi/Ljeto [1] #a!.mov").exists() && !other.join("Filmovi").exists());

        // One that was committed before can't go there, and the message says which.
        let (_, url) = hub();
        let old = vault(&[("film.mov", big.as_str())]);
        init(&old).unwrap();
        commit(&old, "First");
        let error = connect(&old, &url, WHO, None, false).unwrap_err();
        assert!(error.to_string().contains("“film.mov” is larger"), "{error}");
        assert!(link(&open(&old).unwrap()).is_none());
    }

    #[test]
    fn a_race_is_run_again_and_nothing_is_forced() {
        let (_, one, other) = two(&[("Plan.md", "p\n")]);
        write(&one, "Jedan.md", "1\n");
        commit(&one, "One");
        write(&other, "Dva.md", "2\n");
        commit(&other, "Two");
        // It was sent after the last look.
        let repo = open(&one).unwrap();
        let link = link(&repo).unwrap();
        fetch(&repo, &link, None).unwrap();
        go(&other).unwrap();
        assert_eq!(push(&repo, &link, None).unwrap(), None);
        assert_eq!(go(&one), same(1, 2));
        assert_eq!(go(&other), same(1, 0));
        assert!(is_same(&one, &other));
    }

    /// Whatever two computers do in whatever order, they end up the same, and every line
    /// that was written and not deleted is there.
    #[test]
    fn two_computers_always_come_together() {
        let mut seed = 11u32;
        let mut random = move |below: usize| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) as usize % below
        };
        let (_, one, other) = two(&[("A.md", "a1\na2\na3\n"), ("B.md", "b1\n"), ("C.md", "c\n")]);
        let mut written: Vec<String> = Vec::new();
        for step in 0..60 {
            let root = if random(2) == 0 { &one } else { &other };
            for _ in 0..=random(2) {
                let path = format!("{}.md", ["A", "B", "C", "D", "Mapa/E"][random(5)]);
                let mut text = std::fs::read_to_string(root.join(&path)).unwrap_or_default();
                let line = format!("red {step}-{}", written.len());
                let at = text.match_indices('\n').map(|(i, _)| i + 1).nth(random(4)).unwrap_or(0);
                text.insert_str(at, &format!("{line}\n"));
                written.push(line);
                write(root, &path, &text);
            }
            if random(3) > 0 {
                commit(root, &format!("Step {step}"));
            }
            if random(2) == 0 {
                settle_all(root);
            }
        }
        for root in [&one, &other, &one] {
            if status(root).unwrap().files_changed > 0 {
                commit(root, "Last");
            }
            settle_all(root);
        }
        assert!(is_same(&one, &other));
        let all: String = ["A", "B", "C", "D", "Mapa/E"].iter().filter_map(|n| std::fs::read_to_string(one.join(format!("{n}.md"))).ok()).collect();
        for line in written {
            assert_eq!(all.lines().filter(|l| **l == line).count(), 1, "{line}");
        }
    }

    /// Choose both wherever there is a choice.
    fn settle_all(root: &Path) {
        let mut outcome = go(root);
        for _ in 0..3 {
            let Err(Outcome::Clashes { ours, theirs, files }) = outcome else { return };
            let files = files.into_iter().map(|clash| {
                let count = clash.pieces.iter().filter(|piece| matches!(piece, Piece::Clash { .. })).count();
                Picks { path: clash.path, picks: vec![Pick::Both; count] }
            });
            outcome = sync(root, None, Some(&Answer { ours, theirs, files: files.collect() })).unwrap();
        }
        assert!(outcome.is_ok());
    }
}
