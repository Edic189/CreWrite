//! A secret in the keychain of macOS or the key store of Android, where only this app gets
//! it without asking the user.

use crate::error::{AppError, AppResult};

/// Where the secret is kept.
pub trait Safe: Send + Sync {
    fn read(&self) -> AppResult<Option<Vec<u8>>>;
    fn write(&self, secret: &[u8]) -> AppResult<()>;
    fn clear(&self) -> AppResult<()>;
}

/// Only until the app is closed: for tests, and where there is no keychain.
#[derive(Default)]
pub struct Memory(std::sync::Mutex<Option<Vec<u8>>>);

impl Safe for Memory {
    fn read(&self) -> AppResult<Option<Vec<u8>>> {
        Ok(self.0.lock()?.clone())
    }
    fn write(&self, secret: &[u8]) -> AppResult<()> {
        *self.0.lock()? = Some(secret.to_vec());
        Ok(())
    }
    fn clear(&self) -> AppResult<()> {
        *self.0.lock()? = None;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub use macos::Keychain;

/// One secret on Android, by the name of what it is for. The system locks it with a key
/// that nobody can take out of the phone.
#[cfg(target_os = "android")]
pub struct KeyStore(pub &'static str);

#[cfg(target_os = "android")]
mod android {
    use base64::prelude::{Engine, BASE64_STANDARD};
    use serde_json::json;

    use super::{AppResult, KeyStore, Safe};
    use crate::android::call;

    impl Safe for KeyStore {
        fn read(&self) -> AppResult<Option<Vec<u8>>> {
            #[derive(serde::Deserialize)]
            struct Kept {
                secret: Option<String>,
            }
            let kept: Kept = call("readSecret", json!({ "name": self.0 }))?;
            Ok(kept.secret.and_then(|secret| BASE64_STANDARD.decode(secret).ok()))
        }
        fn write(&self, secret: &[u8]) -> AppResult<()> {
            call("writeSecret", json!({ "name": self.0, "secret": BASE64_STANDARD.encode(secret) }))
        }
        fn clear(&self) -> AppResult<()> {
            call("writeSecret", json!({ "name": self.0 }))
        }
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::c_void;
    use std::ptr;

    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSData, NSMutableDictionary, NSNumber, NSString};

    use super::{AppError, AppResult, Safe};

    const NOT_FOUND: i32 = -25300;
    const ALREADY_THERE: i32 = -25299;

    /// One secret, by the name of what it is for.
    pub struct Keychain {
        pub service: String,
        pub account: &'static str,
        pub label: &'static str,
    }

    // `CFString` and `CFDictionary` are the same as `NSString` and `NSDictionary`.
    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecClass: &'static NSString;
        static kSecClassGenericPassword: &'static NSString;
        static kSecAttrService: &'static NSString;
        static kSecAttrAccount: &'static NSString;
        static kSecAttrLabel: &'static NSString;
        static kSecValueData: &'static NSString;
        static kSecReturnData: &'static NSString;
        fn SecItemAdd(attributes: *const c_void, result: *mut *mut c_void) -> i32;
        fn SecItemCopyMatching(query: *const c_void, result: *mut *mut c_void) -> i32;
        fn SecItemUpdate(query: *const c_void, attributes: *const c_void) -> i32;
        fn SecItemDelete(query: *const c_void) -> i32;
    }

    type Attributes = Retained<NSMutableDictionary<NSString, AnyObject>>;

    fn set(attributes: &Attributes, key: &NSString, value: &AnyObject) {
        // SAFETY: strings can be copied, as keys are, and the values are of the kinds that
        // the keychain takes for them.
        unsafe { attributes.setObject_forKey(value, objc2::runtime::ProtocolObject::from_ref(key)) };
    }

    fn pointer(attributes: &Attributes) -> *const c_void {
        Retained::as_ptr(attributes).cast()
    }

    impl Keychain {
        /// What names the secret.
        fn query(&self) -> Attributes {
            let query = NSMutableDictionary::new();
            // SAFETY: constants of the system.
            unsafe {
                set(&query, kSecClass, kSecClassGenericPassword);
                set(&query, kSecAttrService, &NSString::from_str(&self.service));
                set(&query, kSecAttrAccount, &NSString::from_str(self.account));
            }
            query
        }
    }

    fn failure(status: i32) -> AppError {
        AppError::GitHub(format!("the keychain didn't allow it ({status})"))
    }

    impl Safe for Keychain {
        fn read(&self) -> AppResult<Option<Vec<u8>>> {
            autoreleasepool(|_| {
                let query = self.query();
                // SAFETY: as above.
                set(&query, unsafe { kSecReturnData }, &NSNumber::new_bool(true));
                let mut result = ptr::null_mut();
                // SAFETY: both live until it returns, and with success the result is a
                // `CFData` that is ours to release.
                match unsafe { SecItemCopyMatching(pointer(&query), &mut result) } {
                    0 => {
                        let data = unsafe { Retained::from_raw(result.cast::<NSData>()) };
                        Ok(data.map(|data| data.to_vec()))
                    }
                    NOT_FOUND => Ok(None),
                    status => Err(failure(status)),
                }
            })
        }

        fn write(&self, secret: &[u8]) -> AppResult<()> {
            autoreleasepool(|_| {
                let data = NSData::with_bytes(secret);
                let new = self.query();
                // SAFETY: as above.
                unsafe {
                    set(&new, kSecAttrLabel, &NSString::from_str(self.label));
                    set(&new, kSecValueData, &data);
                }
                let mut status = unsafe { SecItemAdd(pointer(&new), ptr::null_mut()) };
                if status == ALREADY_THERE {
                    let change = NSMutableDictionary::new();
                    set(&change, unsafe { kSecValueData }, &data);
                    status = unsafe { SecItemUpdate(pointer(&self.query()), pointer(&change)) };
                }
                if status == 0 { Ok(()) } else { Err(failure(status)) }
            })
        }

        fn clear(&self) -> AppResult<()> {
            // SAFETY: as above.
            match autoreleasepool(|_| unsafe { SecItemDelete(pointer(&self.query())) }) {
                0 | NOT_FOUND => Ok(()),
                status => Err(failure(status)),
            }
        }
    }
}
