//! Persistent app configuration (recent vaults / auto-reopen).
//!
//! Stored as `config.json` in the OS app-config directory, which Tauri resolves
//! for us via `app.path().app_config_dir()` — so no `directories`/`dirs` crate
//! is needed. This is the natural home for future settings (theme, default
//! note folder, …). Reads/writes are best-effort: a missing or malformed file
//! degrades to defaults rather than erroring.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::vault::fs_ops::write_atomic;

/// How many recent vaults to remember.
const MAX_RECENT: usize = 8;

/// User-facing preferences. Every field has a default so older config files (or
/// missing fields) deserialize cleanly. Serialized camelCase for the JS side.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// Which look these settings are for. Files from before the redesign don't have it.
    #[serde(default)]
    pub look: u8,
    /// One of the themes in `styles.css`: "light" | "dark" | "grey" | …
    pub theme: String,
    /// The colors that the user has changed, by theme and then by what they are for
    /// (see `colors.ts`), as "#4fa3ff".
    pub colors: BTreeMap<String, BTreeMap<String, String>>,
    /// Only in older files, where one color could be changed, for all themes at once.
    #[serde(skip_serializing)]
    accent_color: Option<String>,
    /// Font size of notes in px.
    pub editor_font_size: u8,
    /// Font of notes: "serif" | "sans" | "mono" for what the system has, or a name.
    pub editor_font_family: String,
    /// The same for headings. Empty is the font of the text.
    pub heading_font_family: String,
    /// The same for code.
    pub code_font_family: String,
    /// Line height of notes (unitless multiplier, e.g. 1.6).
    pub editor_line_height: f32,
    /// Cap the editor/preview content to a readable column width.
    pub readable_line_width: bool,
    /// Column width in px used when `readable_line_width` is on.
    pub content_width: u16,
    /// Soft-wrap long lines in the editor.
    pub line_wrap: bool,
    /// Browser spellcheck in the editor.
    pub spellcheck: bool,
    /// Show line numbers in the editor gutter.
    pub line_numbers: bool,
    /// Auto-close brackets and quotes as you type.
    pub auto_pair: bool,
    /// Indent with a real tab character instead of spaces.
    pub indent_with_tabs: bool,
    /// Editor tab / indent width (spaces).
    pub tab_size: u8,
    /// View a note opens in: "edit" | "preview".
    pub default_view: String,
    /// Where new notes are created: "root" | "current" (folder).
    pub new_note_location: String,
    /// Autosave debounce in milliseconds.
    pub autosave_ms: u32,
    /// Ask for confirmation before deleting.
    pub confirm_delete: bool,
    /// Highlight the editor's current line.
    pub highlight_active_line: bool,
    /// Show the characters of the markup not only where the cursor is.
    pub show_markup: bool,
    /// Auto-reopen the last vault on launch.
    pub reopen_last_vault: bool,
    /// Show file extensions (e.g. `.md`) in the file tree.
    pub show_md_extension: bool,
    /// Show the Git versioning panel and enable its features.
    pub git_enabled: bool,
    /// Auto-commit Git changes every N minutes (0 = off).
    pub git_auto_commit_minutes: u32,
    /// Ask for a description, not only for a title, when committing.
    pub git_description: bool,
    /// Ask for confirmation before discarding Git changes.
    pub confirm_discard: bool,
    /// What the last export was, and the next one starts with. "pdf" | "docx" | "html".
    pub export_format: String,
    /// Several notes in one file, not one for each.
    pub export_combine: bool,
    /// Leave out the YAML frontmatter.
    pub export_strip_frontmatter: bool,
    /// "a4" | "a5" | "letter".
    pub export_paper: String,
    pub export_landscape: bool,
    /// "narrow" | "normal" | "wide".
    pub export_margins: String,
    /// Of the text, in points.
    pub export_font_size: u8,
    /// "white" paper, or the "theme" of the app.
    pub export_colors: String,
    pub export_page_numbers: bool,
    /// Start with a list of the headings.
    pub export_contents: bool,
    /// The name of a note above it.
    pub export_title: bool,
    /// Every note on a page of its own.
    pub export_new_page: bool,
    /// Open the file when it is there.
    pub export_open: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            look: 1,
            theme: "dark".into(),
            colors: BTreeMap::new(),
            accent_color: None,
            editor_font_size: 18,
            editor_font_family: "serif".into(),
            heading_font_family: String::new(),
            code_font_family: "mono".into(),
            editor_line_height: 1.6,
            readable_line_width: true,
            content_width: 720,
            line_wrap: true,
            spellcheck: false,
            line_numbers: false,
            auto_pair: true,
            indent_with_tabs: false,
            tab_size: 4,
            default_view: "edit".into(),
            new_note_location: "current".into(),
            autosave_ms: 600,
            confirm_delete: true,
            highlight_active_line: false,
            show_markup: false,
            reopen_last_vault: true,
            show_md_extension: false,
            git_enabled: true,
            git_auto_commit_minutes: 0,
            git_description: false,
            confirm_discard: true,
            export_format: "pdf".into(),
            export_combine: true,
            export_strip_frontmatter: false,
            export_paper: "a4".into(),
            export_landscape: false,
            export_margins: "normal".into(),
            export_font_size: 11,
            export_colors: "white".into(),
            export_page_numbers: true,
            export_contents: false,
            export_title: true,
            export_new_page: false,
            export_open: true,
        }
    }
}

impl Settings {
    /// Files from before the redesign have all the old defaults written in them. Swap
    /// those for the new ones, and keep what the user has chosen.
    fn renewed(mut self) -> Self {
        if let Some(accent) = self.accent_color.take() {
            let colors = self.colors.entry(self.theme.clone()).or_default();
            colors.entry("accent".into()).or_insert(accent);
        }
        if self.look > 0 {
            return self;
        }
        let new = Self::default();
        if self.editor_font_family == "mono" {
            self.editor_font_family = new.editor_font_family;
        }
        if self.editor_font_size == 15 {
            self.editor_font_size = new.editor_font_size;
        }
        if self.editor_line_height == 1.7 {
            self.editor_line_height = new.editor_line_height;
        }
        self.readable_line_width = new.readable_line_width;
        self.highlight_active_line = new.highlight_active_line;
        self.look = new.look;
        self
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// The vault to auto-reopen on launch.
    pub last_vault: Option<PathBuf>,
    /// Recently-opened vaults, most-recent first.
    pub recent_vaults: Vec<PathBuf>,
    /// User preferences.
    pub settings: Settings,
}

fn config_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("config.json"))
}

/// The on-disk location of the config file, for display in the About section.
pub fn config_path(app: &AppHandle) -> Option<String> {
    config_file(app).map(|p| p.to_string_lossy().into_owned())
}

/// Load the config, falling back to defaults if absent/unreadable/malformed.
pub fn load(app: &AppHandle) -> Config {
    let Some(path) = config_file(app) else {
        return Config::default();
    };
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(_) => Config::default(),
    }
}

/// Persist the config (best-effort; failures are logged, not fatal).
fn save(app: &AppHandle, config: &Config) {
    let Some(path) = config_file(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match serde_json::to_string_pretty(config) {
        Ok(text) => {
            if let Err(e) = write_atomic(&path, text.as_bytes()) {
                eprintln!("[config] failed to save: {e}");
            }
        }
        Err(e) => eprintln!("[config] failed to serialize: {e}"),
    }
}

/// Record `vault` as the most recently opened (and the auto-reopen target).
pub fn record_vault(app: &AppHandle, vault: &Path) {
    let mut config = load(app);
    config.last_vault = Some(vault.to_path_buf());
    config.recent_vaults = push_recent(std::mem::take(&mut config.recent_vaults), vault);
    save(app, &config);
}

/// Move `vault` to the front of `recents` (de-duplicated, capped at MAX_RECENT).
fn push_recent(mut recents: Vec<PathBuf>, vault: &Path) -> Vec<PathBuf> {
    recents.retain(|p| p != vault);
    recents.insert(0, vault.to_path_buf());
    recents.truncate(MAX_RECENT);
    recents
}

/// The last vault path, but only if it still exists on disk.
pub fn last_vault(app: &AppHandle) -> Option<String> {
    load(app)
        .last_vault
        .filter(|p| p.is_dir())
        .map(|p| p.to_string_lossy().into_owned())
}

/// Recent vaults that still exist on disk, most-recent first.
pub fn recent_vaults(app: &AppHandle) -> Vec<String> {
    load(app)
        .recent_vaults
        .into_iter()
        .filter(|p| p.is_dir())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// The current user settings.
pub fn settings(app: &AppHandle) -> Settings {
    load(app).settings.renewed()
}

/// Replace and persist the user settings.
pub fn set_settings(app: &AppHandle, settings: Settings) {
    let mut config = load(app);
    config.settings = settings;
    save(app, &config);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(items: &[&str]) -> Vec<PathBuf> {
        items.iter().map(PathBuf::from).collect()
    }

    #[test]
    fn old_defaults_give_way_to_the_new_look() {
        let read = |json: &str| serde_json::from_str::<Settings>(json).unwrap().renewed();
        let new = Settings::default();
        let old = r#"{"theme":"dark","editorFontSize":15,"editorFontFamily":"mono","editorLineHeight":1.7,"readableLineWidth":false,"highlightActiveLine":true}"#;
        for json in [old, "{}"] {
            let got = read(json);
            assert_eq!(serde_json::to_string(&got).unwrap(), serde_json::to_string(&new).unwrap());
        }
        // What was chosen stays, and so does what is chosen after.
        let got = read(r#"{"theme":"nord","editorFontSize":17,"editorFontFamily":"sans","autosaveMs":100}"#);
        assert_eq!((got.theme.as_str(), got.editor_font_size, got.editor_font_family.as_str()), ("nord", 17, "sans"));
        assert_eq!(got.autosave_ms, 100);
        let got = read(r#"{"look":1,"theme":"dark","editorFontFamily":"mono","readableLineWidth":false}"#);
        assert_eq!((got.theme.as_str(), got.editor_font_family.as_str(), got.readable_line_width), ("dark", "mono", false));
    }

    #[test]
    fn the_one_color_of_older_versions_stays_in_the_theme_it_was_seen_in() {
        let read = |json: &str| serde_json::from_str::<Settings>(json).unwrap().renewed();
        let got = read(r##"{"look":1,"theme":"nord","accentColor":"#ff0000"}"##);
        assert_eq!(got.colors["nord"]["accent"], "#ff0000");
        let saved = serde_json::to_string(&got).unwrap();
        assert!(!saved.contains("accentColor"));
        assert_eq!(read(&saved).colors, got.colors);
        assert!(read(r#"{"look":1,"accentColor":null}"#).colors.is_empty());
    }

    #[test]
    fn recents_dedupe_and_move_to_front() {
        let recents = paths(&["/a", "/b", "/c"]);
        // Re-opening /c moves it to the front without duplicating.
        let updated = push_recent(recents, Path::new("/c"));
        assert_eq!(updated, paths(&["/c", "/a", "/b"]));
    }

    #[test]
    fn recents_prepend_new() {
        let updated = push_recent(paths(&["/a"]), Path::new("/new"));
        assert_eq!(updated, paths(&["/new", "/a"]));
    }

    #[test]
    fn recents_capped_at_max() {
        let mut recents = paths(&["/0", "/1", "/2", "/3", "/4", "/5", "/6", "/7"]);
        assert_eq!(recents.len(), MAX_RECENT);
        recents = push_recent(recents, Path::new("/new"));
        assert_eq!(recents.len(), MAX_RECENT);
        assert_eq!(recents[0], PathBuf::from("/new"));
        assert!(!recents.contains(&PathBuf::from("/7"))); // oldest dropped
    }
}
