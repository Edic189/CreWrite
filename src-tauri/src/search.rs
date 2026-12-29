//! Search in the text of all notes.
//!
//! A note matches when each word of the query is somewhere in its text or name.
//! Case doesn't matter, nor how accents are stored ([`name_key`]). Files are read
//! each time: that is quick enough, and always up to date.

use std::path::Path;

use serde::Serialize;
use unicode_segmentation::UnicodeSegmentation;

use crate::error::AppResult;
use crate::vault::{name_key, note_name, tree};

/// Longest text shown before and after the match, in characters.
const CONTEXT_BEFORE: usize = 30;
const CONTEXT_AFTER: usize = 90;

/// A note, with a place in its text: the best match, or a link to another note.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextHit {
    pub path: String,
    /// The line of the match, in three parts and shortened.
    pub before: String,
    pub matched: String,
    pub after: String,
    /// Where the match is in the note, the way the editor counts: UTF-16 units,
    /// with one for each line break.
    pub from: usize,
    pub to: usize,
}

/// Search the vault. The best `limit` notes come first: those with the query as it
/// is written, then those with the most matches.
pub fn search(root: &Path, query: &str, limit: usize) -> AppResult<Vec<TextHit>> {
    let Some(query) = Query::new(query) else {
        return Ok(Vec::new());
    };
    let paths = tree::collect_readable_files(root)?;

    // Reading and comparing is all the work there is, and notes don't depend on
    // each other.
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let mut hits: Vec<(bool, usize, TextHit)> = std::thread::scope(|scope| {
        let workers: Vec<_> = paths
            .chunks(paths.len().div_ceil(threads).max(1))
            .map(|paths| {
                let query = &query;
                scope.spawn(move || {
                    let search_in = |path: &String| {
                        let content = std::fs::read_to_string(root.join(path)).ok()?;
                        query.find_in(path, &content)
                    };
                    paths.iter().filter_map(search_in).collect::<Vec<_>>()
                })
            })
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap_or_default()).collect()
    });

    hits.sort_by(|(a_whole, a_count, a), (b_whole, b_count, b)| {
        (b_whole, b_count).cmp(&(a_whole, a_count)).then_with(|| a.path.cmp(&b.path))
    });
    Ok(hits.into_iter().take(limit).map(|(_, _, hit)| hit).collect())
}

struct Query {
    /// The query as it is written, and its words.
    whole: String,
    words: Vec<String>,
}

impl Query {
    fn new(query: &str) -> Option<Self> {
        let whole = name_key(query.trim());
        let words: Vec<String> = whole.split_whitespace().map(str::to_string).collect();
        (!words.is_empty()).then_some(Self { whole, words })
    }

    /// Whether the note has the query as written, how many matches, and the best.
    fn find_in(&self, path: &str, content: &str) -> Option<(bool, usize, TextHit)> {
        // The editor counts this invisible mark at the start of some files too.
        let (mark, content) = match content.strip_prefix('\u{feff}') {
            Some(rest) => (1, rest),
            None => (0, content),
        };
        let text = name_key(content);
        let count = |term: &str| text.matches(term).count();
        let name = name_key(note_name(path));
        if !self.words.iter().all(|word| text.contains(word.as_str()) || name.contains(word.as_str())) {
            return None;
        }

        // A line with the query as written, or else with one of its words.
        let in_a_line = |term: &str| content.lines().any(|line| name_key(line).contains(term));
        let whole = text.contains(&self.whole) && in_a_line(&self.whole);
        let term = if whole { &self.whole } else { self.words.iter().find(|word| in_a_line(word))? };
        let matches = if whole { count(term) } else { self.words.iter().map(|word| count(word)).sum() };

        let mut line_start = mark;
        for line in content.lines() {
            if let Some((start, end)) = find_in_line(line, term) {
                let units = |text: &str| text.encode_utf16().count();
                let from = line_start + units(&line[..start]);
                let hit = TextHit {
                    path: path.to_string(),
                    before: shorten_start(line[..start].trim_start(), CONTEXT_BEFORE),
                    matched: line[start..end].to_string(),
                    after: shorten_end(line[end..].trim_end(), CONTEXT_AFTER),
                    from,
                    to: from + units(&line[start..end]),
                };
                return Some((whole, matches, hit));
            }
            line_start += line.encode_utf16().count() + 1;
        }
        None
    }
}

/// Where `term` (folded by [`name_key`]) is in `line`, in bytes. Whole characters:
/// folding can change how many bytes one takes.
fn find_in_line(line: &str, term: &str) -> Option<(usize, usize)> {
    if !name_key(line).contains(term) {
        return None;
    }
    let mut folded = String::with_capacity(line.len());
    let mut ends = Vec::new(); // of each character: in `folded`, and in `line`
    for (start, grapheme) in line.grapheme_indices(true) {
        folded.push_str(&name_key(grapheme));
        ends.push((folded.len(), start + grapheme.len()));
    }
    let start = folded.find(term)?;
    let end = start + term.len();
    let first = ends.partition_point(|(folded_end, _)| *folded_end <= start);
    let last = ends.partition_point(|(folded_end, _)| *folded_end < end);
    let line_start = if first == 0 { 0 } else { ends[first - 1].1 };
    Some((line_start, ends.get(last)?.1))
}

/// The last `length` characters of `text`.
pub fn shorten_start(text: &str, length: usize) -> String {
    let graphemes: Vec<&str> = text.graphemes(true).collect();
    if graphemes.len() <= length {
        return text.to_string();
    }
    format!("…{}", graphemes[graphemes.len() - length..].concat())
}

/// The first `length` characters of `text`.
pub fn shorten_end(text: &str, length: usize) -> String {
    match text.grapheme_indices(true).nth(length) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn find(query: &str, path: &str, content: &str) -> Option<TextHit> {
        Query::new(query)?.find_in(path, content).map(|(_, _, hit)| hit)
    }

    /// The hit as "before[matched]after", checked against its position.
    fn shown(query: &str, content: &str) -> Option<String> {
        let hit = find(query, "Note.md", content)?;
        let text = content.replace("\r\n", "\n");
        let units: Vec<u16> = text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[hit.from..hit.to]).unwrap(), hit.matched);
        Some(format!("{}[{}]{}", hit.before, hit.matched, hit.after))
    }

    #[test]
    fn finds_text_and_its_place() {
        assert_eq!(shown("svijet", "# Bok\n\n  Dobar dan, SVIJETE!").unwrap(), "Dobar dan, [SVIJET]E!");
        assert_eq!(shown("b", "🎉🎉 čž\r\n\r\na b").unwrap(), "a [b]");
        assert_eq!(shown("bok", "\u{feff}Bok").unwrap(), "[Bok]");
        assert_eq!(shown("nema", "ovdje"), None);
        assert_eq!(shown("  ", "ovdje"), None);
    }

    #[test]
    fn accents_match_however_they_are_stored() {
        assert_eq!(shown("čaj", "zeleni C\u{30c}aj!").unwrap(), "zeleni [C\u{30c}aj]!");
        assert_eq!(shown("c\u{30c}aj", "Čaj").unwrap(), "[Čaj]");
        // A letter that gets longer or shorter in lower case.
        assert_eq!(shown("x", "İİİ x ẞ").unwrap(), "İİİ [x] ẞ");
        assert_eq!(shown("caj", "čaj"), None);
    }

    #[test]
    fn every_word_has_to_be_there() {
        let text = "Miroslav Krleža\n\nGospoda Glembajevi, Krleža Glembajevi";
        assert_eq!(shown("krleža glembajevi", text).unwrap(), "Gospoda Glembajevi, [Krleža Glembajevi]");
        assert_eq!(shown("glembajevi miroslav", text).unwrap(), "Gospoda [Glembajevi], Krleža Glembajevi");
        assert_eq!(shown("krleža marulić", text), None);
        // The name counts, but there has to be something to show from the text.
        assert!(find("note gospoda", "Note.md", text).is_some());
        assert!(find("note", "Note.md", text).is_none());
        // Across a line break it isn't one phrase.
        assert_eq!(shown("a b", "a\nb").unwrap(), "[a]");
    }

    #[test]
    fn long_lines_are_shortened_around_the_match() {
        let line = format!("{}Ovdje{}", "č".repeat(500), "ž".repeat(500));
        let hit = find("ovdje", "Note.md", &line).unwrap();
        assert_eq!(hit.before, format!("…{}", "č".repeat(30)));
        assert_eq!(hit.after, format!("{}…", "ž".repeat(90)));
        assert_eq!(hit.from, 500);
    }

    #[test]
    fn best_notes_come_first() {
        let root = std::env::temp_dir().join(format!("crewrite-search-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("x")).unwrap();
        for (path, text) in [
            ("a.md", "čaj zeleni"),
            ("b.md", "zeleni čaj"),
            ("x/c.md", "zeleni čaj, zeleni čaj"),
            ("d.md", "kava"),
        ] {
            std::fs::write(root.join(path), text).unwrap();
        }
        std::fs::write(root.join("binary.md"), [0xff, 0xfe, 0x00]).unwrap();
        let paths = |query: &str, limit| -> Vec<String> {
            search(&root, query, limit).unwrap().into_iter().map(|hit| hit.path).collect()
        };
        assert_eq!(paths("Zeleni čaj", 10), ["x/c.md", "b.md", "a.md"]);
        assert_eq!(paths("Zeleni čaj", 1), ["x/c.md"]);
        assert!(paths("", 10).is_empty() && paths("mate", 10).is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
