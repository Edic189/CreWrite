<div align="center">
  <img src="screenshots/banner.svg" alt="CreWrite" width="640" />
</div>

# CreWrite

**A fast, local-first, plain-text Markdown note-taking app.** Your notes are just
`.md` files in a folder you choose — no proprietary database, no lock-in, no cloud
account required. Built with [Tauri 2](https://tauri.app) (Rust) + a lightweight
TypeScript/Vite frontend and a [CodeMirror 6](https://codemirror.net) editor.

> Think of it as a small, hackable, Obsidian-style vault editor that you fully own.
> Open a directory, write Markdown, link notes with `[[wikilinks]]`, and everything
> stays as readable text on your own disk.

[![License: Source-Available](https://img.shields.io/badge/License-Source--Available-blue.svg)](LICENSE)
![Built with Tauri](https://img.shields.io/badge/built%20with-Tauri%202-24C8DB.svg)
![Frontend](https://img.shields.io/badge/frontend-TypeScript%20%2B%20Vite-3178C6.svg)
![Backend](https://img.shields.io/badge/backend-Rust-CE412B.svg)

![A note in CreWrite, with the folders and the list of notes beside it](screenshots/main-interface.png)

## About this project

I know there are already many apps like this one. Obsidian is the best known, and most of
them can do more. CreWrite isn't meant to compete with them. **I made it only for my own
needs**, so that I have notes which look and work the way I like, in files that stay mine.
It is public in case someone else finds it useful, or wants to see how such an app is put
together.

What that means in practice:

- It does what I need, and changes when I need it to. Please don't expect support as you
  would from a company.
- I use it on macOS. It is built with Tauri, so it should also build for Windows and
  Linux, but it hasn't been tested there.
- **AI was used to make it**: for much of the code and the tests, for the icon, and for
  this README. What the app should do and how it should look was up to me.

## What it can do

| To… | there is… |
|---|---|
| **Write** | Markdown that looks finished while you type: headings, tables, images, diagrams, formulas, callouts, tasks, properties. A `/` menu and a bar for selected text. |
| **Draw** | Diagrams put together with the mouse: add shapes, connect them, name them. The note keeps plain Mermaid code, which you can copy. |
| **Read** | One switch between writing and reading, at the same place in the note. Mermaid diagrams and formulas in both. |
| **Connect** | `[[links]]` between notes, `#tags`, a list of the notes that mention this one, and a graph of them all. |
| **Find** | Any note by a few letters of its name, or by what is written in it. |
| **Keep safe** | Saves by itself, never leaves half a file, asks when another program changed the same note, deletes to the Trash. |
| **Go back** | Git is built in. Commit with a title and a description, see what changed word by word, and bring back any earlier version of a note, or of all of them. |
| **Have it everywhere** | Connect the notes to a private repository on GitHub, and open them on your other computers and your Android phone. Changes from two of them are put together. |
| **Export** | PDF, Word and web pages, for one note, a folder or everything. Nothing else to install. |
| **Make it yours** | 14 themes, colors of your own, the typeface, size and width of the text. |

The details are under [Features](#features).

---

## Table of contents

- [About this project](#about-this-project)
- [What it can do](#what-it-can-do)
- [Why CreWrite](#why-crewrite)
- [Features](#features)
- [Screenshots](#screenshots)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Install & run (development)](#install--run-development)
  - [Build a production app](#build-a-production-app)
- [Usage guide](#usage-guide)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Where your data lives](#where-your-data-lives)
- [Settings reference](#settings-reference)
- [Contributing](#contributing)
- [License](#license)
- [Acknowledgements](#acknowledgements)
- [A note from the author](#a-note-from-the-author)

---

## Why CreWrite

Most note apps trap your writing in a proprietary format or a remote server. CreWrite
takes the opposite stance:

- **Plain text, forever.** Every note is a standard Markdown (`.md`) file. You can
  open, grep, sync, back up, or edit your vault with any other tool — CreWrite never
  owns your data.
- **Local-first.** No account, no telemetry, no network requirement. Files live in a
  folder you pick (a *vault*). Nothing leaves your machine unless you make it: only a
  vault that you connect to GitHub is sent there, and to nobody else.
- **Fast and small.** A Rust core (via Tauri) handles the filesystem, Markdown
  rendering, indexing, and export. The UI is dependency-light vanilla TypeScript —
  no heavyweight framework.
- **Safe by construction.** Rendered HTML is sanitized server-side, deletes go to the
  OS Trash (recoverable), and unsaved edits are flushed before the window closes.

---

## Features

### Vaults & files
- **Open any folder as a vault** — your notes are the `.md` files inside it.
- **Recent vaults & auto-reopen** — CreWrite remembers your last vault and the most
  recent ones, and reopens the last one on launch.
- **Three areas**: folders and tags, the notes in what you picked there, and the note.
  Each note is listed with its first lines and when it was last changed, newest first.
  The first two areas can be hidden (`⌥⌘S` / `Ctrl+Alt+S`).
- **All notes** and **Today** gather notes from every folder.
- **Create notes and folders** in the folder that is shown. A new note opens with its
  title ready to be typed.
- **Drag & drop** a note or a folder onto a folder to move it, or use *Move to a folder…*
  in its menu.
- **Rename** a note by editing its title, and a folder from its menu.
- **Menus** — right-click a note or a folder, or use the `…` above the note, for
  everything that can be done with it. A right click works in the text, in the graph and
  on the drawing of a diagram too.
- **Back and forward** through the notes you had open.
- **Delete to the OS Trash** (recoverable from Finder/Explorer) — never a silent
  permanent delete.
- **Search** by note name and in the text of all notes, regardless of case. Opening a
  result goes to the match.
- **Quick open** (`⌘/Ctrl+O`) — type a few letters of a note's name, with or without
  accents (`zc` finds *Zeleni čaj*). It offers the last notes first, and can create one.
- **Links follow** — renaming or moving a note or folder updates the links to it, both
  `[[wikilinks]]` and Markdown links. A note that moves keeps its images.
  When a heading gets another name, CreWrite offers to update the links to it.
- **Live external-change sync** — a Rust file watcher keeps the lists, index, and open
  note in sync when files change on disk. If a note changes while you're editing it,
  CreWrite pauses autosave and lets you keep your version, the other one, or both.

### Writing & editing
- **Writing in the rendered text** — headings, emphasis, links, tags, lists, quotes,
  code, images, tables, callouts and properties look as they do when you read them. The
  Markdown symbols show only where the cursor is, or always (a setting). Click a link or
  a tag to follow it, a checkbox to tick it; hold `⌘/Ctrl` to follow a link whose symbols
  are showing.
- **Tables you write in** — `Tab` and `Enter` go through the cells and add rows, and the
  `⋯` button adds, aligns and deletes rows and columns. The note keeps a plain Markdown
  table; what you type or paste can't break it.
- **Mermaid diagrams, drawn as you write them** — with the cursor in a ` ```mermaid `
  block the diagram is under its source and follows it; elsewhere it is in its place.
- **Diagrams put together by hand** — *Edit* on a diagram, or *Diagram* in the `/` menu
  for a new one. The Mermaid code is beside the drawing and changes both ways; copy it, or
  the drawing as a picture. Only the part you change is changed in the code, `⌘/Ctrl+Z`
  takes back each step, and in the note all of it is one. Mermaid places the shapes.
  - **Flowcharts** — add a shape with a click or by dragging it in, draw an arrow from one
    to another, double-click to write, and change shapes, colors, lines, groups and the
    direction.
  - **Mind maps** — `Tab` adds an idea under the chosen one and `Enter` one next to it.
    Drag an idea onto another to move it there with everything under it.
  - **Sequence diagrams** — drag from one participant's line to another's for a message, at
    the height where it happens, and drag messages up or down. `Tab` adds the answer.
    Notes, loops, alternatives and numbers are there too.
  - **Gantt charts, timelines and pies** — written in a table under the drawing. `Enter`
    goes to the next row or adds one, and rows are dragged into another order. A task
    starts on a date or after others, picked by name, and takes “5 days” or “2 weeks”.
  - Other kinds start from an example and are changed in the code, with the drawing beside
    it.
- **Formulas, drawn as you write them** — LaTeX between `$` signs in text (`$a^2$`), or
  between `$$` on lines of its own, where the drawing is under the source as with
  diagrams. Prices stay prices: `5$, 10$` isn't a formula.
- **`/` menu** — type `/` on an empty line for headings, lists, a table, a callout, code,
  a diagram, a formula, properties and more, or `/` and a letter within text for a link,
  an image, a formula or the date.
- **Right-click menu** — put in a diagram, a table, an image and the like under the
  paragraph you clicked; turn a line into a heading or a list; format, cut, copy and
  paste. On a link, a diagram, a formula, an image or a table it has what can be done with
  that. With `Shift` the system's menu opens, which also knows how a word is spelled.
- **Bar for selected text** — bold, italic, strikethrough, highlight, code, link, and the
  kind of the line.
- **`==highlighted text==`**, also when reading and in Word exports.
- **`[[wikilink]]` and `#tag` autocomplete** sourced from your existing notes.
- **Formatting shortcuts** (`⌘/Ctrl+B`, `⌘/Ctrl+I`, `⌘/Ctrl+K` for a link) and
  **find/replace** (`⌘/Ctrl+F`).
- **Auto-pairing** of brackets/quotes, configurable **tab vs. spaces** indentation,
  optional **line numbers**, soft **line wrapping**, and **spellcheck**.
- **Autosave** with a configurable debounce, plus save-on-blur / save-on-quit so you
  never lose the last few keystrokes. Each save replaces the file in one step, so a full
  disk or a crash can't leave a half-written note.

### Reading & preview
- **Writing ⇄ Reading** (`⌘/Ctrl+E`) — one switch, by design *not* a split view, which
  stays at the same place in the note. Both use the same typeface and column.
- **GFM rendering** (headings, tables, task lists, code fences, etc.) parsed in Rust
  with [`pulldown-cmark`] and **sanitized** with [`ammonia`] (XSS-safe).
- **Interactive preview** — tick task-list checkboxes directly in reading mode and the
  change is written back to the source `.md`.
- **YAML frontmatter** is parsed and shown as a tidy "properties" panel.
- **Callouts** — a quote that starts with `[!note] Title` is a box with that title, in
  the color of its kind (`tip`, `warning`, `danger`…). With `[!note]-` it is folded.
- **Images** from the vault: `![](path.png)` and `![[name.png]]`, also with a size
  (`![[name.png|300]]`). Paste or drop an image into a note and it is saved to the
  vault's `attachments` folder.
- **Mermaid diagrams** — ` ```mermaid ` blocks are drawn (Mermaid loads with the first).
- **Formulas** — `$…$` and `$$…$$` are drawn with KaTeX, which also loads with the first.
- **External links**, also plain addresses in the text, open in your system browser (never inside the app webview).

### Knowledge graph
- **`[[wikilinks]]`** and Markdown links (`[text](folder/note.md)`) resolve to notes;
  missing links can create the target note. A link can also lead to a heading or a
  `^block`: `[[note#Heading]]`, `[text](note.md#heading)`, or `[[#Heading]]` in the
  same note.
- **`#tags`** are clickable and listed below the folders with counts. Picking one shows
  its notes.
- **Backlinks** are at the end of the note: every note that mentions it, with the sentence
  the link is in. Clicking one opens that note at the link.
- **Graph** of all notes, or only of those around one (*Show in graph* in its menu), up to
  three links away. Pick a folder or a tag, or type a name, to light up its notes. Point at
  a note to see what it is linked with, click to open it, drag to move it.

### Version control (built-in Git)
- **Git in one line** below the folders — it says how many files changed, and clicking it
  turns Git on for the vault, commits, discards, or shows the history. Uses a
  **compiled-in libgit2**, so there's **no system `git` install required**.
- **Commit** everything with a title and, if you want, a description (a setting asks for it
  every time). Optional **auto-commit** on a timer for hands-off backups.
- **History** of a note, also from before it was renamed, or of the whole vault: what
  changed in each version, word by word, or the note as it was.
- **Go back** to any version, with one note or with everything. What you have now is
  committed first, so going back can be undone the same way. Deleted files can be brought
  back too.
- **Discard** what changed since the last commit, in one file or in all. Files created
  since then go to the Trash.
- It's a normal Git repo on disk — clone it, push it elsewhere, or open it in any other
  Git tool.

### GitHub (optional, on macOS and Android)
- ***Connect to GitHub…*** in the menu of the Git line sends the vault to a repository of
  yours, with its history. You sign in on GitHub's own page with a short code, so CreWrite
  never sees your password, and there you choose which repositories it may use.
- **From then on by itself:** every commit is sent, and what is new there is fetched when
  you open the vault, come back to the window, and every five minutes. Without a
  connection, commits wait. The line below the folders says how it is going.
- ***Open from GitHub…*** in the menu of the vault, or on the first page, gets the notes on
  another computer.
- **On a phone**, *Connect to GitHub…* brings the notes that are there. What you write is
  committed and sent when you leave the app.
- **Changes from two devices** are put together. Where both have changed the same place,
  you see both versions side by side and choose one of them, or keep both. Nothing is
  overwritten without asking, and nothing that is on GitHub is ever forced away.
- The key to your account is in the keychain of macOS, or locked with the key store of
  Android. GitHub takes no files over 100 MB,
  so those stay on the device, and the menu says which.
- So far, CreWrite is registered on GitHub for its author's account only. To connect yours,
  [register a GitHub App](https://github.com/settings/apps/new) with *Enable Device Flow*,
  *Contents: Read and write* and no webhook, and put its Client ID and its name in
  `src-tauri/src/github/mod.rs`. No secret is needed.
- It isn't live like Google Docs, and a private repository isn't encrypted: GitHub can read
  it. Deleted notes stay in the history.

### Android
- The same notes, editor, themes, graph and history, laid out for a phone: one screen at a
  time, a bar for formatting above the keyboard, and menus when you hold something down.
- The notes are in the app's own folder, so removing the app removes them too. Connect them
  to GitHub to have them elsewhere.
- **Deleted notes** are in a *Trash* of the app's own, from which they can be put back.
- There is no export, printing or drawing of diagrams with the mouse. Diagrams are written
  as Mermaid code.

### Export & compile
- **Built-in export to PDF, Word and web pages**, without Pandoc or any other tool.
- **A PDF looks the way the note does when you read it** — your fonts, sharp formulas and
  diagrams, links that work, also from note to note. The headings are listed beside it in
  PDF readers. (On macOS, which prints it. On other systems a simpler PDF is made with
  [`genpdf`].)
- **A web page is one file** with its fonts and images in it, that any browser opens.
- **In Word**, made with [`docx-rs`], headings, lists, tables, links and page numbers are
  Word's own. Diagrams and formulas are pictures.
- Choose the **paper**, its margins and the size of text, **white paper or the colors of the
  app**, page numbers, a **list of headings** at the start, and a new page for each note.
  The dialog remembers what you chose.
- Export a **note, a folder or the whole vault**, into one file or one for each note, with or
  without the properties.
- **Print** a note (`⌘P`) with the system's dialog, on macOS.
- **Join a folder** into a single Markdown file (each note prefixed with an `# H1`,
  frontmatter stripped) — great for assembling a long document from many notes.

### Appearance & settings
- **Settings on a page of their own**, with a field to find one. Every theme is drawn in its
  own colors, and a piece of a note shows what the fonts, size and widths do. What you
  changed can be reset one by one.
- **14 built-in themes** — the staples (Dark, Light, Grey, Forest, Winter, Sea, Retro,
  Summer) plus a fun set (Dracula, Nord, Gruvbox, Mocha, Neon, Rosé) — picked from
  visual color **swatches**.
- **Colors of your own** for each theme: the background, the columns, text, headings, accent,
  links, highlighted text and code. Text that you didn't color stays readable on a new
  background, and CreWrite tells you when a color of yours is hard to read.
- **39 fonts that come with the app**, from Literata and EB Garamond to Inter and JetBrains
  Mono, and those that are on the computer (listed on macOS, elsewhere by their name). The
  text, headings and code can each have their own, and a piece of a note shows a font before
  you choose it.
- Tunable **font size**, **line height**, and a **readable line width** that centers text in a
  comfortable column.

---

## Screenshots

The notes in the pictures are made up.

**Writing** — the text is drawn as you type. Here the `/` menu, under a table that is
written in cell by cell.

![The / menu open in a note, under a table](screenshots/editor.png)

**Reading** — a finished note, here with a Mermaid diagram and in the light theme. The
notes that mention it are listed at its end.

![A note with a diagram in reading mode, in the light theme](screenshots/mermaid.png)

**Drawing** — a flowchart being put together, with its Mermaid code beside it.

![A flowchart with a chosen shape, the shapes to add on the left and the code on the right](screenshots/diagram.png)

**Graph** — how the notes are connected.

![The graph of notes and the links between them](screenshots/graph.png)

**History** — the versions of a note, and what changed in each. Any of them can be brought
back.

![The history of a note, with the words that changed marked](screenshots/history.png)

**Commit** — with a title and, if you want, a description.

![The dialog for a commit, with a title and a description](screenshots/commit.png)

**Settings** — 14 themes, each with colors that you can change, and a sample of the text while
you set it up.

![The settings with the 14 themes](screenshots/themes.png)

![The colors of a theme, with a sample above them](screenshots/colors.png)

![The settings of the text, with a sample above them](screenshots/text.png)

**Export** — to PDF, Word or a web page, from the app itself.

![The export dialog](screenshots/export.png)

---

## Tech stack

| Layer        | Technology |
|--------------|------------|
| Shell / desktop | [Tauri 2](https://tauri.app) (Rust) |
| Backend logic   | Rust — filesystem, Markdown, indexing, export |
| Frontend        | Vanilla **TypeScript** + [Vite](https://vitejs.dev) |
| Editor          | [CodeMirror 6](https://codemirror.net) |
| Markdown        | [`pulldown-cmark`] (GFM) + [`ammonia`] (sanitizer) |
| Diagrams        | [Mermaid](https://mermaid.js.org) (lazy-loaded), and [Visimer](https://github.com/inkeep/visimer) to change the code of flowcharts and sequence diagrams |
| Formulas        | [KaTeX](https://katex.org) (lazy-loaded) |
| Fonts           | 39 free ones from [Fontsource](https://fontsource.org), read from the app itself |
| Export          | WebKit's printing + [`lopdf`] (PDF on macOS), [`genpdf`] (PDF elsewhere), [`docx-rs`] (Word) |
| Versioning      | [`git2`] (vendored libgit2 — no system git) |
| GitHub          | A [GitHub App](https://docs.github.com/en/apps) with device flow; requests through the system's `NSURLSession` |
| Delete safety   | [`trash`] crate (OS Trash) |
| File watching   | [`notify`] crate |

[`pulldown-cmark`]: https://crates.io/crates/pulldown-cmark
[`ammonia`]: https://crates.io/crates/ammonia
[`docx-rs`]: https://crates.io/crates/docx-rs
[`lopdf`]: https://crates.io/crates/lopdf
[`genpdf`]: https://crates.io/crates/genpdf
[`git2`]: https://crates.io/crates/git2
[`trash`]: https://crates.io/crates/trash
[`notify`]: https://crates.io/crates/notify

---

## Architecture

CreWrite keeps a clean split between a **typed command bridge** and pure logic:

- The frontend never calls raw Tauri `invoke()` strings directly — every backend
  command is wrapped in `src/api.ts`, so the rest of the UI stays decoupled.
- Rust commands (`src-tauri/src/commands.rs`) are intentionally thin: they validate
  the session, delegate to pure modules (`vault`, `markdown`, `index`, `export`,
  `compile`, `config`), and shape the response. Errors flow back as a single typed
  `AppError`.
- **Markdown is rendered and sanitized in Rust** before it ever reaches the DOM, so
  the preview can't execute injected scripts.
- **All paths are validated** against the vault root (no traversal outside the vault).
- **Settings and recent vaults** persist as a small `config.json` in the OS app-config
  directory (no extra database).

---

## Project structure

```
CreWrite/
├── index.html               # Vite entry
├── package.json             # Frontend deps & scripts
├── vite.config.ts
├── src/                     # Frontend (TypeScript)
│   ├── main.ts              # App shell, wiring, state orchestration
│   ├── api.ts               # Typed wrappers around every Tauri command
│   ├── store.ts             # Minimal app state
│   ├── noteSession.ts       # Saving the open note + changed-on-disk conflicts
│   ├── noteHistory.ts       # Back and forward through the notes
│   ├── githubSync.ts        # When to get and send, and what went wrong
│   ├── clashChoice.ts       # What was chosen between two versions of notes
│   ├── notesView.ts         # Which notes a folder, a tag or Today shows
│   ├── types.ts             # TS mirrors of the Rust types
│   ├── paths.ts             # Paths within the vault, and the file tree
│   ├── styles.css           # Themes + layout
│   └── ui/
│       ├── editor.ts        # CodeMirror 6 editor
│       ├── liveView.ts      # Draws the Markdown while writing, using drawing.ts
│       ├── tables.ts        # Tables while writing, with tableText.ts for their text
│       ├── callouts.ts      # Which quotes are callouts, and of what kind
│       ├── properties.ts    # Properties while writing
│       ├── liveImages.ts    # Images while writing
│       ├── liveBlocks.ts    # Diagrams and formulas while writing: in place or under
│       ├── liveDiagrams.ts  # Which blocks are diagrams, with blockWidget.ts
│       ├── liveFormulas.ts  # The same for formulas
│       ├── diagram.ts       # Draws a diagram, for all that show one
│       ├── designer.ts      # The page where a diagram is put together
│       ├── designerCanvas.ts # Its drawing: choosing, connecting, writing, zooming
│       ├── craft.ts         # What each kind of diagram has to know for that page
│       ├── flowCraft.ts     # Flowcharts on the drawing, with shapes.ts to choose from
│       ├── flowchart.ts     # Changes in their code
│       ├── flowModel.ts     # Checks them against what Mermaid reads
│       ├── mindCraft.ts     # Mind maps on the drawing, with mindmap.ts for the code
│       ├── sequenceCraft.ts # Sequence diagrams, with sequence.ts for the code
│       ├── sheetCraft.ts    # Those with a table: gantt.ts, timeline.ts and pie.ts
│       ├── sheetView.ts     # The table: writing, adding and moving rows
│       ├── sheet.ts         # What a table is, for all three
│       ├── diagramModels.ts # What Mermaid reads in them
│       ├── plainText.ts     # Texts in the code with as few special signs as can be
│       ├── mermaidCode.ts   # The code beside the drawing
│       ├── diagramKinds.ts  # What a new diagram can start as
│       ├── diagramPlace.ts  # Where in the note it is, and how that gets the changes
│       ├── formula.ts       # Draws a formula, for all that show one
│       ├── cursorPlaces.ts  # Where the markup is shown: at the cursor
│       ├── noteImage.ts     # Where an image in a note is loaded from
│       ├── blocks.ts        # Commands: kinds of lines, new blocks, links
│       ├── slashMenu.ts     # The menu that "/" opens
│       ├── editorMenu.ts    # The menu of a right click in the text
│       ├── contextMenu.ts   # Right clicks elsewhere, with clipboard.ts
│       ├── selectionBar.ts  # The bar above selected text
│       ├── noteSyntax.ts    # [[links]], #tags and ==highlights== for its parser
│       ├── formulaSyntax.ts # Formulas for its parser (math.rs has the same rules)
│       ├── lineNumbers.ts   # Line numbers in the margin
│       ├── pasteImages.ts   # Images pasted or dropped into a note
│       ├── headings.ts      # Which heading a link names
│       ├── headingNames.ts  # Which headings were renamed, and links to them
│       ├── docSwap.ts       # Keeps the undo history of notes apart
│       ├── lineMap.ts       # Source lines ⇄ places in the preview
│       ├── quickOpen.ts     # ⌘O, with noteMatch.ts for finding the notes
│       ├── preview.ts       # Sanitized HTML preview + Mermaid + formulas + tasks
│       ├── tree.ts          # Folders (selection, drag & drop)
│       ├── noteList.ts      # Notes of the shown folder, or search results
│       ├── mentions.ts      # Backlinks at the end of the note
│       ├── menu.ts          # Menus of notes, folders and the vault
│       ├── git.ts           # The Git line and its menu
│       ├── githubDialog.ts  # Signing in to GitHub, and picking a repository
│       ├── clashes.ts       # Choosing between two versions of a note
│       ├── commitDialog.ts  # Title and description of a commit
│       ├── history.ts       # Versions of a note or of the vault
│       ├── wordDiff.ts      # Which words differ between two versions
│       ├── toggleWrap.ts    # Puts `**`, `*`… around text, or takes them away
│       ├── graph.ts         # Graph view
│       ├── graphLayout.ts   # Its force-directed layout
│       ├── graphModel.ts    # Which notes and links it shows, and where labels fit
│       ├── view.ts          # A page in place of the notes (settings, graph, …)
│       ├── settings.ts      # Settings, with settingsList.ts for what can be set
│       ├── controls.ts      # Switches, sliders and choices
│       ├── colors.ts        # The user's own colors, with ownColors.ts to show them
│       ├── fonts.ts         # The fonts to choose from, with fontFiles.ts for their files
│       ├── fontPicker.ts    # The list of them
│       ├── export.ts        # Export dialog
│       ├── paper.ts         # Lays notes out for a PDF, for printing and for a web page
│       ├── paperPage.ts     # Sizes of paper and margins
│       ├── webPage.ts       # Puts those notes in one HTML file, with cssRules.ts
│       ├── mermaidImage.ts  # Draws diagrams for export, or to copy
│       ├── formulaImage.ts  # Draws formulas for export
│       ├── vaultImage.ts    # Draws images from the vault for export
│       ├── glyphImage.ts    # Draws emoji for PDF export
│       ├── canvas.ts        # Turns those drawings into image data
│       ├── modal.ts         # In-app prompt/confirm dialogs
│       └── icons.ts         # Line icons (inlined SVG)
├── tests/                   # Tests of the frontend (npm test)
└── src-tauri/               # Backend (Rust)
    ├── Cargo.toml
    ├── tauri.conf.json
    └── src/
        ├── lib.rs           # Tauri builder + command registration
        ├── commands.rs      # The invoke() command layer
        ├── state.rs         # The open vault and its index
        ├── error.rs         # The one error type of all commands
        ├── vault/           # Path validation + filesystem ops
        ├── markdown.rs      # GFM render + sanitize + task toggle
        ├── highlight.rs     # ==highlighted text==
        ├── math.rs          # Which `$…$` are formulas
        ├── android.rs       # What only Android's own code can do (see gen/android)
        ├── callouts.rs      # > [!note] boxes
        ├── index.rs         # Links / tags / backlinks / graph
        ├── relink.rs        # Updates links when a note is renamed or moved
        ├── search.rs        # Search in the text of all notes
        ├── export/          # Markdown → DOCX / PDF, and printing on macOS
        ├── compile.rs       # Concatenate a folder into one file
        ├── git.rs           # Commits and discards, with the built-in libgit2
        ├── git/history.rs   # Versions, and going back to them
        ├── git/sync.rs      # The same versions here and on GitHub
        ├── git/merge.rs     # Puts two versions of a note together
        ├── git/transport.rs # Git over HTTPS
        ├── github/          # The account on GitHub, its keychain item, requests
        ├── config.rs        # Settings + recent vaults (config.json)
        ├── fonts.rs         # The names of the fonts on this computer (macOS)
        ├── paste.rs         # Pastes from a menu on macOS, as ⌘V does
        ├── quit.rs          # Saves the open note before macOS quits the app
        └── watcher.rs       # Filesystem change events
```

---

## Getting started

### Prerequisites

CreWrite is a Tauri 2 app, so you need both a JavaScript and a Rust toolchain:

1. **[Rust](https://www.rust-lang.org/tools/install)** (stable) — includes `cargo`.
2. **[Node.js](https://nodejs.org)** 18+ and `npm`.
3. **Platform dependencies for Tauri** — follow the official prerequisites guide for
   your OS: <https://tauri.app/start/prerequisites/>.
   - **macOS:** Xcode Command Line Tools (`xcode-select --install`).
   - **Windows:** Microsoft C++ Build Tools + the WebView2 runtime.
   - **Linux:** `webkit2gtk`, `libappindicator`, and related packages (see the guide).

### Install & run (development)

```bash
# 1. Install frontend dependencies
npm install

# 2. Launch the app in development (hot-reloading webview + Rust)
npm run tauri dev
```

`npm run tauri dev` starts the Vite dev server (port 1420) and the Tauri shell
together. The first run compiles the Rust crate, so it takes a little while; later
runs are fast.

> Want just the web frontend in a browser (no native shell)? `npm run dev` serves the
> UI on <http://localhost:1420>, but native features (file dialogs, the filesystem,
> export, Trash) only work inside the Tauri shell.

### Build a production app

```bash
# Type-check + bundle the frontend, then build the native app + installers
npm run tauri build
```

The packaged binaries/installers are written under `src-tauri/target/release/`
(and `.../bundle/` for installers), matching your current platform.

For Android, install the SDK and the NDK as in
[Tauri's guide](https://tauri.app/start/prerequisites/#android), and then:

```bash
# An app that can be installed on a phone or in the emulator, for trying it out
npm run tauri android build -- --debug --apk --target aarch64
```

It is written under `src-tauri/gen/android/app/build/outputs/apk/`. Without `--debug` it is
much smaller, but has to be signed with a key of your own.

### Useful checks

```bash
npm run build              # tsc type-check + Vite production bundle
npx tsc --noEmit           # type-check only
npm test                   # frontend unit tests (Node 22.18+)
cargo test --lib           # Rust unit tests  (run inside src-tauri/)
cargo check                # fast Rust compile check (run inside src-tauri/)
```

---

## Usage guide

1. **Open a vault.** Click *Open a folder…* and pick any folder. Its `.md` files are
   listed as notes. On the next launch CreWrite reopens it automatically. The name of the
   vault, top left, leads to your other vaults.
2. **Create notes.** Pick a folder and press `⌘/Ctrl+N`; the `+` beside *Folders* makes a
   folder. New notes can go to the shown folder or the vault root (a setting).
3. **Write Markdown** and see it rendered as you type. Type `[[` to autocomplete a link
   to another note, or `#` to autocomplete a tag.
4. **Switch to reading** with the *Reading* button to see rendered output, tick task
   checkboxes, view frontmatter properties, and see diagrams and formulas.
5. **Navigate your knowledge.** Click wikilinks and tags, see at the end of a note where
   it is mentioned, or open the **graph view** to see how notes connect.
6. **Export** from the menu of a note, a folder or the vault — pick PDF, Word or a web page,
   what goes in it and how it looks. Or **join** a folder into a single Markdown file.
7. **Tune it** in Settings (lower left): theme, colors, typography and behavior.

---

## Keyboard shortcuts

| Action | macOS | Windows/Linux |
|--------|-------|---------------|
| Quick open a note | `⌘O` | `Ctrl+O` |
| New note | `⌘N` | `Ctrl+N` |
| Write / read | `⌘E` | `Ctrl+E` |
| Print the note | `⌘P` | — |
| Search in all notes | `⇧⌘F` | `Ctrl+Shift+F` |
| Back / forward | `⌥⌘←` / `⌥⌘→` | `Ctrl+Alt+←` / `Ctrl+Alt+→` |
| Next / previous note in the list | `↓` / `↑` | `↓` / `↑` |
| Hide or show folders and notes | `⌥⌘S` | `Ctrl+Alt+S` |
| Settings | `⌘,` | `Ctrl+,` |
| Save now | `⌘S` | `Ctrl+S` |
| Bold | `⌘B` | `Ctrl+B` |
| Italic | `⌘I` | `Ctrl+I` |
| Link | `⌘K` | `Ctrl+K` |
| Insert a block | `/` on an empty line | `/` on an empty line |
| Next / previous cell of a table | `Tab` / `Shift+Tab` | `Tab` / `Shift+Tab` |
| Cell below, or a new row | `Enter` | `Enter` |
| New line in a cell | `Shift+Enter` | `Shift+Enter` |
| Find / replace | `⌘F` | `Ctrl+F` |
| Indent / outdent | `Tab` / `Shift+Tab` | `Tab` / `Shift+Tab` |
| Accept autocomplete | `Enter` / `Tab` | `Enter` / `Tab` |
| Open first search result | `Enter` (in search box) | `Enter` (in search box) |
| Clear search | `Esc` (in search box) | `Esc` (in search box) |
| Close a dialog / settings | `Esc` | `Esc` |
| Commit inline rename | `Enter` | `Enter` |
| Cancel inline rename | `Esc` | `Esc` |

---

## Where your data lives

- **Your notes** are plain `.md` files inside the vault folder you chose. That's the
  whole database — back it up, sync it, or version-control it like any other folder.
- **App settings & recent vaults** live in a small `config.json` in the OS app-config
  directory:
  - **macOS:** `~/Library/Application Support/com.crewrite.app/config.json`
  - **Linux:** `~/.config/com.crewrite.app/config.json`
  - **Windows:** `%APPDATA%\com.crewrite.app\config.json`

  (The exact path is shown in **Settings → About**.)

---

## Settings reference

| Page | Setting | Description |
|------|---------|-------------|
| Appearance | Theme | One of 14. Dark at first. |
| Appearance | Colors | Background, folders and notes, text, headings, accent, links and tags, highlighted text, code. Kept for each theme. |
| Text | Font / Font of headings / Font of code | How notes look, while writing and reading. One of the app's fonts or of the computer's. |
| Text | Size / Line spacing | Of the text. Headings and code go with it. |
| Text | Keep lines short / Column width | Keeps the text in a column in the middle of a wide window. |
| Writing | Always show Markdown symbols | Everywhere, not only where the cursor is. |
| Writing | Close brackets and quotes | Type one, and the other is added. |
| Writing | Check spelling | Underlines words that the system's dictionary doesn't know. |
| Writing | Wrap long lines | Otherwise a long paragraph goes on past the edge. |
| Writing | Shade the line with the cursor / Line numbers | Off at first. |
| Writing | Insert a real tab / Width of a tab | Tabs or spaces, and how wide. |
| Notes | Start with the last vault | Otherwise CreWrite asks which one to open. |
| Notes | Start in | Writing or reading. |
| Notes | New notes go to | The shown folder, or the vault itself. |
| Notes | Show .md after names | In the list of notes. |
| Notes | Ask before deleting | Deleted notes go to the Trash either way. |
| Notes | Save after a pause of | How long after the last key press a note is saved. |
| Git | Use Git | Shows Git below the folders. |
| Git | Commit by itself | Every 5 minutes to every 4 hours, or never. |
| Git | Ask for a description | Otherwise only for a title; a description can still be added. |
| Git | Ask before discarding changes | Discarded edits can't be brought back. |
| Git | GitHub | Where the vault is on GitHub, and who is signed in. |
| Export | File type | PDF, Word or a web page. |
| Export | Several notes in one file | Otherwise a folder or a vault gives one file for each note. |
| Export | Paper / Landscape / Margins | A4, A5 or Letter, with narrow, normal or wide margins. |
| Export | Size of text / Page numbers | In points. The numbers are below the text. |
| Export | Colors | White paper, or as in the app. |
| Export | Name of the note above it / Start with a list of headings | In a PDF the list has the numbers of the pages. |
| Export | Start each note on a new page | When there are several in a file. |
| Export | Leave out properties | The part between the `---` lines at the top of a note. |
| Export | Open it when it is done | With the program that the computer has for it. |
| About | — | Version, open vault, and where the settings are kept. |

---

## Contributing

Contributions are welcome! A good workflow:

1. Fork the repo and create a feature branch.
2. Make your change. Keep the typed `api.ts` ↔ thin-`commands.rs` split, and keep the
   TS types in `src/types.ts` in sync with the Rust types.
3. Run the checks before opening a PR:
   ```bash
   npx tsc --noEmit
   npm test
   npm run build
   (cd src-tauri && cargo test --lib && cargo check)
   ```
4. Open a pull request describing the change.

> Note on dependencies: avoid `cargo generate-lockfile` to add a Rust crate (it can
> re-resolve the whole graph). Add the dependency to `Cargo.toml` and run `cargo build`
> for a minimal lockfile update.

---

## License

CreWrite is released under the **CreWrite Source-Available License** — the full text
is in [`LICENSE`](LICENSE). Copyright © 2026 Edic189 / Luka Prlić. All rights reserved.

In short: the source is public so you can **view, study, clone, build, and test it for
personal, non-commercial use**, and you're welcome to open issues or pull requests.
You may **not** sell it, repackage/rebrand and redistribute it, or host it as a
commercial service. See the [`LICENSE`](LICENSE) for the binding terms.

---

## Acknowledgements

Built on the shoulders of excellent open-source projects: [Tauri](https://tauri.app),
[CodeMirror](https://codemirror.net), [pulldown-cmark][`pulldown-cmark`],
[ammonia][`ammonia`], [Mermaid](https://mermaid.js.org), [Visimer](https://github.com/inkeep/visimer),
[KaTeX](https://katex.org), the fonts from [Fontsource](https://fontsource.org) (SIL Open Font
License, with their authors in *Settings → About*), [docx-rs][`docx-rs`], [genpdf][`genpdf`], and the broader Rust and TypeScript communities.

---

## A note from the author

I hope someone benefits from this project. It was partly *vibe-coded*, and I learned a
lot building it. I won't hide that AI was used — even though I'm not really a fan of
generative AI, these days you can't fully escape it. All in all, I hope you enjoy this
program at least half as much as I enjoyed building it.
