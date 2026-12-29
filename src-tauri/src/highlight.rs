//! `==highlighted==` text, which the Markdown parser doesn't know.

use std::collections::BTreeMap;
use std::ops::Range;

use pulldown_cmark::{Event, Tag};

const MARK: &str = "==";
pub const START: &str = "<mark>";
pub const END: &str = "</mark>";

/// Put [`START`] and [`END`] around the text between each pair of `==`. `source` is what
/// `events` were read from.
pub fn mark_highlights<'a>(
    source: &str,
    events: impl Iterator<Item = (Event<'a>, Range<usize>)>,
) -> Vec<(Event<'a>, Range<usize>)> {
    let events: Vec<_> = events.collect();
    let tags = find_pairs(source, &events);
    if tags.is_empty() {
        return events;
    }

    let mut marked = Vec::with_capacity(events.len() + 2 * tags.len());
    for (index, (event, range)) in events.into_iter().enumerate() {
        let Event::Text(text) = &event else {
            marked.push((event, range));
            continue;
        };
        let part = |from: usize, to: usize| range.start + from..range.start + to;
        let mut from = 0;
        for (&(_, at), tag) in tags.range((index, 0)..(index + 1, 0)) {
            marked.push((Event::Text(text[from..at].to_string().into()), part(from, at)));
            from = at + MARK.len();
            marked.push((Event::InlineHtml((*tag).into()), part(at, from)));
        }
        if from == 0 {
            marked.push((event, range));
        } else {
            marked.push((Event::Text(text[from..].to_string().into()), part(from, text.len())));
        }
    }
    marked
}

/// Which tag goes in place of which `==`, by the event it is in and where in its text.
fn find_pairs(source: &str, events: &[(Event, Range<usize>)]) -> BTreeMap<(usize, usize), &'static str> {
    let mut tags = BTreeMap::new();
    // What may start a pair, for each element that the current text is in: a pair is
    // within one.
    let mut starts: Vec<Vec<(usize, usize)>> = vec![Vec::new()];
    let mut in_code = false;

    for (index, (event, range)) in events.iter().enumerate() {
        match event {
            Event::Start(tag) => {
                in_code = matches!(tag, Tag::CodeBlock(_));
                starts.push(Vec::new());
            }
            Event::End(_) => {
                in_code = false;
                starts.pop();
            }
            // Text that isn't as long as its source is written another way (`&amp;`).
            Event::Text(text) if !in_code && text.len() == range.len() => {
                let Some(starts) = starts.last_mut() else { continue };
                for (at, _) in text.match_indices(MARK) {
                    let before = source[..range.start + at].chars().next_back();
                    let after = source[range.start + at + MARK.len()..].chars().next();
                    if before == Some('=') || after == Some('=') {
                        continue;
                    }
                    let is_text = |char: Option<char>| char.is_some_and(|char| !char.is_whitespace());
                    if is_text(before) && !starts.is_empty() {
                        tags.extend(starts.pop().map(|start| (start, START)));
                        tags.insert((index, at), END);
                    } else if is_text(after) {
                        starts.push((index, at));
                    }
                }
            }
            _ => {}
        }
    }
    tags
}
