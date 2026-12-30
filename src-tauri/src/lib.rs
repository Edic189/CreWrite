//! CreWrite backend library.
//!
//! `main.rs` is a thin shim that calls [`run`]. Keeping the app in a library
//! crate is the Tauri v2 convention and lets the modules be unit-tested.

#[cfg(target_os = "android")]
mod android;
mod callouts;
mod commands;
mod compile;
mod config;
mod error;
mod export;
#[cfg(target_os = "macos")]
mod fonts;
mod git;
mod github;
mod highlight;
mod index;
mod markdown;
mod math;
#[cfg(target_os = "macos")]
mod paste;
#[cfg(target_os = "macos")]
mod quit;
mod relink;
mod search;
mod state;
mod vault;
mod watcher;

#[cfg(desktop)]
use std::sync::atomic::Ordering;

use commands::PendingClose;
use github::GitHub;
use state::AppState;
#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;

/// Build and run the Tauri application.
///
/// # Panics
/// Panics only on unrecoverable startup failure (e.g. a malformed
/// `tauri.conf.json`), which is a developer error rather than runtime state.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android::plugin());
    let builder = builder
        // Native dialogs (folder picker for vault selection).
        .plugin(tauri_plugin_dialog::init())
        // Open external links (http/mailto) in the system browser.
        .plugin(tauri_plugin_opener::init())
        // Images in notes: vault-image://localhost/<src>?note=<path of the note>
        .register_asynchronous_uri_scheme_protocol("vault-image", |context, request, responder| {
            let app = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(commands::vault_image(&app.state::<AppState>(), request.uri()));
            });
        })
        // Thread-safe, app-wide vault session.
        .manage(AppState::default())
        .manage(PendingClose::default())
        .manage(commands::ExportTargets::default())
        .manage(GitHub::start())
        .invoke_handler(tauri::generate_handler![
            commands::select_vault,
            commands::open_vault,
            commands::read_vault_tree,
            commands::read_note,
            commands::write_note,
            commands::create_note,
            commands::create_folder,
            commands::rename_entry,
            commands::retarget_links,
            commands::heading_links,
            commands::rename_headings,
            commands::rename_headings_in,
            commands::delete_entry,
            commands::render_markdown,
            commands::toggle_task,
            commands::refresh_index,
            commands::search_notes,
            commands::save_image,
            commands::get_graph,
            commands::get_backlinks,
            commands::list_notes,
            commands::get_tags,
            commands::resolve_link,
            commands::compile_folder,
            commands::get_last_vault,
            commands::get_recent_vaults,
            commands::get_settings,
            commands::set_settings,
            commands::installed_fonts,
            commands::app_info,
            commands::export_sources,
            commands::export_choose,
            commands::export_documents,
            commands::export_printed,
            commands::export_web_page,
            commands::export_open,
            commands::print_page,
            commands::export_images_needed,
            commands::git_status,
            commands::git_init,
            commands::git_commit,
            commands::git_history,
            commands::git_changes,
            commands::git_text,
            commands::git_restore,
            commands::git_go_back,
            commands::git_new_files,
            commands::git_discard,
            commands::github_is_offered,
            commands::github_login,
            commands::github_sign_in,
            commands::github_check,
            commands::github_cancel,
            commands::github_sign_out,
            commands::github_repos,
            commands::github_connect,
            commands::github_disconnect,
            commands::github_look,
            commands::github_take,
            commands::github_send,
            commands::github_copy,
            commands::close_acknowledged,
            #[cfg(mobile)]
            #[cfg(mobile)]
            commands::list_deleted,
            #[cfg(mobile)]
            commands::read_deleted,
            #[cfg(mobile)]
            commands::restore_deleted,
            #[cfg(mobile)]
            commands::remove_deleted,
            commands::decline_quit,
            commands::paste,
        ])
        .setup(|_app| {
            #[cfg(target_os = "macos")]
            if !quit::install(_app.handle()) {
                eprintln!("[crewrite] macOS won't wait for a save before quitting");
            }
            Ok(())
        });

    #[cfg(desktop)] // a phone's app saves when it is no longer on the screen
    let builder = builder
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
        });

    builder
        .build(tauri::generate_context!())
        .expect("error while running CreWrite")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::ExitRequested { .. } = _event {
                quit::answer(true); // the last window has closed
            }
        });
}
