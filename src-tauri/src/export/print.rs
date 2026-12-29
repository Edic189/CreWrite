//! Printing what the webview shows, on paper or to a PDF. macOS does both the same way,
//! so a PDF has the fonts, formulas and diagrams as they are on the screen.

use std::cell::OnceCell;
use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, msg_send, sel, AnyThread};
use objc2_app_kit::{NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSWindow};
use objc2_foundation::{NSRect, NSSize, NSString, NSURL};
use tauri::WebviewWindow;

use super::finish::Page;
use crate::error::{AppError, AppResult};

/// Longer than any PDF should take.
const MOST_TIME: Duration = Duration::from_secs(180);

define_class!(
    // SAFETY: NSObject has no rules for its subclasses, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "CreWritePrintListener"]
    struct Listener;

    impl Listener {
        // SAFETY: AppKit documents this signature for the method it is told to call.
        #[unsafe(method(printOperation:didRun:contextInfo:))]
        fn did_run(&self, _operation: &AnyObject, success: bool, done: *mut c_void) {
            // SAFETY: it is what `run` gave to this operation, and this is called once.
            let done = unsafe { Box::from_raw(done.cast::<Sender<bool>>()) };
            let _ = done.send(success);
        }
    }
);

thread_local! {
    /// Operations don't keep the one they report to. This is only used on the main thread.
    static LISTENER: OnceCell<Retained<Listener>> = const { OnceCell::new() };
}

/// Make a PDF of what `window` shows on paper. Not for the main thread, which does it.
pub fn to_pdf(window: &WebviewWindow, page: &Page) -> AppResult<Vec<u8>> {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let name = format!("crewrite-{}-{}.pdf", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
    let file = std::env::temp_dir().join(name);
    let done = run(window, *page, Some(file.clone()), String::new())?;
    let is_made = done.recv_timeout(MOST_TIME).map_err(|_| failed("it took too long"))?;
    let pdf = std::fs::read(&file).map_err(|e| AppError::io(&file, e));
    let _ = std::fs::remove_file(&file);
    if is_made {
        pdf
    } else {
        Err(failed("macOS couldn't make it"))
    }
}

/// Let the user print what `window` shows on paper. Returns when they have, or haven't.
pub fn with_dialog(window: &WebviewWindow, page: &Page, title: &str) -> AppResult<()> {
    let done = run(window, *page, None, title.to_string())?;
    let _ = done.recv(); // also when the user has closed the dialog
    Ok(())
}

fn failed(why: &str) -> AppError {
    AppError::Export(format!("printing failed: {why}"))
}

/// Start printing to `file`, or with the system's dialog. The receiver learns when it's over.
fn run(window: &WebviewWindow, page: Page, file: Option<PathBuf>, title: String) -> AppResult<mpsc::Receiver<bool>> {
    if !page.is_valid() {
        return Err(failed("there is no room for text on such a page"));
    }
    let (done, receiver) = mpsc::channel();
    window
        .with_webview(move |webview| {
            // SAFETY: this runs on the main thread, and both pointers are to the window's
            // own objects, which live while it does.
            let (view, window) =
                unsafe { (&*webview.inner().cast::<AnyObject>(), &*webview.ns_window().cast::<NSWindow>()) };
            print(view, window, &page, file, &title, done);
        })
        .map_err(|e| failed(&e.to_string()))?;
    Ok(receiver)
}

fn print(view: &AnyObject, window: &NSWindow, page: &Page, file: Option<PathBuf>, title: &str, done: Sender<bool>) {
    let paper = NSSize::new(page.width, page.height);
    let info = NSPrintInfo::init(NSPrintInfo::alloc());
    info.setPaperSize(paper);
    info.setTopMargin(page.top);
    info.setRightMargin(page.right);
    info.setBottomMargin(page.bottom);
    info.setLeftMargin(page.left);
    info.setHorizontallyCentered(false);
    info.setVerticallyCentered(false);
    if let Some(file) = &file {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
        // SAFETY: the values have the types that AppKit documents for these.
        unsafe {
            info.setJobDisposition(NSPrintSaveJob);
            let _: () = msg_send![&info.dictionary(), setObject: &*url, forKey: NSPrintJobSavingURL];
        }
    }

    // SAFETY: a WKWebView has this method since macOS 11, and returns an operation.
    let operation: Retained<NSPrintOperation> = unsafe { msg_send![view, printOperationWithPrintInfo: &*info] };
    operation.setShowsPrintPanel(file.is_none());
    operation.setShowsProgressPanel(file.is_none());
    if !title.is_empty() {
        operation.setJobTitle(Some(&NSString::from_str(title)));
    }
    // Its view has no size by itself, and some versions of macOS then print nothing.
    // SAFETY: views have this method.
    unsafe {
        let printed: Option<Retained<AnyObject>> = msg_send![&operation, view];
        if let Some(printed) = printed {
            let _: () = msg_send![&printed, setFrame: NSRect::new(Default::default(), paper)];
        }
    }

    let context = Box::into_raw(Box::new(done)).cast::<c_void>();
    LISTENER.with(|listener| {
        // SAFETY: a plain NSObject.
        let listener = listener.get_or_init(|| unsafe { msg_send![Listener::alloc(), init] });
        // SAFETY: the listener lives as long as the thread, and has this method. It gets
        // the context back once.
        unsafe {
            operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                window,
                Some(listener),
                Some(sel!(printOperation:didRun:contextInfo:)),
                context,
            );
        }
    });
}
