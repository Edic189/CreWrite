//! CreWrite backend library.
//!
//! `main.rs` is a thin shim that calls [`run`]. Keeping the app in a library
//! crate is the Tauri v2 convention and lets the modules be unit-tested.

mod commands;
mod compile;
mod config;
mod error;
mod export;
mod git;
mod index;
mod markdown;
mod state;
mod vault;
mod watcher;

use std::sync::atomic::Ordering;

use commands::PendingClose;
use state::AppState;
use tauri::{Emitter, Manager};

/// The default macOS menu, except that Quit (⌘Q) closes the window like the red
/// button does. The system's own Quit ends the process on the spot, without
/// giving the frontend a chance to save the open note.
#[cfg(target_os = "macos")]
fn macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem};

    let menu = Menu::default(app)?;
    if let Some(app_menu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        // Quit is the last item of the app menu.
        if let Some(last) = app_menu.items()?.len().checked_sub(1) {
            app_menu.remove_at(last)?;
        }
        let title = format!("Quit {}", app.package_info().name);
        app_menu.append(&MenuItem::with_id(app, QUIT_ID, title, true, Some("Cmd+Q"))?)?;
    }
    Ok(menu)
}

#[cfg(target_os = "macos")]
const QUIT_ID: &str = "save-and-quit";

/// Build and run the Tauri application.
///
/// # Panics
/// Panics only on unrecoverable startup failure (e.g. a malformed
/// `tauri.conf.json`), which is a developer error rather than runtime state.
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(target_os = "macos")]
    let builder = builder.menu(macos_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_ID {
            for window in app.webview_windows().values() {
                let _ = window.close(); // the app exits with its last window
            }
        }
    });

    builder
        // Native dialogs (folder picker for vault selection).
        .plugin(tauri_plugin_dialog::init())
        // Open external links (http/mailto) in the system browser.
        .plugin(tauri_plugin_opener::init())
        // Thread-safe, app-wide vault session.
        .manage(AppState::default())
        .manage(PendingClose::default())
        .invoke_handler(tauri::generate_handler![
            commands::select_vault,
            commands::open_vault,
            commands::read_vault_tree,
            commands::read_note,
            commands::write_note,
            commands::create_note,
            commands::create_folder,
            commands::rename_entry,
            commands::delete_entry,
            commands::render_markdown,
            commands::toggle_task,
            commands::refresh_index,
            commands::get_graph,
            commands::get_backlinks,
            commands::get_tags,
            commands::notes_with_tag,
            commands::resolve_link,
            commands::compile_folder,
            commands::get_last_vault,
            commands::get_recent_vaults,
            commands::get_settings,
            commands::set_settings,
            commands::app_info,
            commands::export_documents,
            commands::export_mermaid_sources,
            commands::git_status,
            commands::git_init,
            commands::git_commit,
            commands::git_new_files,
            commands::git_discard,
            commands::close_acknowledged,
        ])
        // Save-before-quit: don't let the window close until the frontend has
        // flushed any pending (debounced) edit. We prevent the close, ask the
        // frontend to save, and it then calls `destroy()` to close for real.
        // A fallback timer force-closes if the frontend never acknowledges, so
        // a broken UI can't trap the user. Once it has, there is no time limit:
        // it may be asking what to do with a note that can't be saved.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                window.state::<PendingClose>().acknowledged.store(false, Ordering::SeqCst);
                let _ = window.emit("app://before-close", ());
                let window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(10));
                    if !window.state::<PendingClose>().acknowledged.load(Ordering::SeqCst) {
                        let _ = window.destroy();
                    }
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running CreWrite");
}
