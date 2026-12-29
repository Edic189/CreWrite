//! Git over HTTPS, with the requests of [`crate::github::http`]. The libgit2 in the app is
//! built without a way to reach a network.

use std::cell::RefCell;
use std::io::{self, Read, Write};
use std::sync::Once;

use base64::{engine::general_purpose::STANDARD, Engine};
use git2::transport::{register, Service, SmartSubtransport, SmartSubtransportStream, Transport};
use git2::Error;

use super::git_err;
use crate::error::{AppError, AppResult};
use crate::github::http::{send, Request};
use crate::github::{check_url, host};

thread_local! {
    /// What the requests of this thread are signed with.
    static TOKEN: RefCell<Option<String>> = const { RefCell::new(None) };
    /// Why the last one failed. Through libgit2 only a text would come back.
    static FAILURE: RefCell<Option<AppError>> = const { RefCell::new(None) };
}

/// Do something with a remote repository, as the user that `token` is of.
pub fn signed<T>(token: Option<&str>, action: impl FnOnce() -> Result<T, Error>) -> AppResult<T> {
    static REGISTERED: Once = Once::new();
    REGISTERED.call_once(|| {
        let scheme = host().web.split("://").next().unwrap_or("https");
        // SAFETY: once, and before anything here uses a remote.
        let _ = unsafe { register(scheme, |remote| Transport::smart(remote, true, Http)) };
    });
    TOKEN.set(token.map(str::to_string));
    FAILURE.set(None);
    let result = action();
    TOKEN.set(None);
    result.map_err(|error| FAILURE.take().unwrap_or_else(|| git_err(error)))
}

struct Http;

impl SmartSubtransport for Http {
    fn action(&self, url: &str, service: Service) -> Result<Box<dyn SmartSubtransportStream>, Error> {
        let (name, is_list) = match service {
            Service::UploadPackLs => ("git-upload-pack", true),
            Service::UploadPack => ("git-upload-pack", false),
            Service::ReceivePackLs => ("git-receive-pack", true),
            Service::ReceivePack => ("git-receive-pack", false),
        };
        Ok(Box::new(Exchange { url: url.to_string(), name, is_list, question: Vec::new(), answer: None }))
    }

    fn close(&self) -> Result<(), Error> {
        Ok(())
    }
}

/// One request: all that is written goes with it, once the answer is wanted.
struct Exchange {
    url: String,
    name: &'static str,
    is_list: bool,
    question: Vec<u8>,
    answer: Option<io::Cursor<Vec<u8>>>,
}

impl Exchange {
    fn ask(&self) -> AppResult<Vec<u8>> {
        let Self { url, name, .. } = self;
        check_url(url)?; // the token isn't for others
        let login = TOKEN.with_borrow(|token| {
            token.as_ref().map(|token| format!("Basic {}", STANDARD.encode(format!("x-access-token:{token}"))))
        });
        let (sent, wanted) = (format!("application/x-{name}-request"), format!("application/x-{name}-result"));
        let listed = format!("application/x-{name}-advertisement");
        let mut headers = vec![("User-Agent", "git/2.0")];
        headers.extend(login.as_ref().map(|login| ("Authorization", login.as_str())));
        let response = if self.is_list {
            send(&Request { method: "GET", url: &format!("{url}/info/refs?service={name}"), headers: &headers, body: None })
        } else {
            headers.extend([("Content-Type", sent.as_str()), ("Accept", wanted.as_str())]);
            send(&Request { method: "POST", url: &format!("{url}/{name}"), headers: &headers, body: Some(&self.question) })
        }?;
        match response.status {
            200 if response.content_type == if self.is_list { listed } else { wanted } => Ok(response.body),
            // A network that wants a login first answers with a page of its own.
            200 => Err(AppError::Offline),
            401 => Err(AppError::SignedOut),
            403 => Err(AppError::GitHub("CreWrite isn't allowed to write to this repository".into())),
            404 => Err(AppError::GitHub("GitHub doesn't have this repository, or CreWrite may not see it any more".into())),
            500.. => Err(AppError::Offline),
            status => Err(AppError::GitHub(format!("GitHub answered with {status}"))),
        }
    }
}

impl Read for Exchange {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.answer.is_none() {
            let answer = self.ask().map_err(|error| {
                let text = error.to_string();
                FAILURE.set(Some(error));
                io::Error::other(text)
            })?;
            self.answer = Some(io::Cursor::new(answer));
        }
        self.answer.as_mut().map_or(Ok(0), |answer| answer.read(buffer))
    }
}

impl Write for Exchange {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.question.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use git2::{Direction, Repository};

    /// With the real GitHub, so only when asked for. Reads the branches of a public example.
    #[test]
    #[ignore]
    fn github_answers() {
        let repo = Repository::init(crate::git::tests::tmp()).unwrap();
        let ask = |name: &str| {
            let mut remote = repo.remote_anonymous(&format!("https://github.com/octocat/{name}.git")).unwrap();
            super::signed(None, || {
                remote.connect(Direction::Fetch)?;
                Ok(remote.default_branch()?.as_str().map(str::to_string))
            })
        };
        assert_eq!(ask("Hello-World").unwrap().as_deref(), Some("refs/heads/master"));
        // It doesn't say whether one that can't be seen is there.
        assert!(matches!(ask("there-is-no-such-example"), Err(crate::error::AppError::SignedOut)));
    }
}
