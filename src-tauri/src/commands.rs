//! Tauri command layer — the bridge between the frontend `invoke(...)` calls
//! and the pure vault logic in [`crate::vault`].
//!
//! These functions are thin: validate the session, delegate to `fs_ops`/`tree`,
//! and shape the response. All errors flow back as serialized [`AppError`].

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use percent_encoding::percent_decode_str;
use tauri::http::{header, Response, StatusCode, Uri};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use crate::compile;
use crate::config;
use crate::error::{AppError, AppResult};
use crate::export;
#[cfg(target_os = "macos")]
use crate::export::finish::Pdf;
use crate::export::finish::{Finish, Page};
use crate::git::{self, history, history::{Changes, History, Place}};
use crate::git::sync::{self, Answer, Outcome};
use crate::github::{self, GitHub, Progress, Repos, SignIn};
use crate::index::{self, GraphData, NoteInfo, NoteRef, TagCount};
use crate::markdown::{self, RenderedNote};
use crate::relink::{self, LinkChanges, OpenNote, Relinked};
use crate::search::{self, TextHit};
use crate::state::AppState;
#[cfg(mobile)]
use crate::vault::deleted;
use crate::vault::{fs_ops, images, tree};
use crate::watcher;

/// Everything the frontend needs to render a freshly-opened vault.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultInfo {
    /// Absolute path of the vault root (for display / window title).
    pub root: String,
    /// The full recursive file tree.
    pub tree: tree::FileNode,
}

/// Where a phone keeps the notes: apps there have folders of their own, and can't open others.
#[cfg(mobile)]
fn own_folder(app: &AppHandle) -> AppResult<PathBuf> {
    let folder = app.path().app_data_dir().map_err(|e| AppError::InvalidPath(e.to_string()))?.join("Notes");
    std::fs::create_dir_all(&folder).map_err(|e| AppError::io(&folder, e))?;
    Ok(folder)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn select_vault(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<VaultInfo>> {
    let folder = own_folder(&app)?;
    open_vault_at(&app, &state, folder).map(Some)
}

/// Open the native folder picker, set it as the active vault, start watching
/// it, and return its tree. Returns `Ok(None)` if the user cancels the dialog.
#[cfg(desktop)]
#[tauri::command]
pub async fn select_vault(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<Option<VaultInfo>> {
    // The dialog plugin marshals this to the platform's main/UI thread itself.
    let picked = app.dialog().file().blocking_pick_folder();

    let Some(folder) = picked else {
        return Ok(None); // User cancelled — not an error.
    };

    // `FilePath` -> `PathBuf`. On desktop this is always a real path.
    let root: PathBuf = folder
        .into_path()
        .map_err(|e| AppError::InvalidPath(e.to_string()))?;

    let info = open_vault_at(&app, &state, root)?;
    Ok(Some(info))
}

/// Open a vault at an explicit path (e.g. "recent vaults" / restore on launch).
#[tauri::command]
pub async fn open_vault(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> AppResult<VaultInfo> {
    open_vault_at(&app, &state, PathBuf::from(path))
}

/// Shared open logic: canonicalize, build tree, start watcher, store session.
fn open_vault_at(app: &AppHandle, state: &State<'_, AppState>, root: PathBuf) -> AppResult<VaultInfo> {
    if !root.is_dir() {
        return Err(AppError::NotFound(format!(
            "'{}' is not a directory",
            root.display()
        )));
    }
    // Canonicalize so all later boundary checks compare against a stable root.
    let root = root.canonicalize().map_err(|e| AppError::io(&root, e))?;

    let file_tree = tree::build_tree(&root)?;
    let vault_index = index::build(&root)?;
    let watcher = watcher::spawn(app.clone(), &root)?;
    state.open(root.clone(), watcher, vault_index)?;
    config::record_vault(app, &root); // remember for auto-reopen / recents

    Ok(VaultInfo {
        root: root.to_string_lossy().into_owned(),
        tree: file_tree,
    })
}

/// Re-read and return the current vault tree (e.g. after a watcher event).
#[tauri::command]
pub async fn read_vault_tree(state: State<'_, AppState>) -> AppResult<tree::FileNode> {
    state.with_root(|root| tree::build_tree(root))
}

/// Read a Markdown note's contents.
#[tauri::command]
pub async fn read_note(state: State<'_, AppState>, path: String) -> AppResult<String> {
    state.with_root(|root| fs_ops::read_note(root, &path))
}

/// Save a Markdown note's contents (creating parents if needed). With
/// `expected` set, fails with `Conflict` if the file no longer holds that
/// content; without it, overwrites unconditionally.
#[tauri::command]
pub async fn write_note(
    state: State<'_, AppState>,
    path: String,
    content: String,
    expected: Option<String>,
) -> AppResult<()> {
    state.with_root(|root| match &expected {
        Some(expected) => fs_ops::save_note(root, &path, &content, expected),
        None => fs_ops::write_note(root, &path, &content),
    })
}

/// Create a new, empty note.
#[tauri::command]
pub async fn create_note(state: State<'_, AppState>, path: String) -> AppResult<tree::FileNode> {
    let tree = state.with_root(|root| {
        fs_ops::create_note(root, &path)?;
        tree::build_tree(root)
    })?;
    state.refresh_index()?;
    Ok(tree)
}

/// Create a new folder.
#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, path: String) -> AppResult<tree::FileNode> {
    // No notes change, so the link/tag index is unaffected — skip the rescan.
    state.with_root(|root| {
        fs_ops::create_folder(root, &path)?;
        tree::build_tree(root)
    })
}

/// What renaming did: the new tree, and what became of the links.
#[derive(Debug, serde::Serialize)]
pub struct Renamed {
    pub tree: tree::FileNode,
    pub links: Relinked,
}

/// Rename/move a note or folder, and update the links to it in other notes. The
/// links in the `open` note are for the frontend to update (`retarget_links`).
#[tauri::command]
pub async fn rename_entry(
    state: State<'_, AppState>,
    from: String,
    to: String,
    open: Option<OpenNote>,
) -> AppResult<Renamed> {
    let renamed = state.with_root(|root| {
        let links = relink::rename(root, &from, &to, open.as_ref())?;
        Ok(Renamed { tree: tree::build_tree(root)?, links })
    })?;
    state.refresh_index()?;
    Ok(renamed)
}

/// Make the changes that `rename_entry` gave for the links in the open note.
#[tauri::command]
pub async fn retarget_links(
    content: String,
    links: LinkChanges,
) -> AppResult<String> {
    let updated = markdown::retarget_links(&content, |target| links.get(target));
    Ok(updated.unwrap_or(content))
}

/// What the links to headings of the note at `path` call them, once for each link.
#[tauri::command]
pub async fn heading_links(
    state: State<'_, AppState>,
    path: String,
    open: Option<OpenNote>,
) -> AppResult<Vec<String>> {
    state.with_root(|root| relink::heading_links(root, &path, open.as_ref()))
}

/// Change what the links to headings of a note call them (`names`: old → new), except in
/// the open note. That one is for the frontend to update (`rename_headings_in`).
#[tauri::command]
pub async fn rename_headings(
    state: State<'_, AppState>,
    path: String,
    names: HashMap<String, String>,
    open: Option<String>,
) -> AppResult<Relinked> {
    let links = state.with_root(|root| relink::rename_headings(root, &path, &names, open.as_deref()))?;
    state.refresh_index()?;
    Ok(links)
}

/// The text of the open note with the changes of `rename_headings`.
#[tauri::command]
pub async fn rename_headings_in(
    state: State<'_, AppState>,
    path: String,
    names: HashMap<String, String>,
    open: OpenNote,
) -> AppResult<String> {
    let updated = state.with_root(|root| relink::rename_headings_in(root, &open, &path, &names))?;
    Ok(updated.unwrap_or(open.content))
}

/// Delete a note or folder.
#[tauri::command]
pub async fn delete_entry(state: State<'_, AppState>, path: String) -> AppResult<tree::FileNode> {
    let tree = state.with_root(|root| {
        fs_ops::delete_entry(root, &path)?;
        tree::build_tree(root)
    })?;
    state.refresh_index()?;
    Ok(tree)
}

/// Render raw note text (the live editor buffer) into sanitized HTML plus
/// parsed frontmatter, resolving `[[wikilinks]]` against the vault index.
/// Operates on the supplied `content` (not disk) so unsaved edits preview.
#[tauri::command]
pub async fn render_markdown(
    state: State<'_, AppState>,
    path: String,
    content: String,
) -> AppResult<RenderedNote> {
    state.with_index(|index| {
        let resolve = |target: &str| index.resolve(target);
        Ok(markdown::render(&content, resolve, |target| index.follow(&path, target)))
    })
}

/// Answer a request for an image that a note shows. Only gives out image files
/// that are in the vault.
pub fn vault_image(state: &AppState, uri: &Uri) -> Response<Vec<u8>> {
    let decode = |text: &str| percent_decode_str(text).decode_utf8_lossy().into_owned();
    let src = decode(uri.path().trim_start_matches('/'));
    let note = decode(uri.query().and_then(|query| query.strip_prefix("note=")).unwrap_or(""));

    let image = state.with_root(|root| {
        let path = state
            .with_index(|index| Ok(images::find(root, index.images(), &note, &src)))?
            .ok_or_else(|| AppError::NotFound(src.clone()))?;
        let path = root.join(path);
        let bytes = std::fs::read(&path).map_err(|e| AppError::io(&path, e))?;
        Ok((images::media_type(&path).unwrap_or("application/octet-stream"), bytes))
    });
    let mut response = Response::new(Vec::new());
    match image {
        Ok((media_type, bytes)) => {
            let headers = response.headers_mut();
            headers.insert(header::CONTENT_TYPE, header::HeaderValue::from_static(media_type));
            // The file may change at any time.
            headers.insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-cache"));
            // Without this, what the export draws of it on a canvas can't be read back.
            // Only the app's own page can ask here.
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, header::HeaderValue::from_static("*"));
            *response.body_mut() = bytes;
        }
        Err(_) => *response.status_mut() = StatusCode::NOT_FOUND,
    }
    response
}

/// Toggle the `index`-th task-list checkbox in `content`, returning the updated
/// text. Stateless — the frontend persists the result like any other edit.
#[tauri::command]
pub async fn toggle_task(content: String, index: usize) -> AppResult<String> {
    markdown::toggle_task(&content, index)
        .ok_or_else(|| AppError::NotFound(format!("no task at index {index}")))
}

/// Rebuild the cached link/tag index from disk (after edits/external changes).
#[tauri::command]
pub async fn refresh_index(state: State<'_, AppState>) -> AppResult<()> {
    state.refresh_index()
}

/// Save an image (base64) that was pasted or dropped into a note. Returns the name
/// to show it by.
#[tauri::command]
pub async fn save_image(
    state: State<'_, AppState>,
    name: String,
    media_type: String,
    data: String,
) -> AppResult<String> {
    let data = decode_base64(&data)
        .filter(|data| !data.is_empty())
        .ok_or_else(|| AppError::InvalidPath(format!("'{name}' could not be read")))?;
    state.with_root(|root| images::save(root, &name, &media_type, &data))
}

/// Notes with `query` in their text, best first.
#[tauri::command]
pub async fn search_notes(state: State<'_, AppState>, query: String) -> AppResult<Vec<TextHit>> {
    state.with_root(|root| search::search(root, &query, 100))
}

/// The note-relationship graph (nodes + edges) for the Graph View.
#[tauri::command]
pub async fn get_graph(state: State<'_, AppState>) -> AppResult<GraphData> {
    state.with_index(|index| Ok(index.graph()))
}

/// Notes that link to `path`, each with the line that the link is in.
#[tauri::command]
pub async fn get_backlinks(state: State<'_, AppState>, path: String) -> AppResult<Vec<TextHit>> {
    let notes = state.with_index(|index| Ok(index.backlinks(&path)))?;
    // Read without holding on to the index.
    let notes: Vec<(String, String)> = state.with_root(|root| {
        let read = |note: NoteRef| {
            let content = std::fs::read_to_string(root.join(&note.path)).unwrap_or_default();
            (note.path, content)
        };
        Ok(notes.into_iter().map(read).collect())
    })?;
    state.with_index(|index| {
        let mention = |(note, content): (String, String)| index.mention(note, &content, &path);
        Ok(notes.into_iter().map(mention).collect())
    })
}

/// Every note with what the list of notes shows of it.
#[tauri::command]
pub async fn list_notes(state: State<'_, AppState>) -> AppResult<Vec<NoteInfo>> {
    state.with_index(|index| Ok(index.notes()))
}

/// Tag census across the vault (sorted by count).
#[tauri::command]
pub async fn get_tags(state: State<'_, AppState>) -> AppResult<Vec<TagCount>> {
    state.with_index(|index| Ok(index.tags()))
}

/// Resolve a raw wikilink target to a note path, if one exists.
#[tauri::command]
pub async fn resolve_link(state: State<'_, AppState>, target: String) -> AppResult<Option<String>> {
    state.with_index(|index| Ok(index.resolve(&target)))
}

/// The last-opened vault path (to auto-reopen on launch), if it still exists.
#[tauri::command]
pub async fn get_last_vault(app: AppHandle) -> AppResult<Option<String>> {
    Ok(config::last_vault(&app))
}

/// Recently-opened vaults that still exist, most-recent first.
#[tauri::command]
pub async fn get_recent_vaults(app: AppHandle) -> AppResult<Vec<String>> {
    Ok(config::recent_vaults(&app))
}

/// The current user settings.
#[tauri::command]
pub async fn get_settings(app: AppHandle) -> AppResult<config::Settings> {
    Ok(config::settings(&app))
}

/// The names of the fonts on this computer. Empty where the app can't ask for them.
#[tauri::command]
pub async fn installed_fonts(app: AppHandle) -> AppResult<Vec<String>> {
    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = std::sync::mpsc::channel();
        // macOS tells it only there.
        let _ = app.run_on_main_thread(move || {
            let _ = sender.send(objc2::MainThreadMarker::new().map(crate::fonts::families));
        });
        Ok(receiver.recv().ok().flatten().unwrap_or_default())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// Persist updated user settings.
#[tauri::command]
pub async fn set_settings(app: AppHandle, settings: config::Settings) -> AppResult<()> {
    config::set_settings(&app, settings);
    Ok(())
}

/// App version + config-file location, for the Settings → About section.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    config_path: Option<String>,
}

#[tauri::command]
pub async fn app_info(app: AppHandle) -> AppResult<AppInfo> {
    Ok(AppInfo {
        version: app.package_info().version.to_string(),
        config_path: config::config_path(&app),
    })
}

/// Where the export that is under way goes: one path for each of its files. The
/// webview only says which of them it means.
#[derive(Default)]
pub struct ExportTargets(Mutex<Vec<PathBuf>>);

impl ExportTargets {
    fn get(&self, index: usize) -> AppResult<PathBuf> {
        let targets = self.0.lock()?;
        targets.get(index).cloned().ok_or_else(|| AppError::Export("there is no place for this file".into()))
    }
}

/// The files that an export makes, with the notes in them. A file is named after its
/// note, its folder or the vault.
#[tauri::command]
pub async fn export_sources(
    state: State<'_, AppState>,
    scope: String,
    path: String,
    combine: bool,
) -> AppResult<Vec<export::SourceFile>> {
    state.with_root(|root| export::sources(root, &scope, &path, combine))
}

/// Ask where the files called `names` go: for one with a Save dialog, for several with
/// a folder picker, and before any there is replaced. False if cancelled.
#[tauri::command]
pub async fn export_choose(
    app: AppHandle,
    targets: State<'_, ExportTargets>,
    names: Vec<String>,
    format: String,
) -> AppResult<bool> {
    let (ext, filter) = match format.as_str() {
        "pdf" => ("pdf", "PDF"),
        "html" => ("html", "Web page"),
        _ => ("docx", "Word document"),
    };
    let chosen = match names.as_slice() {
        [name] => {
            let name = format!("{}.{ext}", name.replace(['/', '\\', ':'], "_"));
            let dialog = app.dialog().file().add_filter(filter, &[ext]).set_file_name(name);
            dialog.blocking_save_file().map(|file| file.into_path().map(|path| vec![path]))
        }
        #[cfg(mobile)]
        _ => return Err(AppError::Export("on a phone, only one file can be made at a time".into())),
        #[cfg(desktop)]
        _ => app.dialog().file().blocking_pick_folder().map(|folder| {
            let place = |dir: PathBuf| {
                names.iter().map(|name| dir.join(format!("{}.{ext}", name.replace(['/', '\\'], "_")))).collect()
            };
            folder.into_path().map(place)
        }),
    };
    let Some(chosen) = chosen else {
        return Ok(false);
    };
    let chosen: Vec<PathBuf> = chosen.map_err(|e| AppError::InvalidPath(e.to_string()))?;
    // The Save dialog has asked by itself.
    if names.len() != 1 && !may_replace(&app, &chosen) {
        return Ok(false);
    }
    *targets.0.lock()? = chosen;
    Ok(true)
}

/// Ask before files that are already there are replaced.
fn may_replace(app: &AppHandle, files: &[PathBuf]) -> bool {
    let existing: Vec<String> = files
        .iter()
        .filter(|file| file.exists())
        .filter_map(|file| Some(file.file_name()?.to_string_lossy().into_owned()))
        .collect();
    if existing.is_empty() {
        return true;
    }
    let mut names = existing.iter().take(5).cloned().collect::<Vec<_>>().join("\n");
    if existing.len() > 5 {
        names.push_str(&format!("\n…and {} more", existing.len() - 5));
    }
    app.dialog()
        .message(format!("These files are already in the folder:\n\n{names}"))
        .title("Replace existing files?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Replace".into(), "Cancel".into()))
        .blocking_show()
}

/// Convert the notes in-process (no external tools), and write them to the places
/// chosen before. `diagrams`, `pictures`, `formulas` and `glyphs` are the drawings of
/// what [`export_images_needed`] asked for.
#[tauri::command]
pub async fn export_documents(
    state: State<'_, AppState>,
    targets: State<'_, ExportTargets>,
    options: export::Options,
    diagrams: HashMap<String, Base64Drawing>,
    pictures: HashMap<String, Base64Drawing>,
    formulas: HashMap<String, Base64Formula>,
    glyphs: HashMap<String, String>,
) -> AppResult<()> {
    let docs = state.with_root(|root| export::gather(root, &options))?;
    let images = export::Images {
        diagrams: decode_all(diagrams, Base64Drawing::decode),
        pictures: decode_all(pictures, Base64Drawing::decode),
        formulas: decode_all(formulas, Base64Formula::decode),
        glyphs: decode_all(glyphs, |png| decode_base64(&png)),
    };
    for (index, doc) in docs.iter().enumerate() {
        let bytes = export::convert(doc, &options, &images)?;
        write_file(&targets.get(index)?, &bytes)?;
    }
    Ok(())
}

fn write_file(path: &Path, bytes: &[u8]) -> AppResult<()> {
    std::fs::write(path, bytes).map_err(|e| AppError::io(path, e))
}

/// Do `work`, which can wait for long, where it holds up nothing else.
async fn run_blocking<T: Send + 'static>(work: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    let result = tauri::async_runtime::spawn_blocking(work).await;
    result.unwrap_or_else(|error| Err(AppError::Export(error.to_string())))
}

/// Write a web page to the place chosen for file `index`.
#[tauri::command]
pub async fn export_web_page(targets: State<'_, ExportTargets>, index: usize, html: String) -> AppResult<()> {
    write_file(&targets.get(index)?, html.as_bytes())
}

/// Make a PDF of what the window shows on paper. Says on which page each heading is.
/// It goes to the place chosen for file `index`; without that, only the pages are told.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn export_printed(
    window: WebviewWindow,
    targets: State<'_, ExportTargets>,
    index: Option<usize>,
    how: Finish,
) -> AppResult<Vec<Option<usize>>> {
    let target = index.map(|index| targets.get(index)).transpose()?;
    run_blocking(move || {
        let pdf = Pdf::read(&export::print::to_pdf(&window, &how.page)?)?;
        let pages = pdf.pages_of_headings(how.headings.len());
        if let Some(target) = target {
            write_file(&target, &pdf.finish(&how)?)?;
        }
        Ok(pages)
    })
    .await
}

/// Elsewhere [`export_documents`] makes the PDFs.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn export_printed(index: Option<usize>, how: Finish) -> AppResult<Vec<Option<usize>>> {
    let _ = (index, how);
    Err(AppError::Export("this isn't possible on this system".into()))
}

/// Let the user print what the window shows on paper.
#[tauri::command]
pub async fn print_page(window: WebviewWindow, page: Page, title: String) -> AppResult<()> {
    #[cfg(target_os = "macos")]
    return run_blocking(move || export::print::with_dialog(&window, &page, &title)).await;
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, page, title);
        Err(AppError::Export("printing works only on macOS".into()))
    }
}

/// Open the exported file in the program that the system has for it, or the folder
/// with several of them.
#[tauri::command]
pub async fn export_open(app: AppHandle, targets: State<'_, ExportTargets>) -> AppResult<()> {
    let files = targets.0.lock()?.clone();
    let opened = match files.as_slice() {
        [] => return Ok(()),
        [file] => app.opener().open_path(file.to_string_lossy(), None::<&str>),
        [first, ..] => app.opener().open_path(first.parent().unwrap_or(first).to_string_lossy(), None::<&str>),
    };
    opened.map_err(|e| AppError::Export(e.to_string()))
}

/// Git state of the current vault (is-repo, change counts) for the sidebar panel.
#[tauri::command]
pub async fn git_status(state: State<'_, AppState>) -> AppResult<git::GitStatus> {
    state.with_root(git::status)
}

/// Initialize a Git repository at the vault root.
#[tauri::command]
pub async fn git_init(state: State<'_, AppState>) -> AppResult<git::GitStatus> {
    state.with_root(|root| {
        git::init(root)?;
        git::status(root)
    })
}

/// Stage all changes and commit them. Returns the new status.
#[tauri::command]
pub async fn git_commit(
    state: State<'_, AppState>,
    title: String,
    description: String,
) -> AppResult<git::GitStatus> {
    let title = if title.trim().is_empty() { "Update notes" } else { title.trim() };
    state.with_root(|root| {
        git::commit_all(root, title, description.trim())?;
        git::status(root)
    })
}

/// Versions of the vault, or of the note `path`; the ones after `from` if it is given.
#[tauri::command]
pub async fn git_history(
    state: State<'_, AppState>,
    path: Option<String>,
    from: Option<Place>,
) -> AppResult<History> {
    state.with_root(|root| history::history(root, path.as_deref(), from))
}

/// What changed in a version (`None`: since the last one), or only in the file `path`.
#[tauri::command]
pub async fn git_changes(
    state: State<'_, AppState>,
    id: Option<String>,
    path: Option<String>,
) -> AppResult<Changes> {
    state.with_root(|root| history::changes(root, id.as_deref(), path.as_deref()))
}

/// The text of a file in a version.
#[tauri::command]
pub async fn git_text(state: State<'_, AppState>, place: Place) -> AppResult<String> {
    state.with_root(|root| history::text(root, &place))
}

/// Put a file from a version back as `to`. Returns whether that changed anything.
#[tauri::command]
pub async fn git_restore(state: State<'_, AppState>, place: Place, to: String, keep: bool) -> AppResult<bool> {
    state.with_root(|root| history::restore(root, &place, &to, keep))
}

/// Make the whole vault what it was in a version. Returns whether that changed anything.
#[tauri::command]
pub async fn git_go_back(state: State<'_, AppState>, id: String) -> AppResult<bool> {
    state.with_root(|root| history::go_back(root, &id))
}

/// Files created since the last commit, which discarding moves to the Trash.
#[tauri::command]
pub async fn git_new_files(state: State<'_, AppState>) -> AppResult<Vec<String>> {
    state.with_root(git::new_files)
}

/// Discard all uncommitted changes (restore the working tree to the last commit).
#[tauri::command]
pub async fn git_discard(state: State<'_, AppState>) -> AppResult<git::GitStatus> {
    state.with_root(|root| {
        git::discard(root)?;
        git::status(root)
    })
}

/// Do `work` where it can take as long as the network needs.
async fn away<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&AppHandle, &GitHub) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    let task = move || {
        let github = app.state::<GitHub>();
        let result = work(&app, &github);
        if matches!(result, Err(AppError::SignedOut)) {
            github.doubt(); // the next try gets a new token, or finds that there is none
        }
        result
    };
    let result = tauri::async_runtime::spawn_blocking(task).await;
    result.unwrap_or_else(|error| Err(AppError::GitHub(error.to_string())))
}

/// The same with the open vault, one at a time.
async fn with_github<T: Send + 'static>(
    app: AppHandle,
    work: impl FnOnce(&std::path::Path, &GitHub) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    static BUSY: std::sync::Mutex<()> = std::sync::Mutex::new(());
    away(app, move |app, github| {
        let _one = BUSY.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        app.state::<AppState>().with_root(|root| work(root, github))
    })
    .await
}

/// Whether the user can be offered GitHub at all.
#[tauri::command]
pub fn github_is_offered() -> bool {
    github::is_offered()
}

/// The user's name on GitHub, if they are signed in. It is in the keychain, which can ask
/// the user whether the app may read it.
#[tauri::command]
pub async fn github_login(app: AppHandle) -> AppResult<Option<String>> {
    away(app, |_, github| github.login()).await
}

/// Get a code to sign in with.
#[tauri::command]
pub async fn github_sign_in(app: AppHandle) -> AppResult<SignIn> {
    away(app, |_, github| github.sign_in()).await
}

/// Ask whether the user has typed the code.
#[tauri::command]
pub async fn github_check(app: AppHandle) -> AppResult<Progress> {
    away(app, |_, github| github.check()).await
}

/// The user doesn't want to sign in after all.
#[tauri::command]
pub async fn github_cancel(app: AppHandle) -> AppResult<()> {
    away(app, |_, github| github.cancel()).await
}

/// Forget the account on this computer.
#[tauri::command]
pub async fn github_sign_out(app: AppHandle) -> AppResult<()> {
    away(app, |_, github| github.sign_out()).await
}

/// The repositories that CreWrite may use.
#[tauri::command]
pub async fn github_repos(app: AppHandle) -> AppResult<Repos> {
    away(app, |app, github| {
        let state = app.state::<AppState>();
        let root = state.with_root(|root| Ok(root.to_path_buf())).ok();
        let name = root.as_ref().and_then(|root| root.file_name()).map(|name| name.to_string_lossy().into_owned());
        let mut repos = github.repos(&name.unwrap_or_else(|| "notes".into()))?;
        repos.known = root.and_then(|root| sync::known_url(&root, &format!("{}/", github::host().web)));
        Ok(repos)
    })
    .await
}

/// Keep the open vault the same as the repository at `url`. If that has files of its own,
/// returns how many, and only with `joins` it is connected then.
#[tauri::command]
pub async fn github_connect(app: AppHandle, url: String, joins: bool) -> AppResult<Option<usize>> {
    with_github(app, move |root, github| {
        github::check_url(&url)?;
        let (name, email) = github.author()?;
        sync::connect(root, &url, (&name, &email), Some(&github.token()?), joins)
    })
    .await
}

/// Leave the vault on this computer only.
#[tauri::command]
pub async fn github_disconnect(app: AppHandle) -> AppResult<()> {
    with_github(app, |root, _| sync::disconnect(root)).await
}

/// See whether GitHub has something new for the vault, without changing it.
#[tauri::command]
pub async fn github_look(app: AppHandle) -> AppResult<bool> {
    with_github(app, |root, github| sync::look(root, Some(&github.token()?))).await
}

/// Put that together with what is in the vault. `answer` is for the places where the user
/// had to choose.
#[tauri::command]
pub async fn github_take(app: AppHandle, answer: Option<Answer>) -> AppResult<Outcome> {
    with_github(app, move |root, _| sync::take(root, answer.as_ref())).await
}

/// Send the versions that GitHub doesn't have, and say how many. `None` if it has something
/// new, which is taken first.
#[tauri::command]
pub async fn github_send(app: AppHandle) -> AppResult<Option<usize>> {
    with_github(app, |root, github| sync::send(root, Some(&github.token()?))).await
}

/// Copy the repository at `url` to a folder in the one that the user picks. Returns where
/// it is, or `None` if they picked none.
#[tauri::command]
pub async fn github_copy(app: AppHandle, url: String) -> AppResult<Option<String>> {
    away(app, move |app, github| {
        github::check_url(&url)?;
        let name = url.trim_end_matches(".git").rsplit('/').next().unwrap_or("notes").to_string();
        #[cfg(mobile)]
        let folder = own_folder(app)?.with_file_name(&name);
        #[cfg(desktop)]
        let folder = {
            let dialog = app.dialog().file().set_title(format!("Where should the folder “{name}” be?"));
            let Some(place) = dialog.blocking_pick_folder() else { return Ok(None) };
            place.into_path().map_err(|e| AppError::InvalidPath(e.to_string()))?.join(&name)
        };
        let (name, email) = github.author()?;
        sync::copy(&url, &folder, (&name, &email), Some(&github.token()?))?;
        Ok(Some(folder.display().to_string()))
    })
    .await
}

/// What the export set needs drawn (Mermaid diagrams, images, emoji). The frontend
/// draws it in the webview and passes it to `export_documents`.
#[tauri::command]
pub async fn export_images_needed(
    state: State<'_, AppState>,
    options: export::Options,
) -> AppResult<export::ImagesNeeded> {
    let docs = state.with_root(|root| export::gather(root, &options))?;
    export::images_needed(&docs, &options.format)
}

/// A drawing as the frontend sends it; see [`export::Drawing`].
#[derive(serde::Deserialize)]
pub struct Base64Drawing {
    data: String,
    width: f64,
    height: f64,
}

/// See [`export::Formula`].
#[derive(serde::Deserialize)]
pub struct Base64Formula {
    #[serde(flatten)]
    drawing: Base64Drawing,
    below: f64,
}

impl Base64Formula {
    fn decode(self) -> Option<export::Formula> {
        let drawing = self.drawing.decode()?;
        self.below.is_finite().then_some(export::Formula { drawing, below: self.below })
    }
}

impl Base64Drawing {
    fn decode(self) -> Option<export::Drawing> {
        let Self { width, height, .. } = self;
        let has_size = width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0;
        let data = decode_base64(&self.data).filter(|_| has_size)?;
        Some(export::Drawing { data, width, height })
    }
}

fn decode_base64(text: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.decode(text).ok()
}

/// Decode each value, without those that can't be: the export has text instead.
fn decode_all<T, U>(values: HashMap<String, T>, decode: impl Fn(T) -> Option<U>) -> HashMap<String, U> {
    values.into_iter().filter_map(|(key, value)| Some((key, decode(value)?))).collect()
}

/// Compile every note under `dir` (recursive) into a single Markdown file at
/// `output` (frontmatter stripped, each note prefixed with an `# H1` of its
/// filename). Fails with `AlreadyExists` if `output` exists and `overwrite` is
/// not set. Returns the refreshed tree.
#[tauri::command]
pub async fn compile_folder(
    state: State<'_, AppState>,
    dir: String,
    output: String,
    overwrite: bool,
) -> AppResult<tree::FileNode> {
    let tree = state.with_root(|root| {
        compile::compile_to_note(root, &dir, &output, overwrite)?;
        tree::build_tree(root)
    })?;
    state.refresh_index()?; // a new note now exists
    Ok(tree)
}

/// The frontend received `app://before-close` and will close the window itself
/// once the open note is safe, so the fallback in `lib.rs` must not.
#[tauri::command]
pub async fn close_acknowledged(pending: State<'_, PendingClose>) -> AppResult<()> {
    pending.acknowledged.store(true, Ordering::SeqCst);
    Ok(())
}

/// What has been deleted on a phone and can still be put back, the last first.
#[cfg(mobile)]
#[tauri::command]
pub async fn list_deleted(state: State<'_, AppState>) -> AppResult<Vec<deleted::Deletion>> {
    state.with_root(|root| deleted::list(root))
}

#[cfg(mobile)]
#[tauri::command]
pub async fn read_deleted(state: State<'_, AppState>, time: u64, file: String) -> AppResult<String> {
    state.with_root(|root| deleted::read(root, time, &file))
}

/// Returns where the files are now.
#[cfg(mobile)]
#[tauri::command]
pub async fn restore_deleted(state: State<'_, AppState>, time: u64) -> AppResult<Vec<String>> {
    let files = state.with_root(|root| deleted::restore(root, time))?;
    state.refresh_index()?;
    Ok(files)
}

/// Delete for good.
#[cfg(mobile)]
#[tauri::command]
pub async fn remove_deleted(state: State<'_, AppState>, time: u64) -> AppResult<()> {
    state.with_root(|root| deleted::remove(root, time))
}

/// Close the app, when the back button of a phone has nothing left to go back from.
#[cfg(mobile)]
#[tauri::command]
pub async fn leave_app(app: AppHandle) {
    app.exit(0);
}

/// The open note can't be saved, so the user is being asked what to do. macOS
/// must not wait for that: it would hold up logging out, and in the end the
/// window closes by itself if they choose to leave.
#[tauri::command]
pub async fn decline_quit() -> AppResult<()> {
    #[cfg(target_os = "macos")]
    crate::quit::answer(false);
    Ok(())
}

/// Paste in the page, for a menu of the app. Returns false where only the page itself can.
#[tauri::command]
pub async fn paste(window: tauri::WebviewWindow) -> bool {
    #[cfg(target_os = "macos")]
    return crate::paste::paste(&window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        false
    }
}

/// Whether the frontend has taken over a requested window close.
#[derive(Default)]
pub struct PendingClose {
    pub acknowledged: AtomicBool,
}
