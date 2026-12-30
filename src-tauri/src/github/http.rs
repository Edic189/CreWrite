//! Requests to GitHub, sent by the system: its certificates, its proxies, and no library
//! of our own for any of it.

use crate::error::{AppError, AppResult};

pub struct Request<'a> {
    pub method: &'a str,
    pub url: &'a str,
    pub headers: &'a [(&'a str, &'a str)],
    pub body: Option<&'a [u8]>,
}

#[derive(Debug)]
pub struct Response {
    pub status: u16,
    pub content_type: String,
    pub body: Vec<u8>,
}

/// Seconds without a single byte before the other side counts as gone.
#[cfg(any(target_os = "macos", target_os = "android"))]
const PATIENCE: u32 = 60;

/// Whether requests can be sent on this system.
pub const WORKS: bool = cfg!(any(target_os = "macos", target_os = "android"));

#[cfg(not(any(target_os = "macos", target_os = "android")))]
pub fn send(_: &Request) -> AppResult<Response> {
    Err(AppError::GitHub("CreWrite can't reach GitHub on this system yet".into()))
}

#[cfg(target_os = "android")]
pub fn send(request: &Request) -> AppResult<Response> {
    use base64::prelude::{Engine, BASE64_STANDARD};
    use serde_json::json;

    #[derive(serde::Deserialize)]
    #[serde(untagged)]
    enum Reply {
        #[serde(rename_all = "camelCase")]
        Answer { status: u16, content_type: String, body: String },
        Offline {},
    }
    let arguments = json!({
        "method": request.method,
        "url": request.url,
        "headers": request.headers,
        "body": request.body.map(|body| BASE64_STANDARD.encode(body)),
        "patience": PATIENCE * 1000,
    });
    match crate::android::call("send", arguments)? {
        Reply::Answer { status, content_type, body } => {
            let body = BASE64_STANDARD.decode(body).map_err(|error| AppError::GitHub(error.to_string()))?;
            Ok(Response { status, content_type, body })
        }
        Reply::Offline {} => Err(AppError::Offline),
    }
}

#[cfg(target_os = "macos")]
pub fn send(request: &Request) -> AppResult<Response> {
    objc2::rc::autoreleasepool(|_| macos::send(request))
}

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::{mpsc, OnceLock};

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2_foundation::{
        NSData, NSError, NSHTTPURLResponse, NSMutableURLRequest, NSString, NSURLResponse, NSURLSession,
        NSURLSessionConfiguration, NSURL,
    };

    use super::{AppError, AppResult, Request, Response, PATIENCE};

    /// Keeps nothing on the disk: no cookies, no cache, no passwords.
    struct Session(Retained<NSURLSession>);
    // SAFETY: Apple documents `NSURLSession` as safe to use from any thread.
    unsafe impl Send for Session {}
    unsafe impl Sync for Session {}

    fn session() -> &'static NSURLSession {
        static SESSION: OnceLock<Session> = OnceLock::new();
        &SESSION
            .get_or_init(|| {
                let configuration = NSURLSessionConfiguration::ephemeralSessionConfiguration();
                Session(NSURLSession::sessionWithConfiguration(&configuration))
            })
            .0
    }

    pub fn send(request: &Request) -> AppResult<Response> {
        let url = NSURL::URLWithString(&NSString::from_str(request.url))
            .ok_or_else(|| AppError::GitHub(format!("“{}” isn't an address", request.url)))?;
        let message = NSMutableURLRequest::requestWithURL(&url);
        message.setHTTPMethod(&NSString::from_str(request.method));
        message.setTimeoutInterval(PATIENCE.into());
        for (name, value) in request.headers {
            message.setValue_forHTTPHeaderField(Some(&NSString::from_str(value)), &NSString::from_str(name));
        }
        if let Some(body) = request.body {
            message.setHTTPBody(Some(&NSData::with_bytes(body)));
        }

        let (sender, receiver) = mpsc::channel();
        let done = RcBlock::new(move |data: *mut NSData, response: *mut NSURLResponse, error: *mut NSError| {
            // SAFETY: the system passes objects that live until this returns, or nil.
            let (data, response, error) = unsafe { (data.as_ref(), response.as_ref(), error.as_ref()) };
            let _ = sender.send(match (response.and_then(|r| r.downcast_ref::<NSHTTPURLResponse>()), error) {
                (Some(response), None) => Ok(Response {
                    status: response.statusCode() as u16,
                    content_type: response.MIMEType().map(|kind| kind.to_string()).unwrap_or_default(),
                    body: data.map(|data| data.to_vec()).unwrap_or_default(),
                }),
                (_, error) => Err(failure(error)),
            });
        });
        // SAFETY: the block only sends what it got to another thread, as copies.
        let task = unsafe { session().dataTaskWithRequest_completionHandler(&message, &done) };
        task.resume();
        receiver.recv().unwrap_or_else(|_| Err(AppError::Offline))
    }

    fn failure(error: Option<&NSError>) -> AppError {
        let Some(error) = error else { return AppError::Offline };
        match error.code() {
            // Timed out, no such host, can't connect, lost, not connected, roaming is off.
            -1001 | -1003 | -1004 | -1005 | -1006 | -1009 | -1018 => AppError::Offline,
            _ => AppError::GitHub(error.localizedDescription().to_string()),
        }
    }
}
