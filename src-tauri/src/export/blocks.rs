//! Markdown → a small tree of blocks that both exporters draw from.

use std::sync::LazyLock;

use pulldown_cmark::{CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};
use regex::Regex;

use crate::markdown;

/// Quotes and lists nested deeper than this keep their text but add no level.
const MAX_DEPTH: usize = 24;

/// A run of text in one style. `\n` in it is a line break.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Span {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub code: bool,
    pub strike: bool,
    /// Address of the web/mail link this text belongs to.
    pub link: Option<String>,
}

impl Span {
    fn same_style(&self, other: &Span) -> bool {
        (self.bold, self.italic, self.code, self.strike, &self.link)
            == (other.bold, other.italic, other.code, other.strike, &other.link)
    }
}

/// A table cell holds inline spans; a row is a list of cells.
pub type Cell = Vec<Span>;
pub type Row = Vec<Cell>;

#[derive(Debug, PartialEq)]
pub struct Item {
    /// Checkbox state, for a task.
    pub task: Option<bool>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, PartialEq)]
pub enum Block {
    Heading(u8, Vec<Span>),
    Para(Vec<Span>),
    /// `start` is the first number of an ordered list.
    List { start: Option<u64>, items: Vec<Item> },
    Quote(Vec<Block>),
    Code { text: String, mermaid: bool },
    Rule,
    Table { header: Row, rows: Vec<Row> },
}

/// A container that is still open while parsing, with what it holds so far.
struct Open {
    kind: Kind,
    blocks: Vec<Block>,
}

enum Kind {
    Quote,
    List { start: Option<u64>, items: Vec<Item> },
    Item { task: Option<bool> },
    Footnote(String),
    /// Nested too deep: its blocks go to the container around it.
    Flat,
}

#[derive(Default)]
struct Builder {
    open: Vec<Open>,
    done: Vec<Block>,
    /// Inline text not yet part of a block.
    cur: Vec<Span>,
    /// Style of the text being read.
    bold: u32,
    italic: u32,
    strike: u32,
    link: Option<String>,
}

impl Builder {
    fn add(&mut self, block: Block) {
        match self.open.last_mut() {
            Some(open) => open.blocks.push(block),
            None => self.done.push(block),
        }
    }

    /// End a paragraph that has no end event of its own: in a list without blank
    /// lines, an item's text just stops where the next block starts.
    fn flush(&mut self) {
        if !self.cur.is_empty() {
            let spans = std::mem::take(&mut self.cur);
            self.add(Block::Para(spans));
        }
    }

    fn text(&mut self, text: &str, code: bool) {
        let text = printable(text);
        if text.is_empty() {
            return;
        }
        let span = Span {
            text,
            bold: self.bold > 0,
            italic: self.italic > 0,
            strike: self.strike > 0,
            code,
            link: self.link.clone(),
        };
        match self.cur.last_mut() {
            Some(last) if last.same_style(&span) => last.text.push_str(&span.text),
            _ => self.cur.push(span),
        }
    }

    fn start(&mut self, kind: Kind) {
        self.flush();
        let kind = match kind {
            Kind::Item { .. } => match self.open.last() {
                Some(Open { kind: Kind::List { .. }, .. }) => kind,
                _ => Kind::Flat,
            },
            _ if self.open.len() >= MAX_DEPTH => Kind::Flat,
            _ => kind,
        };
        self.open.push(Open { kind, blocks: Vec::new() });
    }

    fn end(&mut self) {
        self.flush();
        let Some(Open { kind, mut blocks }) = self.open.pop() else { return };
        match kind {
            Kind::Quote => self.add(Block::Quote(blocks)),
            Kind::List { start, items } => self.add(Block::List { start, items }),
            Kind::Item { task } => {
                if let Some(Open { kind: Kind::List { items, .. }, .. }) = self.open.last_mut() {
                    items.push(Item { task, blocks });
                }
            }
            Kind::Footnote(label) => {
                let mark = Span { text: format!("[{label}] "), ..Span::default() };
                match blocks.first_mut() {
                    Some(Block::Para(spans)) => spans.insert(0, mark),
                    _ => blocks.insert(0, Block::Para(vec![mark])),
                }
                blocks.into_iter().for_each(|block| self.add(block));
            }
            Kind::Flat => blocks.into_iter().for_each(|block| self.add(block)),
        }
    }
}

/// `text` without characters that can't be shown: control characters, which also
/// make a .docx unreadable, and the two code points XML doesn't allow.
fn printable(text: &str) -> String {
    text.chars()
        .filter(|&c| matches!(c, '\n' | '\t') || !(c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}')))
        .collect()
}

/// A block of code (or of YAML properties), shown as written.
pub fn code_block(text: &str, mermaid: bool) -> Block {
    // The indent stays, so only the lines around the text go.
    Block::Code { text: printable(text.trim_end().trim_start_matches(['\r', '\n'])), mermaid }
}

/// Parse Markdown into blocks.
pub fn to_blocks(md: &str) -> Vec<Block> {
    static BR_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid br regex"));

    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_TASKLISTS);
    opts.insert(Options::ENABLE_FOOTNOTES);

    let md = markdown::label_wikilinks(md);
    let mut b = Builder::default();
    let mut code: Option<(String, bool)> = None; // text, is mermaid
    let mut html: Option<String> = None;
    let mut image: Option<(String, usize)> = None; // address, text length before it
    let (mut header, mut rows, mut row) = (Row::new(), Vec::<Row>::new(), Row::new());

    for event in Parser::new_ext(&md, opts) {
        match event {
            Event::Start(Tag::Emphasis) => b.italic += 1,
            Event::End(TagEnd::Emphasis) => b.italic = b.italic.saturating_sub(1),
            Event::Start(Tag::Strong) => b.bold += 1,
            Event::End(TagEnd::Strong) => b.bold = b.bold.saturating_sub(1),
            Event::Start(Tag::Strikethrough) => b.strike += 1,
            Event::End(TagEnd::Strikethrough) => b.strike = b.strike.saturating_sub(1),

            Event::Start(Tag::Link { link_type, dest_url, .. }) => {
                let url = if link_type == LinkType::Email {
                    format!("mailto:{dest_url}")
                } else {
                    dest_url.to_string()
                };
                // Links within the vault lead nowhere from an exported file.
                let opens = ["http://", "https://", "mailto:"]
                    .iter()
                    .any(|scheme| url.to_lowercase().starts_with(scheme));
                b.link = opens.then(|| printable(&url));
            }
            Event::End(TagEnd::Link) => b.link = None,

            // Pictures aren't exported; their description is, or else their name.
            Event::Start(Tag::Image { dest_url, .. }) => {
                image = Some((dest_url.to_string(), text_len(&b.cur)));
            }
            Event::End(TagEnd::Image) => {
                if let Some((url, before)) = image.take() {
                    if text_len(&b.cur) == before {
                        b.text(&url, false);
                    }
                }
            }

            Event::Start(Tag::BlockQuote(_)) => b.start(Kind::Quote),
            Event::Start(Tag::List(start)) => b.start(Kind::List { start, items: Vec::new() }),
            Event::Start(Tag::Item) => b.start(Kind::Item { task: None }),
            Event::Start(Tag::FootnoteDefinition(label)) => {
                b.start(Kind::Footnote(printable(&label)));
            }
            Event::End(
                TagEnd::BlockQuote(_) | TagEnd::List(_) | TagEnd::Item | TagEnd::FootnoteDefinition,
            ) => b.end(),
            Event::TaskListMarker(checked) => {
                if let Some(Open { kind: Kind::Item { task }, .. }) = b.open.last_mut() {
                    *task = Some(checked);
                }
            }
            Event::FootnoteReference(label) => b.text(&format!("[{label}]"), false),

            Event::Start(Tag::Paragraph | Tag::Heading { .. }) => b.flush(),
            Event::End(TagEnd::Paragraph) => b.flush(),
            Event::End(TagEnd::Heading(level)) => {
                let spans = std::mem::take(&mut b.cur);
                b.add(Block::Heading(level as u8, spans));
            }

            Event::Start(Tag::CodeBlock(kind)) => {
                b.flush();
                // The language is the first word after the fence, as in the preview.
                let mermaid = matches!(&kind, CodeBlockKind::Fenced(info)
                    if info.split_whitespace().next() == Some("mermaid"));
                code = Some((String::new(), mermaid));
            }
            Event::End(TagEnd::CodeBlock) => {
                if let Some((text, mermaid)) = code.take() {
                    b.add(code_block(&text, mermaid));
                }
            }

            Event::Start(Tag::HtmlBlock) => {
                b.flush();
                html = Some(String::new());
            }
            Event::End(TagEnd::HtmlBlock) => {
                let raw = html.take().unwrap_or_default();
                let text = markdown::html_text(&BR_RE.replace_all(&raw, "\n"));
                let lines: Vec<&str> =
                    text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
                b.text(&lines.join("\n"), false);
                b.flush();
            }
            Event::Html(t) => {
                if let Some(html) = html.as_mut() {
                    html.push_str(&t);
                }
            }
            Event::InlineHtml(t) => {
                if BR_RE.is_match(&t) {
                    b.text("\n", false);
                }
            }

            Event::Start(Tag::Table(_)) => {
                b.flush();
                (header, rows, row) = (Row::new(), Vec::new(), Row::new());
            }
            Event::End(TagEnd::TableCell) => row.push(std::mem::take(&mut b.cur)),
            Event::End(TagEnd::TableHead) => header = std::mem::take(&mut row),
            Event::End(TagEnd::TableRow) => rows.push(std::mem::take(&mut row)),
            Event::End(TagEnd::Table) => b.add(Block::Table {
                header: std::mem::take(&mut header),
                rows: std::mem::take(&mut rows),
            }),

            Event::Text(t) => match code.as_mut() {
                Some((text, _)) => text.push_str(&t),
                None => b.text(&t, false),
            },
            Event::Code(t) => b.text(&t, true),
            Event::SoftBreak => b.text(" ", false),
            Event::HardBreak => b.text("\n", false),
            Event::Rule => {
                b.flush();
                b.add(Block::Rule);
            }
            _ => {}
        }
    }
    b.flush();
    b.done
}

fn text_len(spans: &[Span]) -> usize {
    spans.iter().map(|span| span.text.len()).sum()
}

/// Call `on_text` with every piece of text in `blocks`, and `on_mermaid` with the
/// source of every diagram.
pub fn visit(blocks: &[Block], on_text: &mut dyn FnMut(&str), on_mermaid: &mut dyn FnMut(&str)) {
    for block in blocks {
        match block {
            Block::Heading(_, spans) | Block::Para(spans) => {
                spans.iter().for_each(|span| on_text(&span.text));
            }
            Block::List { items, .. } => {
                items.iter().for_each(|item| visit(&item.blocks, on_text, on_mermaid));
            }
            Block::Quote(blocks) => visit(blocks, on_text, on_mermaid),
            Block::Code { text, mermaid: true } => on_mermaid(text),
            Block::Code { text, .. } => on_text(text),
            Block::Rule => {}
            Block::Table { header, rows } => {
                header.iter().chain(rows.iter().flatten()).flatten().for_each(|span| on_text(&span.text));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Blocks as an indented outline: easier to compare than the tree itself.
    fn outline(blocks: &[Block]) -> String {
        fn text(spans: &[Span]) -> String {
            spans.iter().map(|s| s.text.replace('\n', "⏎")).collect()
        }
        fn walk(blocks: &[Block], depth: usize, out: &mut String) {
            let pad = "  ".repeat(depth);
            for block in blocks {
                match block {
                    Block::Heading(n, s) => out.push_str(&format!("{pad}h{n} {}\n", text(s))),
                    Block::Para(s) => out.push_str(&format!("{pad}p {}\n", text(s))),
                    Block::Code { text, mermaid } => {
                        out.push_str(&format!("{pad}{} {}\n", if *mermaid { "mermaid" } else { "code" }, text.replace('\n', "⏎")));
                    }
                    Block::Rule => out.push_str(&format!("{pad}rule\n")),
                    Block::Quote(b) => {
                        out.push_str(&format!("{pad}quote\n"));
                        walk(b, depth + 1, out);
                    }
                    Block::List { start, items } => {
                        for (i, item) in items.iter().enumerate() {
                            let mark = match (item.task, start) {
                                (Some(true), _) => "[x]".to_string(),
                                (Some(false), _) => "[ ]".to_string(),
                                (None, Some(n)) => format!("{}.", n + i as u64),
                                (None, None) => "-".to_string(),
                            };
                            out.push_str(&format!("{pad}{mark}\n"));
                            walk(&item.blocks, depth + 1, out);
                        }
                    }
                    Block::Table { header, rows } => {
                        for row in std::iter::once(header).chain(rows) {
                            let cells: Vec<String> = row.iter().map(|c| text(c)).collect();
                            out.push_str(&format!("{pad}| {}\n", cells.join(" | ")));
                        }
                    }
                }
            }
        }
        let mut out = String::new();
        walk(blocks, 0, &mut out);
        out
    }

    #[test]
    fn nested_lists_keep_each_item_apart() {
        let md = "- voće\n  - jabuka\n    1. zelena\n    2. crvena\n- povrće\n\n3. tri\n4. četiri";
        assert_eq!(
            outline(&to_blocks(md)),
            "-\n  p voće\n  -\n    p jabuka\n    1.\n      p zelena\n    2.\n      p crvena\n-\n  p povrće\n3.\n  p tri\n4.\n  p četiri\n"
        );
    }

    #[test]
    fn list_items_keep_paragraphs_code_and_quotes_in_order() {
        let md = "1. first\n\n   second\n\n   ```\n     code\n   ```\n\n   after\n2. - [x] done\n   > quoted";
        assert_eq!(
            outline(&to_blocks(md)),
            "1.\n  p first\n  p second\n  code   code\n  p after\n2.\n  [x]\n    p done\n  quote\n    p quoted\n"
        );
    }

    #[test]
    fn quotes_keep_their_structure() {
        let md = "> # Title\n> text\n> - item\n>\n> > deeper";
        assert_eq!(
            outline(&to_blocks(md)),
            "quote\n  h1 Title\n  p text\n  -\n    p item\n  quote\n    p deeper\n"
        );
    }

    #[test]
    fn nothing_readable_is_dropped() {
        let md = "a  \nb<br>c [[Note|alias]] ![](pics/x.png) ![alt](y.png) note[^1]\n\n\
            <details>\n<summary>Sum</summary>\nInside &amp; out\n</details>\n\n[^1]: The footnote.";
        assert_eq!(
            outline(&to_blocks(md)),
            "p a⏎b⏎c alias pics/x.png alt note[1]\np Sum⏎Inside & out\np [1] The footnote.\n"
        );
    }

    #[test]
    fn links_keep_their_address() {
        let links = |md: &str| -> Vec<(String, Option<String>)> {
            let blocks = to_blocks(md);
            let [Block::Para(spans)] = &blocks[..] else { panic!("one paragraph") };
            spans.iter().map(|s| (s.text.clone(), s.link.clone())).collect()
        };
        let link = |text: &str, url: &str| (text.to_string(), Some(url.to_string()));
        let plain = |text: &str| (text.to_string(), None);
        assert_eq!(
            links("[a **b**](https://x.hr/1) <me@x.hr> [c](Other.md)"),
            [
                link("a ", "https://x.hr/1"),
                link("b", "https://x.hr/1"),
                plain(" "),
                link("me@x.hr", "mailto:me@x.hr"),
                plain(" c"),
            ]
        );
    }

    #[test]
    fn control_characters_are_removed() {
        let blocks = to_blocks("a\u{0}\u{1b}[0m\u{b}b\u{ffff} č\n\n```\nx\u{7}\ty\n```");
        assert_eq!(outline(&blocks), "p a[0mb č\ncode x\ty\n");
    }

    #[test]
    fn very_deep_nesting_keeps_the_text() {
        let quotes = to_blocks(&format!("{} deep", ">".repeat(5000)));
        assert!(outline(&quotes).ends_with("p deep\n"));
        let mut list = String::new();
        for depth in 0..200 {
            list.push_str(&format!("{}- item{depth}\n", "  ".repeat(depth)));
        }
        let text = outline(&to_blocks(&list));
        assert!((0..200).all(|n| text.contains(&format!("p item{n}\n"))));
    }
}
