//! Filesystem watcher that mirrors external `.md` changes into the UI.
//!
//! When a vault is opened we spawn a recursive `notify` watcher on its root.
//! Each raw event is translated into a small, frontend-friendly payload and
//! emitted on the `vault://changed` Tauri event channel. The frontend listens
//! and refreshes the tree / reloads the open note as appropriate.
//!
//! Only visible Markdown files and folders are reported. The frontend groups
//! bursts of events before it refreshes.

use std::path::{Path, PathBuf};

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::error::AppError;
use crate::vault::{is_markdown, to_relative};

/// Event name the frontend subscribes to.
pub const CHANGE_EVENT: &str = "vault://changed";

/// What kind of change happened, normalized across platforms.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Created,
    Modified,
    Removed,
    /// Anything we can't cleanly classify — the UI should treat this as
    /// "refresh the tree to be safe".
    Other,
}

/// Payload emitted to the frontend on each relevant filesystem change.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    pub kind: ChangeKind,
    /// Vault-relative, forward-slash paths affected by this event.
    pub paths: Vec<String>,
}

/// Map a `notify` event onto our normalized enum.
fn classify(event: &Event) -> ChangeKind {
    match &event.kind {
        EventKind::Create(_) => ChangeKind::Created,
        // Renames are reported per path without saying which end this is, so look.
        // Saving a note also ends in a rename (temp file → note).
        EventKind::Modify(notify::event::ModifyKind::Name(_)) => {
            if event.paths.iter().all(|p| p.exists()) {
                ChangeKind::Created
            } else {
                ChangeKind::Removed
            }
        }
        EventKind::Modify(_) => ChangeKind::Modified,
        EventKind::Remove(_) => ChangeKind::Removed,
        _ => ChangeKind::Other,
    }
}

/// Keep only paths that the UI cares about: Markdown files and directories.
/// Directory entries pass even without an extension so folder create/delete
/// still refreshes the tree. Hidden ones don't: the tree never shows them, and a
/// single Git commit touches hundreds of files in `.git`.
fn relevant_paths(root: &Path, event: &Event) -> Vec<String> {
    event
        .paths
        .iter()
        .filter(|p| is_markdown(p) || p.extension().is_none())
        .filter_map(|p| to_relative(root, p))
        .filter(|rel| !rel.split('/').any(|part| part.starts_with('.')))
        .collect()
}

/// Start watching `root` recursively, emitting [`ChangeEvent`]s on `app`.
///
/// Returns the live watcher; the caller must keep it alive (we store it in
/// [`crate::state::VaultSession`]). Dropping it stops the watch.
pub fn spawn(app: AppHandle, root: &Path) -> Result<RecommendedWatcher, AppError> {
    // Owned copy moved into the event closure (runs on notify's own thread).
    let root_owned: PathBuf = root.to_path_buf();

    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<Event>| match res {
            Ok(event) => {
                let paths = relevant_paths(&root_owned, &event);
                if paths.is_empty() {
                    return;
                }
                let payload = ChangeEvent {
                    kind: classify(&event),
                    paths,
                };
                // If emit fails the window is likely gone; nothing to recover.
                let _ = app.emit(CHANGE_EVENT, payload);
            }
            Err(e) => {
                eprintln!("[watcher] error: {e}");
            }
        },
        Config::default(),
    )
    .map_err(|e| AppError::Watcher(e.to_string()))?;

    watcher
        .watch(root, RecursiveMode::Recursive)
        .map_err(|e| AppError::Watcher(e.to_string()))?;

    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::fs_ops::write_note;

    fn event(kind: EventKind, paths: &[&str]) -> Event {
        paths.iter().fold(Event::new(kind), |e, p| e.add_path(Path::new("/vault").join(p)))
    }

    #[test]
    fn hidden_and_foreign_files_are_ignored() {
        let created = EventKind::Create(notify::event::CreateKind::Any);
        let seen = |paths: &[&str]| relevant_paths(Path::new("/vault"), &event(created, paths));
        assert_eq!(seen(&["Škola/note.md", "Mapa"]), ["Škola/note.md", "Mapa"]);
        assert!(seen(&[".git/objects/ab/cdef0123", ".git/HEAD", ".trash/old.md"]).is_empty());
        assert!(seen(&[".crewrite-1-0.tmp", "slika.png"]).is_empty());
    }

    /// Our own save must not look like a file that vanished or a rename the UI
    /// has to rescan the vault for. Uses the real watcher of this OS.
    #[test]
    fn saving_a_note_is_never_reported_as_removed() {
        let root = std::env::temp_dir().join(format!("crewrite-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = root.canonicalize().unwrap();
        write_note(&root, "a.md", "v1").unwrap();

        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = RecommendedWatcher::new(tx, Config::default()).unwrap();
        watcher.watch(&root, RecursiveMode::Recursive).unwrap();
        write_note(&root, "a.md", "v2").unwrap();

        let mut reported = 0;
        while let Ok(event) = rx.recv_timeout(std::time::Duration::from_secs(2)) {
            let event = event.unwrap();
            let paths = relevant_paths(&root, &event);
            if paths.iter().any(|p| p == "a.md") {
                reported += 1;
                assert!(matches!(classify(&event), ChangeKind::Created | ChangeKind::Modified));
            }
        }
        assert!(reported > 0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
