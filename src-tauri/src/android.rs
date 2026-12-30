//! What only Android's own code can do. The other side is `SystemPlugin.kt`.

use std::sync::OnceLock;

use serde::{de::DeserializeOwned, Serialize};
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::Wry;

use crate::error::{AppError, AppResult};

static SYSTEM: OnceLock<PluginHandle<Wry>> = OnceLock::new();

pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("system")
        .setup(|_, api| {
            let _ = SYSTEM.set(api.register_android_plugin("com.crewrite.app", "SystemPlugin")?);
            Ok(())
        })
        .build()
}

/// Have Android do it, and wait for that. Never on the main thread, which it needs itself.
pub fn call<T: DeserializeOwned>(command: &str, arguments: impl Serialize) -> AppResult<T> {
    let system = SYSTEM.get().ok_or_else(|| AppError::GitHub("Android isn't ready yet".into()))?;
    system.run_mobile_plugin(command, arguments).map_err(|error| AppError::GitHub(error.to_string()))
}
