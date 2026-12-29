// Thin, fully-typed wrappers around the Tauri command bridge.
// Every backend command is exposed here so the rest of the UI never touches
// raw `invoke()` strings — rename a command once, fix it once.

import { onBackButtonPress } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type {
  AppInfo,
  ChangeEvent,
  Changes,
  Deletion,
  ExportImages,
  ExportImagesNeeded,
  ExportOptions,
  FileNode,
  GitHubRepos,
  GitStatus,
  GraphData,
  History,
  LinkChanges,
  NoteInfo,
  Place,
  Relinked,
  Renamed,
  PaperPage,
  PdfFinish,
  RenderedNote,
  Settings,
  SourceFile,
  SignIn,
  SignInProgress,
  SyncAnswer,
  SyncOutcome,
  TagCount,
  TextHit,
  VaultInfo,
} from "./types";

/** Open the native folder picker and load the chosen vault. */
export function selectVault(): Promise<VaultInfo | null> {
  return invoke<VaultInfo | null>("select_vault");
}

/** Open a vault at an explicit path (e.g. restoring a recent vault). */
export function openVault(path: string): Promise<VaultInfo> {
  return invoke<VaultInfo>("open_vault", { path });
}

/** The last-opened vault path (to auto-reopen on launch), if it still exists. */
export function getLastVault(): Promise<string | null> {
  return invoke<string | null>("get_last_vault");
}

/** Recently-opened vaults that still exist, most-recent first. */
export function getRecentVaults(): Promise<string[]> {
  return invoke<string[]>("get_recent_vaults");
}

/** Load the persisted user settings. */
export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

/** The names of the fonts on this computer, or none where the system doesn't tell. */
export function installedFonts(): Promise<string[]> {
  return invoke<string[]>("installed_fonts");
}

/** Persist updated user settings. */
export function setSettings(settings: Settings): Promise<void> {
  return invoke<void>("set_settings", { settings });
}

/** App version + config-file location, for the Settings → About section. */
export function appInfo(): Promise<AppInfo> {
  return invoke<AppInfo>("app_info");
}

// --- Git (in-app vault versioning) ----------------------------------------

/** Current Git state of the vault (is-repo + change counts). */
export function gitStatus(): Promise<GitStatus> {
  return invoke<GitStatus>("git_status");
}

/** Initialize a Git repository at the vault root; returns the new status. */
export function gitInit(): Promise<GitStatus> {
  return invoke<GitStatus>("git_init");
}

/** Stage all changes and commit them; returns the resulting status. */
export function gitCommit(title: string, description = ""): Promise<GitStatus> {
  return invoke<GitStatus>("git_commit", { title, description });
}

/** Versions of the vault (`path` null) or of a note; the ones after `from`, if given. */
export function gitHistory(path: string | null, from: Place | null): Promise<History> {
  return invoke<History>("git_history", { path, from });
}

/** What changed in a version (null: since the last one), or only in the file `path`. */
export function gitChanges(id: string | null, path: string | null): Promise<Changes> {
  return invoke<Changes>("git_changes", { id, path });
}

/** The text of a file in a version. */
export function gitText(place: Place): Promise<string> {
  return invoke<string>("git_text", { place });
}

/** Put a file from a version back as `to`. With `keep`, what is there now is committed
 * first. Resolves to whether that changed anything. */
export function gitRestore(place: Place, to: string, keep: boolean): Promise<boolean> {
  return invoke<boolean>("git_restore", { place, to, keep });
}

/** Make the whole vault what it was in a version, after committing what is there now.
 * Resolves to whether that changed anything. */
export function gitGoBack(id: string): Promise<boolean> {
  return invoke<boolean>("git_go_back", { id });
}

/** Files created since the last commit, which discarding moves to the Trash. */
export function gitNewFiles(): Promise<string[]> {
  return invoke<string[]>("git_new_files");
}

/** Discard all changes since the last commit; returns the resulting status. */
export function gitDiscard(): Promise<GitStatus> {
  return invoke<GitStatus>("git_discard");
}

// --- GitHub ----------------------------------------------------------------

/** Whether the user can be offered GitHub at all. */
export function githubIsOffered(): Promise<boolean> {
  return invoke<boolean>("github_is_offered");
}

/** The user's name there, if they are signed in. */
export function githubLogin(): Promise<string | null> {
  return invoke<string | null>("github_login");
}

/** Get a code to sign in with. */
export function githubSignIn(): Promise<SignIn> {
  return invoke<SignIn>("github_sign_in");
}

/** Ask whether the code was typed. */
export function githubCheck(): Promise<SignInProgress> {
  return invoke<SignInProgress>("github_check");
}

/** Forget a code that wasn't typed. */
export function githubCancel(): Promise<void> {
  return invoke<void>("github_cancel");
}

/** Forget the account on this computer. */
export function githubSignOut(): Promise<void> {
  return invoke<void>("github_sign_out");
}

export function githubRepos(): Promise<GitHubRepos> {
  return invoke<GitHubRepos>("github_repos");
}

/** Keep the open vault the same as a repository. If that one has files of its own, resolves
 * to how many, and connects it only with `joins`. */
export function githubConnect(url: string, joins: boolean): Promise<number | null> {
  return invoke<number | null>("github_connect", { url, joins });
}

/** Leave the vault on this computer only. */
export function githubDisconnect(): Promise<void> {
  return invoke<void>("github_disconnect");
}

/** See whether GitHub has something new, without changing the vault. */
export function githubLook(): Promise<boolean> {
  return invoke<boolean>("github_look");
}

/** Put that together with what is in the vault. */
export function githubTake(answer: SyncAnswer | null): Promise<SyncOutcome> {
  return invoke<SyncOutcome>("github_take", { answer });
}

/** Send the versions that GitHub doesn't have. Null: it has something new first. */
export function githubSend(): Promise<number | null> {
  return invoke<number | null>("github_send");
}

/** Copy a repository into a folder that the user picks. Null if they picked none. */
export function githubCopy(url: string): Promise<string | null> {
  return invoke<string | null>("github_copy", { url });
}

/** The files that an export makes, and the notes in each. */
export function exportSources(scope: string, path: string, combine: boolean): Promise<SourceFile[]> {
  return invoke<SourceFile[]>("export_sources", { scope, path, combine });
}

/** Ask where the files called `names` go. False if cancelled. The commands below then
 * write them there, by their index. */
export function exportChoose(names: string[], format: string): Promise<boolean> {
  return invoke<boolean>("export_choose", { names, format });
}

/** Have the backend make all the files. `images` is what `exportImagesNeeded` asked for,
 * drawn. */
export function exportDocuments(options: ExportOptions, images: ExportImages): Promise<void> {
  return invoke<void>("export_documents", { options, ...images });
}

/** What these need drawn here, in the webview. */
export function exportImagesNeeded(options: ExportOptions): Promise<ExportImagesNeeded> {
  return invoke<ExportImagesNeeded>("export_images_needed", { options });
}

/** Make a PDF of what the window shows on paper, as file `index`; null only tries it out.
 * Says on which page each heading is. */
export function exportPrinted(index: number | null, how: PdfFinish): Promise<(number | null)[]> {
  return invoke<(number | null)[]>("export_printed", { index, how });
}

export function exportWebPage(index: number, html: string): Promise<void> {
  return invoke<void>("export_web_page", { index, html });
}

/** Open what was exported. */
export function exportOpen(): Promise<void> {
  return invoke<void>("export_open");
}

/** Let the user print what the window shows on paper. */
export function printPage(page: PaperPage, title: string): Promise<void> {
  return invoke<void>("print_page", { page, title });
}

/** Re-read the current vault's file tree. */
export function readVaultTree(): Promise<FileNode> {
  return invoke<FileNode>("read_vault_tree");
}

/** Read a Markdown note's contents. */
export function readNote(path: string): Promise<string> {
  return invoke<string>("read_note", { path });
}

/**
 * Save a Markdown note's contents (creates parent dirs as needed). With
 * `expected` set, rejects with a "Conflict" error if the file no longer holds
 * that content; null overwrites unconditionally.
 */
export function writeNote(
  path: string,
  content: string,
  expected: string | null,
): Promise<void> {
  return invoke<void>("write_note", { path, content, expected });
}

/** Create a new empty note; resolves to the refreshed tree. */
export function createNote(path: string): Promise<FileNode> {
  return invoke<FileNode>("create_note", { path });
}

/** Create a new folder; resolves to the refreshed tree. */
export function createFolder(path: string): Promise<FileNode> {
  return invoke<FileNode>("create_folder", { path });
}

/**
 * Rename/move a note or folder, and update the links to it in other notes. Those
 * in the `open` note come back as `links.openLinks`, for `retargetLinks`.
 */
export function renameEntry(
  from: string,
  to: string,
  open: { path: string; content: string } | null,
): Promise<Renamed> {
  return invoke<Renamed>("rename_entry", { from, to, open });
}

/** Save an image (`data` in base64) to the vault. Returns the name to show it by in a
 * note, which can differ from `name`. */
export function saveImage(name: string, mediaType: string, data: string): Promise<string> {
  return invoke<string>("save_image", { name, mediaType, data });
}

/** Notes with `query` in their text, best first. */
export function searchNotes(query: string): Promise<TextHit[]> {
  return invoke<TextHit[]>("search_notes", { query });
}

/** Make the changes that `renameEntry` gave for the links in the open note. */
export function retargetLinks(content: string, links: LinkChanges): Promise<string> {
  return invoke<string>("retarget_links", { content, links });
}

/** What the links to headings of the note at `path` call them, once for each link. */
export function headingLinks(path: string, open: { path: string; content: string }): Promise<string[]> {
  return invoke<string[]>("heading_links", { path, open });
}

/** Change what the links to headings of a note call them, except in the `open` note. */
export function renameHeadings(path: string, names: Record<string, string>, open: string | null): Promise<Relinked> {
  return invoke<Relinked>("rename_headings", { path, names, open });
}

/** The text of the open note with the same changes. */
export function renameHeadingsIn(
  path: string,
  names: Record<string, string>,
  open: { path: string; content: string },
): Promise<string> {
  return invoke<string>("rename_headings_in", { path, names, open });
}

/**
 * Compile all notes under `dir` into a single file at `output`; returns the tree.
 * Rejects with "AlreadyExists" if that note exists and `overwrite` is false.
 */
export function compileFolder(dir: string, output: string, overwrite: boolean): Promise<FileNode> {
  return invoke<FileNode>("compile_folder", { dir, output, overwrite });
}

/** Delete a note or folder; resolves to the refreshed tree. */
export function deleteEntry(path: string): Promise<FileNode> {
  return invoke<FileNode>("delete_entry", { path });
}

/** Render the text of the note at `path` into sanitized HTML + parsed frontmatter +
 * links/tags. */
export function renderMarkdown(path: string, content: string): Promise<RenderedNote> {
  return invoke<RenderedNote>("render_markdown", { path, content });
}

/** Toggle the index-th task-list checkbox in `content`; returns updated text. */
export function toggleTask(content: string, index: number): Promise<string> {
  return invoke<string>("toggle_task", { content, index });
}

/** Rebuild the vault link/tag index from disk. */
export function refreshIndex(): Promise<void> {
  return invoke<void>("refresh_index");
}

/** Get the note-relationship graph for the Graph View. */
export function getGraph(): Promise<GraphData> {
  return invoke<GraphData>("get_graph");
}

/** Get the notes that link to `path`, each with the line that the link is in. */
export function getBacklinks(path: string): Promise<TextHit[]> {
  return invoke<TextHit[]>("get_backlinks", { path });
}

/** Get every note with what the list of notes shows of it. */
export function listNotes(): Promise<NoteInfo[]> {
  return invoke<NoteInfo[]>("list_notes");
}

/** Get the vault-wide tag census (sorted by count). */
export function getTags(): Promise<TagCount[]> {
  return invoke<TagCount[]>("get_tags");
}

/** Resolve a raw wikilink target to a note path, if one exists. */
export function resolveLink(target: string): Promise<string | null> {
  return invoke<string | null>("resolve_link", { target });
}

/**
 * Subscribe to external filesystem changes emitted by the Rust watcher.
 * Returns an unlisten function — call it on teardown to avoid leaks.
 */
export function onVaultChanged(
  handler: (event: ChangeEvent) => void,
): Promise<UnlistenFn> {
  return listen<ChangeEvent>("vault://changed", (e) => handler(e.payload));
}

/**
 * Subscribe to the backend's "the window wants to close" request. The handler
 * should flush unsaved edits and then close the window (the close was deferred
 * in Rust so edits aren't lost).
 */
export function onBeforeClose(handler: () => void | Promise<void>): Promise<UnlistenFn> {
  return listen("app://before-close", () => void handler());
}

/** Tell the backend we'll close the window ourselves, so it doesn't force it. */
export function closeAcknowledged(): Promise<void> {
  return invoke<void>("close_acknowledged");
}

/** Paste as ⌘V does. False where only the page itself can. */
export function paste(): Promise<boolean> {
  return invoke<boolean>("paste");
}

/** Tell macOS not to wait for the app to quit: the user has to decide first. */
export function declineQuit(): Promise<void> {
  return invoke<void>("decline_quit");
}

/** What was deleted on a phone and can still be put back. Elsewhere the system has a Trash. */
export function listDeleted(): Promise<Deletion[]> {
  return invoke<Deletion[]>("list_deleted");
}

export function readDeleted(time: number, file: string): Promise<string> {
  return invoke<string>("read_deleted", { time, file });
}

/** Resolves to where the files are now. */
export function restoreDeleted(time: number): Promise<string[]> {
  return invoke<string[]>("restore_deleted", { time });
}

export function removeDeleted(time: number): Promise<void> {
  return invoke("remove_deleted", { time });
}

/** Close the app, on Android. */
export function leaveApp(): Promise<void> {
  return invoke("leave_app");
}

/** The back button of Android was pressed. With a listener, nothing else happens then. */
export async function onBackButton(handler: () => void): Promise<void> {
  await onBackButtonPress(handler);
}
