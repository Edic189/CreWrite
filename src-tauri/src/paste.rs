//! Pasting on macOS from a menu that the page draws.
//!
//! WebKit asks before it lets a page read the clipboard. What the Edit menu does is the
//! user's own doing, and the page gets it as it does ⌘V, images included. This does the
//! same for the menu of a right click.

use objc2::msg_send;
use objc2::runtime::AnyObject;
use tauri::WebviewWindow;

/// Paste where the cursor in the page is. Returns whether that was possible.
pub fn paste(window: &WebviewWindow) -> bool {
    window
        .with_webview(|webview| {
            let view: *mut AnyObject = webview.inner().cast();
            // SAFETY: on macOS this is the window's `WKWebView`, which lives as long as the
            // window does, and this runs on the main thread. `paste:` is an action, so it
            // takes the sender, which can be nil, and returns nothing.
            unsafe {
                let _: () = msg_send![view, paste: std::ptr::null::<AnyObject>()];
            }
        })
        .is_ok()
}
