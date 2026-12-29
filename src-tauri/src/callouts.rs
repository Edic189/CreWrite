//! Callouts: a quote that starts with `[!note] Title` is a box with that title, as in
//! Obsidian. The Markdown parser only sees a quote.

use std::ops::Range;
use std::sync::LazyLock;

use pulldown_cmark::{Event, Tag, TagEnd};
use regex::Regex;

pub struct Callout {
    /// What is between `[!` and `]`, in small letters.
    pub kind: String,
    /// Whether it is open at first, if it can be folded (`[!note]-`, `[!note]+`).
    pub fold: Option<bool>,
}

/// What to draw of a callout in place of the quote.
pub enum Part {
    /// Its start and that of its title.
    Start,
    TitleEnd,
    End,
}

static HEAD_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\[!([\p{L}\p{N}_-]+)\]([+-]?)[ \t]*").expect("valid callout regex")
});

/// Replace the starts and ends of callouts in `events` with what `draw` gives for them.
/// `source` is what `events` were read from. One without a title gets its kind as that.
pub fn mark_callouts<'a>(
    source: &str,
    events: Vec<(Event<'a>, Range<usize>)>,
    draw: impl Fn(&Callout, Part, Range<usize>) -> Vec<Event<'a>>,
) -> Vec<(Event<'a>, Range<usize>)> {
    let mut out = Vec::with_capacity(events.len());
    let mut open: Vec<Option<Callout>> = Vec::new();
    let mut events = events.into_iter().peekable();
    while let Some((event, range)) = events.next() {
        let mut add = |events: Vec<Event<'a>>, range: &Range<usize>| {
            out.extend(events.into_iter().map(|event| (event, range.clone())));
        };
        match event {
            Event::Start(Tag::BlockQuote(_)) => {
                let text = match events.peek() {
                    Some((Event::Start(Tag::Paragraph), text)) => text.clone(),
                    _ => 0..0,
                };
                let Some(head) = HEAD_RE.captures(&source[text.clone()]) else {
                    open.push(None);
                    add(vec![event], &range);
                    continue;
                };
                let callout = Callout {
                    kind: head[1].to_lowercase(),
                    fold: (!head[2].is_empty()).then(|| &head[2] == "+"),
                };
                let head_end = text.start + head[0].len();
                events.next(); // the start of the paragraph

                // The rest of the first line is the title.
                let mut title = Vec::new();
                let mut depth = 0;
                let mut rest = None;
                for (event, range) in events.by_ref() {
                    match &event {
                        Event::Start(_) => depth += 1,
                        Event::End(TagEnd::Paragraph) if depth == 0 => break,
                        Event::End(_) => depth -= 1,
                        Event::SoftBreak | Event::HardBreak if depth == 0 => {
                            rest = Some(range.end..text.end);
                            break;
                        }
                        _ => {}
                    }
                    if range.start >= head_end {
                        title.push((event, range));
                    } else if range.end > head_end {
                        let part = head_end..range.end;
                        title.push((Event::Text(source[part.clone()].to_string().into()), part));
                    }
                }
                let line = text.start..title.last().map_or(head_end, |(_, range)| range.end);
                add(draw(&callout, Part::Start, line.clone()), &line);
                if title.is_empty() {
                    add(vec![Event::Text(name(&callout.kind).into())], &line);
                }
                out.extend(title);
                out.extend(draw(&callout, Part::TitleEnd, line.clone()).into_iter().map(|event| (event, line.clone())));
                if let Some(rest) = rest {
                    out.push((Event::Start(Tag::Paragraph), rest));
                }
                open.push(Some(callout));
            }
            Event::End(TagEnd::BlockQuote(_)) => match open.pop().flatten() {
                Some(callout) => add(draw(&callout, Part::End, range.clone()), &range),
                None => add(vec![event], &range),
            },
            event => add(vec![event], &range),
        }
    }
    out
}

/// "warning" as the title of a box: "Warning".
fn name(kind: &str) -> String {
    let mut chars = kind.chars();
    let first = chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default();
    first + &chars.as_str().replace(['-', '_'], " ")
}
