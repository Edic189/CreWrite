//! Formulas: `$a^2$` within text, and `$$…$$` on its own.
//!
//! The Markdown parser knows them, but two things need help. It takes money ("5$, 10$")
//! and parts of `[[links]]` for formulas, and it reads the lines of a longer formula as
//! Markdown first, so one that starts with "+ b" would end the formula with a list. So it
//! is given a text of the same length in which neither can happen ([`Source::text`]), and
//! what it then finds is put back as it was written ([`Source::restore`]).
//!
//! The same rules are in the frontend (`formulaSyntax.ts`).

use std::borrow::Cow;
use std::ops::Range;

use pulldown_cmark::{CowStr, Event, Options, Parser, Tag, TagEnd};

/// In place of a `$` that is only that. One byte, and nothing in Markdown.
const DOLLAR: &str = "\u{1a}";
/// After this many rounds, all doubtful signs are taken for money at once.
const MAX_ROUNDS: usize = 40;

/// A note's text, ready for the parser.
pub struct Source<'a> {
    original: &'a str,
    masked: Cow<'a, str>,
    /// Formulas over several lines, with their `$$`.
    blocks: Vec<Range<usize>>,
}

impl<'a> Source<'a> {
    pub fn new(original: &'a str) -> Self {
        let mut source = Self { original, masked: Cow::Borrowed(original), blocks: Vec::new() };
        if original.contains('$') {
            source.hide_blocks();
            source.hide_others();
        }
        source
    }

    /// What to parse. Everything in it is where it is in the original.
    pub fn text(&self) -> &str {
        &self.masked
    }

    fn events(&self) -> impl Iterator<Item = (Event<'_>, Range<usize>)> {
        let options = Options::ENABLE_MATH | Options::ENABLE_TABLES | Options::ENABLE_FOOTNOTES;
        Parser::new_ext(&self.masked, options).into_offset_iter()
    }

    /// Hide what is in formulas over several lines.
    fn hide_blocks(&mut self) {
        let starts = |line: &str| line.trim_start_matches([' ', '\t', '>']).starts_with("$$");
        if !self.original.lines().any(starts) {
            return;
        }
        let is_code = |event: &Event| {
            matches!(event, Event::Start(Tag::CodeBlock(_) | Tag::HtmlBlock) | Event::Code(_))
        };
        let code: Vec<Range<usize>> =
            self.events().filter(|(event, _)| is_code(event)).map(|(_, range)| range).collect();
        let is_code = |at: usize| code.iter().any(|range| range.contains(&at));

        let mut lines = Vec::new();
        let mut at = 0;
        for line in self.original.split_inclusive('\n') {
            lines.push((at, line));
            at += line.len();
        }
        let mut lines = lines.into_iter().peekable();
        while let Some((at, line)) = lines.next() {
            let signs = signs_in(line).filter(|sign| !is_code(at + sign)).count();
            if signs % 2 == 0 {
                continue;
            }
            // One that starts within the text is for the parser, but its end isn't the
            // start of another.
            let open = at + (line.len() - line.trim_start_matches([' ', '\t', '>']).len());
            let is_block = signs == 1 && starts(line) && !is_code(open);
            // Up to the next `$$`, but a formula has no empty lines in it.
            while let Some(&(at, line)) = lines.peek() {
                if line.trim_matches([' ', '\t', '>', '\r', '\n']).is_empty() {
                    break;
                }
                lines.next();
                if let Some(sign) = signs_in(line).next() {
                    if is_block {
                        self.blocks.push(open..at + sign + 2);
                    }
                    break;
                }
            }
        }
        for block in &self.blocks {
            let inner = block.start + 2..block.end - 2;
            let hidden = "x".repeat(inner.len());
            self.masked.to_mut().replace_range(inner, &hidden);
        }
    }

    /// Hide the signs that would start a formula, but are money or a part of a `[[link]]`.
    fn hide_others(&mut self) {
        for round in 0.. {
            let mut found = Vec::new();
            // One of them can change what comes after it in the same block.
            let mut is_first = true;
            // Where the last formula ends: what starts in it isn't a link.
            let mut end = 0;
            for (event, range) in self.events() {
                match event {
                    Event::Start(tag) if is_block(&tag.to_end()) => is_first = true,
                    Event::End(tag) if is_block(&tag) => is_first = true,
                    Event::InlineMath(_) | Event::DisplayMath(_) if is_first || round > MAX_ROUNDS => {
                        let is_money = matches!(event, Event::InlineMath(_)) && self.is_money(&range);
                        if is_money || self.link_around(range.start).is_some_and(|link| link >= end) {
                            is_first = false;
                            found.push(range.start);
                        } else {
                            end = range.end;
                        }
                    }
                    _ => {}
                }
            }
            if found.is_empty() {
                return;
            }
            for at in found {
                self.masked.to_mut().replace_range(at..at + 1, DOLLAR);
            }
        }
    }

    /// "5$, 10$" and "$5-$10": a formula doesn't start right after a letter or a digit, or
    /// end right before a digit.
    fn is_money(&self, formula: &Range<usize>) -> bool {
        let before = self.original[..formula.start].chars().next_back();
        let after = self.original[formula.end..].chars().next();
        before.is_some_and(char::is_alphanumeric) || after.is_some_and(|c| c.is_ascii_digit())
    }

    /// Where the `[[link]]` that `at` is in starts.
    fn link_around(&self, at: usize) -> Option<usize> {
        const ENDS: [char; 3] = ['[', ']', '\n'];
        let start = self.original[..at].rfind(ENDS)?;
        let end = at + self.original[at..].find(ENDS)?;
        let is_link = self.original[..=start].ends_with("[[") && self.original[end..].starts_with("]]");
        is_link.then(|| start - 1)
    }

    /// `event`, which the parser found at `range`, as it is written in the original.
    pub fn restore<'e>(&self, event: Event<'e>, range: &Range<usize>) -> Event<'e> {
        if matches!(self.masked, Cow::Borrowed(_)) && !matches!(event, Event::DisplayMath(_)) {
            return event;
        }
        let dollars = |text: CowStr<'e>| {
            if text.contains(DOLLAR) { text.replace(DOLLAR, "$").into() } else { text }
        };
        match event {
            Event::DisplayMath(_) if self.blocks.contains(range) => {
                Event::DisplayMath(self.block_text(range).trim().to_string().into())
            }
            Event::DisplayMath(formula) if formula.trim().is_empty() => {
                Event::Text(self.original[range.clone()].to_string().into())
            }
            Event::DisplayMath(formula) => Event::DisplayMath(formula.trim().to_string().into()),
            Event::Text(text) => Event::Text(dollars(text)),
            Event::Code(text) => Event::Code(dollars(text)),
            Event::Html(html) => Event::Html(dollars(html)),
            Event::InlineHtml(html) => Event::InlineHtml(dollars(html)),
            Event::Start(Tag::Link { link_type, dest_url, title, id }) => {
                let (dest_url, title) = (dollars(dest_url), dollars(title));
                Event::Start(Tag::Link { link_type, dest_url, title, id })
            }
            Event::Start(Tag::Image { link_type, dest_url, title, id }) => {
                let (dest_url, title) = (dollars(dest_url), dollars(title));
                Event::Start(Tag::Image { link_type, dest_url, title, id })
            }
            event => event,
        }
    }

    /// A formula over several lines, without the marks of the quotes that it is in.
    fn block_text(&self, block: &Range<usize>) -> String {
        let line_start = self.original[..block.start].rfind('\n').map_or(0, |at| at + 1);
        let quotes = self.original[line_start..block.start].matches('>').count();
        let lines = self.original[block.start + 2..block.end - 2].split('\n').enumerate();
        let lines = lines.map(|(i, line)| {
            (0..if i == 0 { 0 } else { quotes })
                .fold(line, |line, _| line.trim_start().strip_prefix('>').unwrap_or(line))
                .trim_end_matches('\r')
        });
        lines.collect::<Vec<_>>().join("\n")
    }
}

/// Where in `text` each `$$` is.
fn signs_in(text: &str) -> impl Iterator<Item = usize> + '_ {
    let bytes = text.as_bytes();
    let mut at = 0;
    std::iter::from_fn(move || {
        while at + 1 < bytes.len() {
            at += match (bytes[at], bytes[at + 1]) {
                (b'\\', _) => 2,
                (b'$', b'$') => {
                    at += 2;
                    return Some(at - 2);
                }
                _ => 1,
            };
        }
        None
    })
}

fn is_block(tag: &TagEnd) -> bool {
    use TagEnd::*;
    !matches!(tag, Emphasis | Strong | Strikethrough | Link | Image)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The formulas in `text`; those on their own have "= " in front.
    fn formulas(text: &str) -> Vec<String> {
        let source = Source::new(text);
        assert_eq!(source.text().len(), text.len());
        let options = Options::ENABLE_MATH | Options::ENABLE_TABLES;
        Parser::new_ext(source.text(), options)
            .into_offset_iter()
            .filter_map(|(event, range)| match source.restore(event, &range) {
                Event::InlineMath(formula) => Some(formula.to_string()),
                Event::DisplayMath(formula) => Some(format!("= {formula}")),
                _ => None,
            })
            .collect()
    }

    /// The same cases are in `tests/formulas.test.ts`.
    #[test]
    fn finds_formulas_but_not_money() {
        let cases = include_str!("../../tests/formulas.txt");
        for case in cases.split("\n---\n") {
            let (text, wanted) = case.split_once("\n=>").expect("a case has a result");
            let wanted: Vec<_> =
                wanted.split("\n=>").map(str::trim).filter(|line| !line.is_empty()).collect();
            let found: Vec<_> = formulas(text).iter().map(|formula| formula.replace('\n', "⏎")).collect();
            assert_eq!(found, wanted, "{text}");
        }
    }

    #[test]
    fn text_with_money_stays_as_it_was() {
        for text in ["5$, *10$* i `5$x$` i [a](b5$c$)", "A5$x$ <b title=\"5$x$\">", "$$ $$", "$$\n\n$$"] {
            let source = Source::new(text);
            let mut shown = String::new();
            let events = Parser::new_ext(source.text(), Options::ENABLE_MATH).into_offset_iter();
            pulldown_cmark::html::push_html(&mut shown, events.map(|(event, range)| source.restore(event, &range)));
            let mut plain = String::new();
            pulldown_cmark::html::push_html(&mut plain, Parser::new(text));
            assert_eq!(shown, plain, "{text}");
        }
    }

    #[test]
    fn many_prices_take_no_time() {
        let text = "od 5$, do 10$. ".repeat(3000);
        let start = std::time::Instant::now();
        assert_eq!(formulas(&text).len(), 0);
        assert!(start.elapsed().as_secs() < 5, "{:?}", start.elapsed());
    }
}
