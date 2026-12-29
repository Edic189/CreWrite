//! Vault-wide link/tag index (Phase 3).
//!
//! Built by scanning every `.md` file once and extracting its links and tags
//! ([`crate::markdown::extract`]). From that we derive:
//!   - a **resolution map** (Obsidian-style: a target resolves by relative path
//!     or by basename; on basename collisions the shortest path wins),
//!   - **backlinks** (who links to a note),
//!   - **graph** data (nodes + de-duplicated edges),
//!   - a **tag** census.
//!
//! The index is cached in [`crate::state`] and rebuilt on vault open, on
//! structural changes, and on (debounced) edits. Tauri-free and unit-tested.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::Serialize;

use crate::error::AppResult;
use crate::markdown::{self, Extracted, ResolvedLink};
use crate::vault::{is_markdown, join, name_key, note_name, parent, strip_md_ext, tree};

/// One indexed note's extracted metadata.
#[derive(Debug, Clone)]
struct NoteEntry {
    /// Vault-relative, forward-slash path (e.g. "notes/Idea.md").
    path: String,
    /// Display title (frontmatter `title`, else basename without extension).
    title: String,
    /// Paths of the notes it links to, whichever way the links are written.
    links: BTreeSet<String>,
    /// Tags (without the leading `#`).
    tags: Vec<String>,
}

/// Cached, queryable vault index.
#[derive(Debug, Default)]
pub struct VaultIndex {
    notes: Vec<NoteEntry>,
    resolver: Resolver,
    images: Resolver,
}

/// Finds the note (or image) that a link leads to.
#[derive(Debug, Default)]
pub struct Resolver {
    /// Lookup key ([`name_key`]) → note path. Keys are both the full path-without-
    /// extension and the bare basename-without-extension.
    paths: HashMap<String, String>,
}

/// How [`Resolver::follow`] found a note, the more exact way first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Found {
    /// By its path from the folder of the note with the link.
    FromNote,
    /// By its path in the vault.
    InVault,
    /// By its name, wherever it is.
    ByName,
}

/// A node in the relationship graph.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub tags: Vec<String>,
    /// Number of connected edges (used to size nodes in the UI).
    pub degree: u32,
}

/// A directed edge (source links to target).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
}

/// The full graph payload for the frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphData {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

/// A note referenced by path + title (used for backlinks and tag results).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRef {
    pub path: String,
    pub title: String,
}

/// A tag with how many notes carry it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub tag: String,
    pub count: u32,
}

/// Build the index by scanning the vault at `root`.
pub fn build(root: &Path) -> AppResult<VaultIndex> {
    let files = tree::collect_readable_files(root)?;
    let mut notes = Vec::with_capacity(files.len());

    for path in files {
        let abs = root.join(&path);
        // An unreadable file shouldn't fail the whole index — treat as empty.
        let content = std::fs::read_to_string(&abs).unwrap_or_default();
        notes.push((path, markdown::extract(&content)));
    }

    let images = tree::collect_images(root)?;
    Ok(VaultIndex::new(notes, Resolver::new(images.iter().map(String::as_str))))
}

impl VaultIndex {
    fn new(notes: Vec<(String, Extracted)>, images: Resolver) -> Self {
        let resolver = Resolver::new(notes.iter().map(|(path, _)| path.as_str()));
        let notes = notes
            .into_iter()
            .map(|(path, found)| {
                let by_name = found.links.iter().filter_map(|target| resolver.resolve(target));
                let by_path = found
                    .file_links
                    .iter()
                    .filter_map(|target| resolver.follow(&path, target).map(|(note, _)| note));
                NoteEntry {
                    title: found.title.unwrap_or_else(|| note_name(&path).to_string()),
                    links: by_name.chain(by_path).map(str::to_string).collect(),
                    tags: found.tags,
                    path,
                }
            })
            .collect();
        Self { notes, resolver, images }
    }

    /// Where the images in the vault are.
    pub fn images(&self) -> &Resolver {
        &self.images
    }

    /// Resolve a raw wikilink target to a note path, if one exists.
    pub fn resolve(&self, target: &str) -> Option<String> {
        self.resolver.resolve(target).map(str::to_string)
    }

    /// Where a Markdown link in `note` leads: to a note, or to one that isn't there
    /// (yet). None if `target` isn't about a note at all.
    pub fn follow(&self, note: &str, target: &str) -> Option<ResolvedLink> {
        if let Some((path, _)) = self.resolver.follow(note, target) {
            return Some(ResolvedLink { target: target.to_string(), path: Some(path.to_string()) });
        }
        let folder = if target.starts_with('/') { "" } else { parent(note) };
        let missing = join(folder, target).filter(|path| is_markdown(Path::new(path)))?;
        Some(ResolvedLink { target: strip_md_ext(&missing).to_string(), path: None })
    }

    /// Build the relationship graph (nodes for every note, edges for resolved
    /// links). Edges are de-duplicated and self-links dropped.
    pub fn graph(&self) -> GraphData {
        let mut edge_set: BTreeSet<(String, String)> = BTreeSet::new();
        for note in &self.notes {
            for target in &note.links {
                if *target != note.path {
                    edge_set.insert((note.path.clone(), target.clone()));
                }
            }
        }

        let mut degree: HashMap<&str, u32> = HashMap::new();
        for (source, target) in &edge_set {
            *degree.entry(source.as_str()).or_insert(0) += 1;
            *degree.entry(target.as_str()).or_insert(0) += 1;
        }

        let nodes = self
            .notes
            .iter()
            .map(|n| GraphNode {
                id: n.path.clone(),
                label: n.title.clone(),
                tags: n.tags.clone(),
                degree: degree.get(n.path.as_str()).copied().unwrap_or(0),
            })
            .collect();

        let edges = edge_set
            .into_iter()
            .map(|(source, target)| GraphEdge { source, target })
            .collect();

        GraphData { nodes, edges }
    }

    /// Notes that link to `path`, sorted by title.
    pub fn backlinks(&self, path: &str) -> Vec<NoteRef> {
        let mut refs: Vec<NoteRef> = self
            .notes
            .iter()
            .filter(|n| n.path != path && n.links.contains(path))
            .map(|n| NoteRef {
                path: n.path.clone(),
                title: n.title.clone(),
            })
            .collect();
        refs.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
        refs
    }

    /// Tag census, sorted by descending count then tag name.
    pub fn tags(&self) -> Vec<TagCount> {
        let mut counts: BTreeMap<String, u32> = BTreeMap::new();
        for note in &self.notes {
            for tag in &note.tags {
                *counts.entry(tag.clone()).or_insert(0) += 1;
            }
        }
        let mut out: Vec<TagCount> = counts
            .into_iter()
            .map(|(tag, count)| TagCount { tag, count })
            .collect();
        out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.tag.cmp(&b.tag)));
        out
    }

    /// Notes carrying `tag` (case-insensitive), sorted by title.
    pub fn notes_with_tag(&self, tag: &str) -> Vec<NoteRef> {
        let needle = tag.trim_start_matches('#').to_lowercase();
        let mut refs: Vec<NoteRef> = self
            .notes
            .iter()
            .filter(|n| n.tags.iter().any(|t| t.to_lowercase() == needle))
            .map(|n| NoteRef {
                path: n.path.clone(),
                title: n.title.clone(),
            })
            .collect();
        refs.sort_by(|a, b| a.title.to_lowercase().cmp(&b.title.to_lowercase()));
        refs
    }
}

impl Resolver {
    /// `paths`: every note in the vault, sorted (it matters where notes in equally
    /// deep folders share a name: the first one wins).
    pub fn new<'a>(paths: impl IntoIterator<Item = &'a str>) -> Self {
        let mut map: HashMap<String, String> = HashMap::new();
        for path in paths {
            // Full relative path without extension (most specific).
            consider(&mut map, strip_md_ext(path), path);
            // Bare basename without extension (Obsidian's default link form).
            consider(&mut map, note_name(path), path);
        }
        Self { paths: map }
    }

    /// The path of the note that a wikilink's `target` (alias/heading stripped)
    /// leads to.
    pub fn resolve(&self, target: &str) -> Option<&str> {
        let key = name_key(strip_md_ext(&target.replace('\\', "/")));
        self.paths.get(&key).map(String::as_str)
    }

    /// The path of the note that a Markdown link in `note` leads to, and how it was
    /// found. Only a name on its own is looked for everywhere, as Obsidian does.
    pub fn follow(&self, note: &str, target: &str) -> Option<(&str, Found)> {
        let target = target.replace('\\', "/");
        if target.ends_with('/') {
            return None; // a folder
        }
        // The map has names too, and "a/b" is only ever a path.
        let at = |folder: &str| {
            let path = join(folder, &target)?;
            let found = self.resolve(&path)?;
            (name_key(strip_md_ext(found)) == name_key(strip_md_ext(&path))).then_some(found)
        };
        let from_note = if target.starts_with('/') { None } else { at(parent(note)) };
        from_note
            .map(|path| (path, Found::FromNote))
            .or_else(|| Some((at("")?, Found::InVault)))
            .or_else(|| {
                let by_name = if target.contains('/') { None } else { self.resolve(&target) };
                Some((by_name?, Found::ByName))
            })
    }
}

/// Insert `key → path`, preferring the shorter (fewer-segment) path on conflict.
fn consider(map: &mut HashMap<String, String>, key: &str, path: &str) {
    let key = name_key(key);
    match map.get(&key) {
        Some(existing) if segment_count(existing) <= segment_count(path) => {}
        _ => {
            map.insert(key, path.to_string());
        }
    }
}

fn segment_count(path: &str) -> usize {
    path.matches('/').count()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(path: &str, links: &[&str], tags: &[&str]) -> (String, Extracted) {
        let found = Extracted {
            links: links.iter().map(|s| s.to_string()).collect(),
            tags: tags.iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        };
        (path.to_string(), found)
    }

    fn index(notes: Vec<(String, Extracted)>) -> VaultIndex {
        VaultIndex::new(notes, Resolver::default())
    }

    #[test]
    fn follows_markdown_links() {
        let paths = ["Plan.md", "x/Plan.md", "x/y/Čaj i kava.md", "z/Samo ovdje.md", "z/v1.2.md"];
        let resolver = Resolver::new(paths);
        for (note, target, want) in [
            ("a.md", "Plan.md", Some(("Plan.md", Found::FromNote))),
            ("x/a.md", "Plan.md", Some(("x/Plan.md", Found::FromNote))),
            ("x/a.md", "./plan", Some(("x/Plan.md", Found::FromNote))),
            ("x/a.md", "../Plan.md", Some(("Plan.md", Found::FromNote))),
            ("x/a.md", "/Plan.md", Some(("Plan.md", Found::InVault))),
            ("z/a.md", "x/Plan.md", Some(("x/Plan.md", Found::InVault))),
            ("z/a.md", "../x/y/C\u{30c}aj i kava.md", Some(("x/y/Čaj i kava.md", Found::FromNote))),
            ("x/a.md", "Samo ovdje.md", Some(("z/Samo ovdje.md", Found::ByName))),
            ("x/a.md", "v1.2", Some(("z/v1.2.md", Found::ByName))),
            ("x/a.md", "q/Samo ovdje.md", None), // a path that isn't there
            ("x/a.md", "../../Plan.md", None),   // out of the vault
            ("x/a.md", "Plan/", None),
            ("x/a.md", "", None),
        ] {
            assert_eq!(resolver.follow(note, target), want, "{target} in {note}");
        }

        let mut with_links = note("x/a.md", &["Plan"], &[]);
        with_links.1.file_links = vec!["Plan.md".into(), "nema.md".into(), "y/Čaj i kava.md".into()];
        let idx = index(paths.iter().map(|path| note(path, &[], &[])).chain([with_links]).collect());
        for path in ["Plan.md", "x/Plan.md", "x/y/Čaj i kava.md"] {
            assert_eq!(idx.backlinks(path).len(), 1, "{path}");
        }
        assert_eq!(idx.graph().edges.len(), 3);
        // A note that could be made, and things that aren't notes.
        let missing = idx.follow("x/a.md", "../q/Nova.md").unwrap();
        assert_eq!((missing.target.as_str(), missing.path), ("q/Nova", None));
        assert_eq!(idx.follow("x/a.md", "/Nova.md").unwrap().target, "Nova");
        assert!(idx.follow("x/a.md", "prilog.pdf").is_none());
        assert!(idx.follow("x/a.md", "../../Nova.md").is_none());
    }

    #[test]
    fn resolves_by_basename_and_path() {
        let idx = index(vec![note("notes/Alpha.md", &[], &[]), note("Beta.md", &[], &[])]);
        assert_eq!(idx.resolve("Alpha").as_deref(), Some("notes/Alpha.md"));
        assert_eq!(idx.resolve("notes/Alpha").as_deref(), Some("notes/Alpha.md"));
        assert_eq!(idx.resolve("alpha").as_deref(), Some("notes/Alpha.md")); // case-insensitive
        assert_eq!(idx.resolve("Missing"), None);
    }

    #[test]
    fn links_with_non_ascii_names_resolve() {
        let idx = index(vec![
            note("Bilješke.md", &[], &[]),
            note("B.md", &["Bilješke", "Vježba", "Čaj", "Plan 🎉"], &[]),
        ]);
        assert_eq!(idx.resolve("bilješke").as_deref(), Some("Bilješke.md"));
        assert_eq!(idx.resolve("Vježba"), None);
        assert_eq!(idx.backlinks("Bilješke.md").len(), 1);
        assert_eq!(idx.graph().edges.len(), 1);
    }

    #[test]
    fn names_stored_with_separate_accents_resolve() {
        let decomposed = "Biljes\u{30c}ke/C\u{30c}aj.md";
        let idx = index(vec![note(decomposed, &[], &[]), note("B.md", &["Čaj"], &[])]);
        assert_eq!(idx.resolve("čaj").as_deref(), Some(decomposed));
        assert_eq!(idx.resolve("Bilješke/Čaj").as_deref(), Some(decomposed));
        assert_eq!(idx.resolve("Caj"), None);
        assert_eq!(idx.backlinks(decomposed).len(), 1);
    }

    #[test]
    fn basename_collision_prefers_shorter_path() {
        let idx = index(vec![
            note("deep/folder/Note.md", &[], &[]),
            note("Note.md", &[], &[]),
        ]);
        assert_eq!(idx.resolve("Note").as_deref(), Some("Note.md"));
    }

    #[test]
    fn backlinks_and_graph() {
        let idx = index(vec![
            note("A.md", &["B"], &[]),
            note("B.md", &["A", "B"], &[]), // self-link should be dropped
            note("C.md", &["B"], &[]),
        ]);

        let back_b = idx.backlinks("B.md");
        let names: Vec<&str> = back_b.iter().map(|r| r.path.as_str()).collect();
        assert!(names.contains(&"A.md") && names.contains(&"C.md"));
        assert_eq!(back_b.len(), 2);

        let graph = idx.graph();
        assert_eq!(graph.nodes.len(), 3);
        // A->B, C->B (B->B dropped, B->A counts).
        assert!(graph.edges.iter().any(|e| e.source == "A.md" && e.target == "B.md"));
        assert!(!graph.edges.iter().any(|e| e.source == "B.md" && e.target == "B.md"));
    }

    #[test]
    fn tag_census_and_lookup() {
        let idx = index(vec![
            note("A.md", &[], &["x", "y"]),
            note("B.md", &[], &["x"]),
        ]);
        let tags = idx.tags();
        assert_eq!(tags[0].tag, "x"); // highest count first
        assert_eq!(tags[0].count, 2);
        let with_x = idx.notes_with_tag("x");
        assert_eq!(with_x.len(), 2);
        assert_eq!(idx.notes_with_tag("#X").len(), 2); // hash + case tolerant
    }
}
