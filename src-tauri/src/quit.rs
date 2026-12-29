//! Quitting on macOS.
//!
//! ⌘Q, Quit in the Dock, logging out and shutting down all end up in AppKit's
//! `terminate:`. That ends the process on the spot, unless the application's
//! delegate asks for time. Tauri's delegate doesn't, so this adds the method for
//! it: macOS then waits while the window closes the usual way, with the open
//! note saved.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use block2::RcBlock;
use objc2::ffi::class_addMethod;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use objc2_core_foundation::{kCFRunLoopCommonModes, CFRunLoop};
use tauri::{AppHandle, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Whether macOS is waiting for [`answer`].
static WAITING: AtomicBool = AtomicBool::new(false);

/// Make macOS ask before it ends the app. Returns false if that isn't possible,
/// in which case quitting works as if this module didn't exist.
pub fn install(app: &AppHandle) -> bool {
    let Some(main_thread) = MainThreadMarker::new() else {
        return false;
    };
    let Some(delegate) = NSApplication::sharedApplication(main_thread).delegate() else {
        return false;
    };
    let _ = APP.set(app.clone());

    let delegate: &AnyObject = (*delegate).as_ref();
    let class: *const AnyClass = delegate.class();
    let method: extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Reply = should_terminate;
    // SAFETY: the class is registered and lives as long as the app. The function
    // has the signature AppKit documents for this method, which is also what the
    // type string says: an unsigned integer from (self, selector, object). If the
    // class ever gets a method of its own, nothing is replaced.
    unsafe {
        let method = std::mem::transmute::<
            extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> Reply,
            Imp,
        >(method);
        class_addMethod(
            class.cast_mut(),
            sel!(applicationShouldTerminate:),
            method,
            c"Q@:@".as_ptr(),
        )
        .as_bool()
    }
}

extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: *mut AnyObject) -> Reply {
    let windows = APP.get().map(|app| app.webview_windows()).unwrap_or_default();
    if windows.is_empty() {
        return Reply::TerminateNow;
    }
    WAITING.store(true, Ordering::SeqCst);
    // From another thread, so that it goes through the event loop like a click on
    // the close button does. The app exits with its last window.
    std::thread::spawn(move || {
        for window in windows.values() {
            let _ = window.close();
        }
    });
    Reply::TerminateLater
}

/// Tell macOS whether the app may quit. Does nothing if it hasn't asked.
pub fn answer(may_quit: bool) {
    if !WAITING.swap(false, Ordering::SeqCst) {
        return;
    }
    let Some(run_loop) = CFRunLoop::main() else {
        return;
    };
    let reply = RcBlock::new(move || {
        if let Some(main_thread) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main_thread).replyToApplicationShouldTerminate(may_quit);
        }
    });
    // Not right here: "yes" ends the event loop, which may be what called us. And
    // not through the main dispatch queue, which stands still if `terminate:` was
    // called from it.
    // SAFETY: the mode is a run loop mode, and the block only uses the main thread.
    unsafe { run_loop.perform_block(kCFRunLoopCommonModes.map(|mode| mode.as_ref()), Some(&reply)) };
    run_loop.wake_up();
}
