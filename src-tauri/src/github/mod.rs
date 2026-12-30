//! The user's account on GitHub, and what the app may see of it.
//!
//! CreWrite is registered there as a "GitHub App". The user signs in on GitHub's own page
//! by typing a code that the app shows, so the app never sees a password. What it gets is
//! a token for the repositories that the user chose for it, and no others. A token works
//! for some hours, and is then exchanged for a new one.

pub mod http;
pub mod keychain;

use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use http::{Request, Response};
use keychain::Safe;

/// CreWrite as it is registered on GitHub. Neither is a secret: the first says which app a
/// code is for, the second is the name in the address of its page. While they are empty,
/// the app doesn't offer GitHub.
const CLIENT_ID: &str = "Iv23li7EUnj2CKdSsUJO";
const APP_NAME: &str = "crewrite-notes";

/// Seconds before its end in which a token is exchanged already.
const MARGIN: u64 = 300;

/// Where GitHub is.
pub struct Host {
    pub web: String,
    api: String,
    client: String,
    app: String,
    /// Not the real one.
    pub is_test: bool,
}

pub fn host() -> &'static Host {
    static HOST: OnceLock<Host> = OnceLock::new();
    HOST.get_or_init(|| {
        // Another one can stand in for it in tests, never in the app itself.
        #[cfg(debug_assertions)]
        if let Some(address) = stand_in() {
            let api = format!("{address}/api");
            return Host { web: address, api, client: "test".into(), app: "crewrite-test".into(), is_test: true };
        }
        Host {
            web: "https://github.com".into(),
            api: "https://api.github.com".into(),
            client: CLIENT_ID.into(),
            app: APP_NAME.into(),
            is_test: false,
        }
    })
}

/// The address of the one for tests.
#[cfg(debug_assertions)]
fn stand_in() -> Option<String> {
    #[cfg(not(target_os = "android"))]
    return std::env::var("CREWRITE_GITHUB").ok();
    // There, `adb shell setprop debug.crewrite.github <address>` sets it.
    #[cfg(target_os = "android")]
    {
        let shown = std::process::Command::new("getprop").arg("debug.crewrite.github").output().ok()?;
        let address = String::from_utf8(shown.stdout).ok()?.trim().to_string();
        (!address.is_empty()).then_some(address)
    }
}

/// Whether the user can be offered GitHub at all.
pub fn is_offered() -> bool {
    http::WORKS && !host().client.is_empty()
}

/// Who the user is there, with the key to their repositories.
#[derive(Clone, Serialize, Deserialize)]
struct Account {
    login: String,
    id: u64,
    token: String,
    /// Gets the next token. Without one, this token doesn't end.
    refresh: Option<String>,
    /// When the token ends, in seconds since 1970.
    ends: Option<u64>,
}

/// The code that the user types on GitHub, and the app's half of it.
struct Code {
    device: String,
    /// Seconds between two questions whether it was typed.
    pause: u64,
}

/// What the user needs to sign in.
#[derive(Debug, Serialize)]
pub struct SignIn {
    pub code: String,
    /// Where to type it.
    pub url: String,
    pub pause: u64,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Progress {
    /// Not typed yet. Ask again after `pause` seconds.
    Waiting { pause: u64 },
    Done { login: String },
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    /// With the name of its owner: "ana/notes".
    pub name: String,
    pub url: String,
    pub is_private: bool,
}

#[derive(Debug, Serialize)]
pub struct Repos {
    pub list: Vec<Repo>,
    /// The address that the vault has from another program.
    pub known: Option<String>,
    /// Where to make a new one, and where to let CreWrite see it.
    pub create: String,
    pub allow: String,
}

type Send_ = fn(&Request) -> AppResult<Response>;

/// The account of this app, kept in a [`Safe`].
pub struct GitHub {
    safe: Box<dyn Safe>,
    send: Send_,
    /// As in the safe, once it was read. Its lock is held while a token is exchanged: the
    /// old one ends with that, so it mustn't be done twice.
    account: Mutex<Option<Option<Account>>>,
    code: Mutex<Option<Code>>,
}

#[derive(Deserialize)]
struct Granted {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: Option<u64>,
}

/// Something with a repository on GitHub, and nowhere else.
pub fn check_url(url: &str) -> AppResult<()> {
    if url.starts_with(&format!("{}/", host().web)) {
        Ok(())
    } else {
        Err(AppError::GitHub(format!("“{url}” isn't on GitHub")))
    }
}

impl GitHub {
    /// As the app uses it.
    pub fn start() -> Self {
        #[cfg(target_os = "macos")]
        if !host().is_test {
            let service = "com.crewrite.app.github".into();
            return Self::new(Box::new(keychain::Keychain { service, account: "github.com", label: "CreWrite: GitHub" }), http::send);
        }
        #[cfg(target_os = "android")]
        return Self::new(Box::new(keychain::KeyStore(if host().is_test { "github-test" } else { "github" })), http::send);
        #[cfg(not(target_os = "android"))]
        Self::new(Box::new(keychain::Memory::default()), http::send)
    }

    fn new(safe: Box<dyn Safe>, send: Send_) -> Self {
        Self { safe, send, account: Mutex::default(), code: Mutex::default() }
    }

    /// The user's name there, if they are signed in.
    pub fn login(&self) -> AppResult<Option<String>> {
        Ok(self.account(&mut *self.account.lock()?)?.map(|account| account.login))
    }

    /// Who makes the versions, where Git doesn't know the user. The address is one that
    /// GitHub gives everybody, so that the real one stays private.
    pub fn author(&self) -> AppResult<(String, String)> {
        let account = self.account(&mut *self.account.lock()?)?.ok_or(AppError::SignedOut)?;
        let email = format!("{}+{}@users.noreply.github.com", account.id, account.login);
        Ok((account.login, email))
    }

    /// Get a code for the user to type.
    pub fn sign_in(&self) -> AppResult<SignIn> {
        #[derive(Deserialize)]
        struct Reply {
            device_code: String,
            user_code: String,
            verification_uri: String,
            interval: Option<u64>,
        }
        let reply: Reply = self.post("/login/device/code", &[("client_id", &host().client)])?;
        // It is opened in a browser, so it has to be a page of GitHub.
        if !reply.verification_uri.starts_with(&format!("{}/", host().web)) {
            return Err(unexpected());
        }
        let pause = reply.interval.unwrap_or(5);
        *self.code.lock()? = Some(Code { device: reply.device_code, pause });
        Ok(SignIn { code: reply.user_code, url: reply.verification_uri, pause })
    }

    /// Ask whether the code was typed.
    pub fn check(&self) -> AppResult<Progress> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Reply {
            Granted(Granted),
            Not { error: String },
        }
        let mut code = self.code.lock()?;
        let Some(Code { device, pause }) = code.as_mut() else { return Err(ended()) };
        let fields = [
            ("client_id", host().client.as_str()),
            ("device_code", device),
            ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
        ];
        let granted = match self.post("/login/oauth/access_token", &fields) {
            Ok(Reply::Granted(granted)) => granted,
            Ok(Reply::Not { error }) => {
                let error = match error.as_str() {
                    "authorization_pending" => return Ok(Progress::Waiting { pause: *pause }),
                    "slow_down" => {
                        *pause += 5;
                        return Ok(Progress::Waiting { pause: *pause });
                    }
                    "access_denied" => AppError::GitHub("signing in was cancelled on GitHub".into()),
                    "expired_token" => ended(),
                    other => AppError::GitHub(format!("GitHub didn't sign you in ({other})")),
                };
                *code = None;
                return Err(error);
            }
            // The next question may get through.
            Err(AppError::Offline) => return Ok(Progress::Waiting { pause: *pause }),
            Err(error) => return Err(error),
        };

        #[derive(Deserialize)]
        struct User {
            login: String,
            id: u64,
        }
        let user: User = self.get(&granted.access_token, "/user")?;
        *code = None;
        let account = account(user.login, user.id, granted);
        self.keep(&mut *self.account.lock()?, Some(account.clone()))?;
        Ok(Progress::Done { login: account.login })
    }

    /// Forget a code that wasn't typed.
    pub fn cancel(&self) -> AppResult<()> {
        *self.code.lock()? = None;
        Ok(())
    }

    /// Forget the account on this computer.
    pub fn sign_out(&self) -> AppResult<()> {
        self.keep(&mut *self.account.lock()?, None)
    }

    /// A token that works for the next minutes.
    pub fn token(&self) -> AppResult<String> {
        let mut kept = self.account.lock()?;
        let old = self.account(&mut kept)?.ok_or(AppError::SignedOut)?;
        if old.ends.is_none_or(|ends| now() + MARGIN < ends) {
            return Ok(old.token);
        }
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Reply {
            Granted(Granted),
            Not {},
        }
        let refresh = old.refresh.as_deref().unwrap_or_default();
        let fields =
            [("client_id", host().client.as_str()), ("grant_type", "refresh_token"), ("refresh_token", refresh)];
        match self.post("/login/oauth/access_token", &fields)? {
            Reply::Granted(granted) => {
                let account = account(old.login, old.id, granted);
                let token = account.token.clone();
                self.keep(&mut kept, Some(account))?;
                Ok(token)
            }
            // After half a year without use, or because the user has ended it on GitHub.
            Reply::Not {} => {
                self.keep(&mut kept, None)?;
                Err(AppError::SignedOut)
            }
        }
    }

    /// GitHub didn't take the token, so don't count on it any more.
    pub fn doubt(&self) {
        if let Ok(mut kept) = self.account.lock() {
            if let Some(Some(account)) = kept.as_mut() {
                account.ends = Some(0);
            }
        }
    }

    /// The repositories that the user lets CreWrite see. `name` is for a new one.
    pub fn repos(&self, name: &str) -> AppResult<Repos> {
        #[derive(Deserialize)]
        struct Installations {
            installations: Vec<Installation>,
        }
        #[derive(Deserialize)]
        struct Installation {
            id: u64,
        }
        #[derive(Deserialize)]
        struct Page {
            repositories: Vec<Found>,
        }
        #[derive(Deserialize)]
        struct Found {
            full_name: String,
            private: bool,
            #[serde(default)]
            archived: bool,
            permissions: Option<Rights>,
        }
        #[derive(Deserialize)]
        struct Rights {
            push: bool,
        }
        let token = self.token()?;
        let Installations { installations } = self.get(&token, "/user/installations?per_page=100")?;
        let mut list = Vec::new();
        for Installation { id } in installations {
            for page in 1.. {
                let path = format!("/user/installations/{id}/repositories?per_page=100&page={page}");
                let Page { repositories } = self.get(&token, &path)?;
                let is_last = repositories.len() < 100;
                let useful = repositories.into_iter().filter(|r| !r.archived && r.permissions.as_ref().is_none_or(|p| p.push));
                list.extend(useful.map(|found| Repo {
                    url: format!("{}/{}.git", host().web, found.full_name),
                    name: found.full_name,
                    is_private: found.private,
                }));
                if is_last {
                    break;
                }
            }
        }
        list.sort_by_key(|repo| repo.name.to_lowercase());
        let name = utf8_percent_encode(name, NON_ALPHANUMERIC);
        Ok(Repos {
            list,
            known: None,
            create: format!("{}/new?name={name}&visibility=private", host().web),
            allow: format!("{}/apps/{}/installations/new", host().web, host().app),
        })
    }

    fn account(&self, kept: &mut Option<Option<Account>>) -> AppResult<Option<Account>> {
        if kept.is_none() {
            // One that can't be read is as good as none: the user signs in again.
            *kept = Some(self.safe.read()?.and_then(|secret| serde_json::from_slice(&secret).ok()));
        }
        Ok(kept.clone().flatten())
    }

    fn keep(&self, kept: &mut Option<Option<Account>>, account: Option<Account>) -> AppResult<()> {
        match &account {
            Some(account) => self.safe.write(&serde_json::to_vec(account).map_err(|_| unexpected())?)?,
            None => self.safe.clear()?,
        }
        *kept = Some(account);
        Ok(())
    }

    fn post<T: DeserializeOwned>(&self, path: &str, fields: &[(&str, &str)]) -> AppResult<T> {
        let encode = |text: &str| utf8_percent_encode(text, NON_ALPHANUMERIC).to_string();
        let body: Vec<String> = fields.iter().map(|(name, value)| format!("{name}={}", encode(value))).collect();
        read((self.send)(&Request {
            method: "POST",
            url: &format!("{}{path}", host().web),
            headers: &[
                ("Accept", "application/json"),
                ("Content-Type", "application/x-www-form-urlencoded"),
                ("User-Agent", "CreWrite"),
            ],
            body: Some(body.join("&").as_bytes()),
        })?)
    }

    fn get<T: DeserializeOwned>(&self, token: &str, path: &str) -> AppResult<T> {
        read((self.send)(&Request {
            method: "GET",
            url: &format!("{}{path}", host().api),
            headers: &[
                ("Accept", "application/vnd.github+json"),
                ("Authorization", &format!("Bearer {token}")),
                ("X-GitHub-Api-Version", "2022-11-28"),
                ("User-Agent", "CreWrite"),
            ],
            body: None,
        })?)
    }
}

fn read<T: DeserializeOwned>(response: Response) -> AppResult<T> {
    /// Its pages and its API have different names for what is wrong.
    #[derive(Deserialize)]
    struct Refusal {
        message: Option<String>,
        error_description: Option<String>,
        error: Option<String>,
    }
    let refusal = || {
        let reason = serde_json::from_slice::<Refusal>(&response.body).ok()?;
        let reason = reason.message.or(reason.error_description).or(reason.error)?;
        Some(AppError::GitHub(format!("GitHub says: {}", reason.trim_end_matches('.'))))
    };
    match response.status {
        401 => Err(AppError::SignedOut),
        500.. => Err(AppError::Offline),
        200..300 => serde_json::from_slice(&response.body).map_err(|_| refusal().unwrap_or_else(unexpected)),
        status => Err(refusal().unwrap_or_else(|| AppError::GitHub(format!("GitHub answered with {status}")))),
    }
}

fn account(login: String, id: u64, granted: Granted) -> Account {
    Account {
        login,
        id,
        token: granted.access_token,
        refresh: granted.refresh_token,
        ends: granted.expires_in.map(|seconds| now() + seconds),
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_secs())
}

fn ended() -> AppError {
    AppError::GitHub("the code isn't valid any more. Start again".into())
}

fn unexpected() -> AppError {
    AppError::GitHub("GitHub answered with something else than expected".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    thread_local! {
        /// What the next requests get, and what they were.
        static REPLIES: std::cell::RefCell<Vec<(u16, String)>> = const { std::cell::RefCell::new(Vec::new()) };
        static ASKED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    fn fake(request: &Request) -> AppResult<Response> {
        let body = String::from_utf8_lossy(request.body.unwrap_or_default()).into_owned();
        let signed = request.headers.iter().find(|(name, _)| *name == "Authorization").map_or("", |(_, value)| value);
        ASKED.with_borrow_mut(|asked| asked.push(format!("{} {} {signed}{body}", request.method, request.url)));
        let (status, body) = REPLIES.with_borrow_mut(|replies| replies.remove(0));
        if status == 0 {
            return Err(AppError::Offline);
        }
        Ok(Response { status, content_type: "application/json".into(), body: body.into_bytes() })
    }
    fn replies(list: &[(u16, &str)]) {
        REPLIES.set(list.iter().map(|(status, body)| (*status, body.to_string())).collect());
        ASKED.set(Vec::new());
    }
    fn asked() -> Vec<String> {
        ASKED.take()
    }

    const CODE: &str = r#"{"device_code":"dev","user_code":"WDJB-MJHT","verification_uri":"https://github.com/login/device","interval":5,"expires_in":900}"#;
    const USER: &str = r#"{"login":"ana","id":7,"name":null}"#;
    fn grant(name: &str, seconds: u64) -> String {
        format!(r#"{{"access_token":"{name}","refresh_token":"r-{name}","expires_in":{seconds},"token_type":"bearer","scope":""}}"#)
    }

    #[test]
    fn signing_in_waits_until_the_code_is_typed() {
        let github = GitHub::new(Box::new(Memory::default()), fake);
        assert_eq!(github.login().unwrap(), None);
        assert!(matches!(github.token(), Err(AppError::SignedOut)));
        assert!(github.check().is_err()); // there is no code yet

        replies(&[
            (200, CODE),
            (200, r#"{"error":"authorization_pending","error_description":"…"}"#),
            (200, r#"{"error":"slow_down","interval":10}"#),
            (0, ""),
            (200, &grant("one", 28800)),
            (200, USER),
        ]);
        let start = github.sign_in().unwrap();
        assert_eq!((start.code.as_str(), start.pause), ("WDJB-MJHT", 5));
        assert_eq!(github.check().unwrap(), Progress::Waiting { pause: 5 });
        assert_eq!(github.check().unwrap(), Progress::Waiting { pause: 10 });
        assert_eq!(github.check().unwrap(), Progress::Waiting { pause: 10 }); // offline for a moment
        assert_eq!(github.check().unwrap(), Progress::Done { login: "ana".into() });
        assert_eq!(github.login().unwrap().as_deref(), Some("ana"));
        assert_eq!(github.author().unwrap().1, "7+ana@users.noreply.github.com");
        assert_eq!(github.token().unwrap(), "one"); // without asking
        let asked = asked();
        assert_eq!(asked.len(), 6);
        assert!(asked[1].contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant%2Dtype%3Adevice%5Fcode"), "{}", asked[1]);
        assert_eq!(asked[5], "GET https://api.github.com/user Bearer one");

        github.sign_out().unwrap();
        assert_eq!(github.login().unwrap(), None);
        assert!(github.safe.read().unwrap().is_none());
    }

    #[test]
    fn a_refused_or_strange_code_ends_it() {
        let github = GitHub::new(Box::new(Memory::default()), fake);
        for (error, text) in [("access_denied", "cancelled"), ("expired_token", "any more"), ("other", "(other)")] {
            replies(&[(200, CODE), (200, &format!(r#"{{"error":"{error}"}}"#))]);
            github.sign_in().unwrap();
            assert!(github.check().unwrap_err().to_string().contains(text));
            assert!(github.check().is_err()); // and it isn't asked again
        }
        replies(&[(200, &CODE.replace("github.com", "example.com"))]);
        assert!(github.sign_in().is_err());
        replies(&[(404, r#"{"message":"Not Found"}"#)]);
        assert_eq!(github.sign_in().unwrap_err().to_string(), "GitHub says: Not Found");
        replies(&[(404, r#"{"error":"Not Found"}"#)]);
        assert_eq!(github.sign_in().unwrap_err().to_string(), "GitHub says: Not Found");
        replies(&[(200, r#"{"error":"device_flow_disabled","error_description":"Device Flow must be explicitly enabled."}"#)]);
        assert!(github.sign_in().unwrap_err().to_string().ends_with("must be explicitly enabled"));
        replies(&[(200, "<html>")]);
        assert!(github.sign_in().unwrap_err().to_string().contains("something else"));
    }

    #[test]
    fn a_token_is_exchanged_before_it_ends() {
        let memory = Memory::default();
        let old = Account { login: "ana".into(), id: 7, token: "old".into(), refresh: Some("r-old".into()), ends: Some(now() + 60) };
        memory.write(&serde_json::to_vec(&old).unwrap()).unwrap();
        let github = GitHub::new(Box::new(memory), fake);

        // Without a connection the account stays.
        replies(&[(0, "")]);
        assert!(matches!(github.token(), Err(AppError::Offline)));
        replies(&[(200, &grant("new", 28800))]);
        assert_eq!(github.token().unwrap(), "new");
        assert!(asked()[0].ends_with("grant_type=refresh%5Ftoken&refresh_token=r%2Dold"));
        assert_eq!(github.token().unwrap(), "new");
        let kept: Account = serde_json::from_slice(&github.safe.read().unwrap().unwrap()).unwrap();
        assert_eq!(kept.refresh.as_deref(), Some("r-new"));

        // The user has ended it on GitHub.
        github.doubt();
        replies(&[(200, r#"{"error":"bad_refresh_token"}"#)]);
        assert!(matches!(github.token(), Err(AppError::SignedOut)));
        assert_eq!(github.login().unwrap(), None);
    }

    #[test]
    fn only_repositories_that_can_be_written_to_are_listed() {
        let memory = Memory::default();
        memory.write(br#"{"login":"ana","id":7,"token":"t","refresh":null,"ends":null}"#).unwrap();
        let github = GitHub::new(Box::new(memory), fake);
        let many: Vec<String> = (0..100).map(|i| format!(r#"{{"full_name":"ana/x{i:03}","private":true}}"#)).collect();
        replies(&[
            (200, r#"{"total_count":2,"installations":[{"id":1},{"id":2}]}"#),
            (200, &format!(r#"{{"repositories":[{}]}}"#, many.join(","))),
            (200, r#"{"repositories":[{"full_name":"ana/Notes","private":true,"permissions":{"push":true,"pull":true}}]}"#),
            (200, r#"{"repositories":[{"full_name":"tim/old","private":false,"archived":true},{"full_name":"tim/read","private":false,"permissions":{"push":false}},{"full_name":"tim/all","private":false}]}"#),
        ]);
        let repos = github.repos("Moje bilješke").unwrap();
        assert_eq!(repos.list.len(), 102);
        assert_eq!(repos.list[0].name, "ana/Notes");
        assert_eq!(repos.list[0].url, "https://github.com/ana/Notes.git");
        assert_eq!((repos.list[101].name.as_str(), repos.list[101].is_private), ("tim/all", false));
        assert!(repos.create.ends_with("/new?name=Moje%20bilje%C5%A1ke&visibility=private"));
    }

    use keychain::Memory;

    /// Signing in, sending and getting with real requests. Needs `tests/github.py` with an
    /// empty repository "ana/notes", and `CREWRITE_GITHUB` with its address.
    #[test]
    #[ignore]
    fn the_whole_way_with_a_stand_in() {
        use crate::git::{commit_all, sync};
        let github = GitHub::start();
        let page = github.sign_in().unwrap().url;
        assert_eq!(github.check().unwrap(), Progress::Waiting { pause: 1 });
        http::send(&Request { method: "GET", url: &page, headers: &[], body: None }).unwrap();
        assert_eq!(github.check().unwrap(), Progress::Done { login: "ana".into() });
        let repo = github.repos("x").unwrap().list.remove(0);
        assert_eq!(repo.name, "ana/notes");

        let place = std::env::temp_dir().join(format!("crewrite_github_{}", now()));
        let one = place.join("one");
        std::fs::create_dir_all(&one).unwrap();
        // Enough for a pack that comes in many pieces.
        let text = |note: u64| (0..400).map(|i| format!("{:x}\n", (i + note * 400).wrapping_mul(0x9E37_79B9_7F4A_7C15))).collect::<String>();
        for note in 0..150 {
            std::fs::write(one.join(format!("Čaj {note}.md")), text(note)).unwrap();
        }
        let who = ("ana", "7+ana@users.noreply.github.com");
        assert_eq!(sync::connect(&one, &repo.url, who, Some(&github.token().unwrap()), false).unwrap(), None);
        assert_eq!(sync::send(&one, Some(&github.token().unwrap())).unwrap(), Some(1));
        let other = place.join("other");
        sync::copy(&repo.url, &other, who, Some(&github.token().unwrap())).unwrap();
        for note in 0..150 {
            assert_eq!(std::fs::read_to_string(other.join(format!("Čaj {note}.md"))).unwrap(), text(note));
        }

        for (from, to, name) in [(&other, &one, "A.md"), (&one, &other, "B.md")] {
            std::fs::write(from.join(name), "x\n").unwrap();
            commit_all(from, name, "").unwrap();
            sync::sync(from, Some(&github.token().unwrap()), None).unwrap().unwrap();
            assert!(sync::look(to, Some(&github.token().unwrap())).unwrap());
            sync::sync(to, Some(&github.token().unwrap()), None).unwrap().unwrap();
            assert!(to.join(name).exists());
        }
        // A wrong token, a repository that isn't there, and an address somewhere else.
        assert!(matches!(sync::look(&one, Some("wrong")), Err(AppError::SignedOut)));
        let token = github.token().unwrap();
        let copy = |url: &str| sync::copy(url, &place.join("x"), who, Some(&token)).unwrap_err().to_string();
        assert!(copy(&repo.url.replace("notes", "none")).contains("doesn't have this repository"));
        assert!(copy(&repo.url.replace("127.0.0.1", "localhost")).contains("isn't on GitHub"));
        // What is asked of one address isn't signed at another.
        let login = [("Authorization", "Basic secret")];
        let url = format!("{}/moved/x", host().web);
        let seen = http::send(&Request { method: "GET", url: &url, headers: &login, body: None }).unwrap();
        assert!(!String::from_utf8_lossy(&seen.body).contains("secret"), "{}", String::from_utf8_lossy(&seen.body));
        // Nobody there.
        let gone = Request { method: "GET", url: "http://127.0.0.1:9/", headers: &[], body: None };
        assert!(matches!(http::send(&gone), Err(AppError::Offline)));
        std::fs::remove_dir_all(place).unwrap();
    }

    /// With the real keychain, so only when asked for: `cargo test keychain -- --ignored`.
    #[test]
    #[ignore]
    #[cfg(target_os = "macos")]
    fn a_secret_is_kept_in_the_keychain() {
        let safe = keychain::Keychain { service: "com.crewrite.test".into(), account: "test", label: "CreWrite test" };
        safe.clear().unwrap();
        assert_eq!(safe.read().unwrap(), None);
        safe.write(b"first").unwrap();
        assert_eq!(safe.read().unwrap().as_deref(), Some(b"first".as_slice()));
        safe.write("drugi čaj".as_bytes()).unwrap();
        assert_eq!(safe.read().unwrap().as_deref(), Some("drugi čaj".as_bytes()));
        safe.clear().unwrap();
        assert_eq!(safe.read().unwrap(), None);
    }
}
