//! Markdown → a small tree of blocks that both exporters draw from.

use std::sync::LazyLock;

use percent_encoding::percent_decode_str;
use pulldown_cmark::{Alignment, BlockQuoteKind, CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};
use regex::Regex;

use crate::{callouts, highlight, markdown, math};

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
    pub highlight: bool,
    /// Address of the web/mail link this text belongs to.
    pub link: Option<String>,
    /// A picture to show instead of the text, unless it can't be drawn.
    pub picture: Option<Picture>,
    /// The text is a formula, with its `$` signs, to show as a drawing if there is one.
    pub formula: bool,
}

/// An image file, and its size in the note (in CSS pixels) if one is given there.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    /// Its path in the vault.
    pub path: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

impl Span {
    fn same_style(&self, other: &Span) -> bool {
        self.picture.is_none() && other.picture.is_none() && !self.formula && !other.formula
            && (self.bold, self.italic, self.code, self.strike, self.highlight, &self.link)
            == (other.bold, other.italic, other.code, other.strike, other.highlight, &other.link)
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
    /// A quote that is a box with a title, which is its first paragraph.
    Callout(Vec<Block>),
    Code { text: String, mermaid: bool },
    /// A formula on its own, with its `$$` signs.
    Formula(String),
    Rule,
    /// `aligned` has how each column is.
    Table { aligned: Vec<Alignment>, header: Row, rows: Vec<Row> },
}

/// A container that is still open while parsing, with what it holds so far.
struct Open {
    kind: Kind,
    blocks: Vec<Block>,
}

enum Kind {
    Quote,
    Callout,
    List { start: Option<u64>, items: Vec<Item> },
    Item { task: Option<bool> },
    Footnote(String),
    /// Nested too deep: its blocks go to the container around it.
    Flat,
}

/// Tells which file in the vault a note means by the address of an image.
pub type FindPicture<'a> = &'a dyn Fn(&str) -> Option<String>;

struct Builder<'a> {
    find_picture: FindPicture<'a>,
    open: Vec<Open>,
    done: Vec<Block>,
    /// Inline text not yet part of a block.
    cur: Vec<Span>,
    /// Style of the text being read.
    bold: u32,
    italic: u32,
    strike: u32,
    highlight: bool,
    link: Option<String>,
    /// In a heading or a table, where only text can be.
    only_text: bool,
    /// A formula on its own was just added: the space after it isn't needed.
    after_formula: bool,
}

impl<'a> Builder<'a> {
    fn new(find_picture: FindPicture<'a>) -> Self {
        Self {
            find_picture,
            open: Vec::new(),
            done: Vec::new(),
            cur: Vec::new(),
            bold: 0,
            italic: 0,
            strike: 0,
            highlight: false,
            link: None,
            only_text: false,
            after_formula: false,
        }
    }

    fn add(&mut self, block: Block) {
        match self.open.last_mut() {
            Some(open) => open.blocks.push(block),
            None => self.done.push(block),
        }
    }

    /// End a paragraph that has no end event of its own: in a list without blank
    /// lines, an item's text just stops where the next block starts.
    fn flush(&mut self) {
        self.after_formula = false;
        if !self.cur.is_empty() {
            let spans = std::mem::take(&mut self.cur);
            self.add(Block::Para(spans));
        }
    }

    fn text(&mut self, text: &str, code: bool) {
        let text = if self.after_formula { text.trim_start() } else { text };
        self.span(text, code, None);
    }

    fn formula(&mut self, formula: &str, is_display: bool) {
        let sign = if is_display { "$$" } else { "$" };
        let text = printable(&format!("{sign}{formula}{sign}"));
        if is_display && !self.only_text {
            self.flush();
            self.add(Block::Formula(text));
            self.after_formula = true;
            return;
        }
        // On its own, so that it doesn't join the text before it.
        let before = std::mem::take(&mut self.cur);
        self.span(&text, false, None);
        self.cur.iter_mut().for_each(|span| span.formula = true);
        self.cur.splice(0..0, before);
    }

    /// Without a file in the vault to show, there is the description of the image,
    /// or else its address.
    fn image(&mut self, src: &str, alt: &str, width: Option<u32>, height: Option<u32>) {
        let picture =
            (self.find_picture)(src).map(|path| Picture { path, width, height });
        let address = percent_decode_str(src).decode_utf8().unwrap_or(src.into());
        self.span(if alt.trim().is_empty() { &address } else { alt }, false, picture);
    }

    /// The text of a piece of HTML, and its images.
    fn html(&mut self, html: &str) {
        // The images are marked in the text, with characters that have no meaning.
        const MARK: char = '\u{e000}';
        const MARK_END: char = '\u{e001}';
        let mut images = Vec::new();
        let marked = IMG_RE.replace_all(html, |tag: &regex::Captures| {
            images.push(tag[0].to_string());
            format!("{MARK}{}{MARK_END}", images.len() - 1)
        });

        let text = markdown::html_text(&BR_RE.replace_all(&marked, "\n"));
        let lines: Vec<&str> =
            text.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
        for (i, part) in lines.join("\n").split(MARK).enumerate() {
            let marked = part.split_once(MARK_END).filter(|_| i > 0);
            let image = marked.and_then(|(n, rest)| Some((images.get(n.parse::<usize>().ok()?)?, rest)));
            match image {
                Some((tag, rest)) => {
                    self.html_image(tag);
                    self.text(rest, false);
                }
                None => self.text(part, false),
            }
        }
    }

    fn html_image(&mut self, tag: &str) {
        static ATTRIBUTE_RE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?i)\s(src|alt|width|height)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
                .expect("valid attribute regex")
        });
        let (mut src, mut alt, mut width, mut height) = (String::new(), String::new(), None, None);
        for attribute in ATTRIBUTE_RE.captures_iter(tag) {
            let value = (2..=4).find_map(|group| attribute.get(group)).map_or("", |value| value.as_str());
            let size = || value.trim().trim_end_matches("px").parse().ok().filter(|&size| size > 0);
            match attribute[1].to_ascii_lowercase().as_str() {
                "src" => src = markdown::html_text(value),
                "alt" => alt = markdown::html_text(value),
                "width" => width = size(),
                _ => height = size(),
            }
        }
        if !src.is_empty() || !alt.is_empty() {
            self.image(&src, &alt, width, height);
        }
    }

    fn span(&mut self, text: &str, code: bool, picture: Option<Picture>) {
        let text = printable(text);
        if text.is_empty() && picture.is_none() {
            return;
        }
        let span = Span {
            text,
            bold: self.bold > 0,
            italic: self.italic > 0,
            strike: self.strike > 0,
            highlight: self.highlight,
            code,
            link: self.link.clone(),
            picture,
            formula: false,
        };
        self.after_formula = false;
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
            Kind::Callout => self.add(Block::Callout(blocks)),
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

static BR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid br regex"));
static IMG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<img\s(?:[^>"']|"[^"]*"|'[^']*')*>"#).expect("valid img regex")
});

/// Parse Markdown into blocks.
pub fn to_blocks(md: &str, find_picture: FindPicture) -> Vec<Block> {
    let mut opts = Options::empty();
    opts.insert(Options::ENABLE_TABLES);
    opts.insert(Options::ENABLE_STRIKETHROUGH);
    opts.insert(Options::ENABLE_TASKLISTS);
    opts.insert(Options::ENABLE_FOOTNOTES);
    opts.insert(Options::ENABLE_MATH);

    let md = markdown::label_wikilinks(md);
    let mut b = Builder::new(find_picture);
    let mut code: Option<(String, bool)> = None; // text, is mermaid
    let mut html: Option<String> = None;
    let mut images: Vec<(String, String)> = Vec::new(); // address and description
    let (mut header, mut rows, mut row) = (Row::new(), Vec::<Row>::new(), Row::new());
    let mut aligned = Vec::new();

    let source = math::Source::new(&md);
    let events = Parser::new_ext(source.text(), opts).into_offset_iter();
    let events = events.map(|(event, range)| (source.restore(event, &range), range));
    let events = highlight::mark_highlights(&md, events);
    let events = callouts::mark_callouts(&md, events, |_, part, _| match part {
        // The parser has a mark for the callouts of GitHub, but doesn't look for them.
        callouts::Part::Start => vec![
            Event::Start(Tag::BlockQuote(Some(BlockQuoteKind::Note))),
            Event::Start(Tag::Paragraph),
            Event::Start(Tag::Strong),
        ],
        callouts::Part::TitleEnd => vec![Event::End(TagEnd::Strong), Event::End(TagEnd::Paragraph)],
        callouts::Part::End => vec![Event::End(TagEnd::BlockQuote(None))],
    });
    for (event, _) in events {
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

            Event::Start(Tag::Image { dest_url, .. }) => {
                images.push((dest_url.to_string(), String::new()));
            }
            Event::End(TagEnd::Image) => {
                if let Some((src, alt)) = images.pop() {
                    match images.last_mut() {
                        // An image can only be text within the description of another.
                        Some((_, outer)) => outer.push_str(&alt),
                        None => b.image(&src, &alt, None, None),
                    }
                }
            }
            Event::Text(t) | Event::Code(t) | Event::InlineMath(t) | Event::DisplayMath(t) if !images.is_empty() => {
                images.last_mut().expect("not empty").1.push_str(&t);
            }
            Event::SoftBreak | Event::HardBreak if !images.is_empty() => {
                images.last_mut().expect("not empty").1.push(' ');
            }

            Event::Start(Tag::BlockQuote(None)) => b.start(Kind::Quote),
            Event::Start(Tag::BlockQuote(Some(_))) => b.start(Kind::Callout),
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

            Event::Start(Tag::Paragraph) => b.flush(),
            Event::Start(Tag::Heading { .. }) => {
                b.flush();
                b.only_text = true;
            }
            Event::End(TagEnd::Paragraph) => {
                b.flush();
                b.highlight = false; // a `<mark>` written as HTML may not be closed
            }
            Event::End(TagEnd::Heading(level)) => {
                b.only_text = false;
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
                b.html(&html.take().unwrap_or_default());
                b.flush();
            }
            Event::Html(t) => {
                if let Some(html) = html.as_mut() {
                    html.push_str(&t);
                }
            }
            Event::InlineHtml(t) => {
                if matches!(&*t, highlight::START | highlight::END) {
                    b.highlight = &*t == highlight::START;
                } else if BR_RE.is_match(&t) {
                    b.text("\n", false);
                } else if images.is_empty() && IMG_RE.find(&t).is_some_and(|tag| tag.start() == 0) {
                    b.html_image(&t);
                }
            }

            Event::Start(Tag::Table(columns)) => {
                b.flush();
                b.only_text = true;
                aligned = columns;
                (header, rows, row) = (Row::new(), Vec::new(), Row::new());
            }
            Event::End(TagEnd::TableCell) => row.push(std::mem::take(&mut b.cur)),
            Event::End(TagEnd::TableHead) => header = std::mem::take(&mut row),
            Event::End(TagEnd::TableRow) => rows.push(std::mem::take(&mut row)),
            Event::End(TagEnd::Table) => {
                b.only_text = false;
                b.add(Block::Table {
                    aligned: std::mem::take(&mut aligned),
                    header: std::mem::take(&mut header),
                    rows: std::mem::take(&mut rows),
                });
            }

            Event::Text(t) => match code.as_mut() {
                Some((text, _)) => text.push_str(&t),
                None => b.text(&t, false),
            },
            Event::Code(t) => b.text(&t, true),
            Event::InlineMath(t) => b.formula(&t, false),
            Event::DisplayMath(t) => b.formula(&t, true),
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

/// Something that is shown in a file.
pub enum Shown<'a> {
    Text(&'a str),
    /// The source of a Mermaid diagram.
    Diagram(&'a str),
    Picture(&'a Picture),
    /// With its `$` or `$$` signs.
    Formula(&'a str),
}

/// Call `on_shown` with everything there is to show in `blocks`.
pub fn visit<'a>(blocks: &'a [Block], on_shown: &mut dyn FnMut(Shown<'a>)) {
    fn visit_spans<'a>(spans: &'a [Span], on_shown: &mut dyn FnMut(Shown<'a>)) {
        for span in spans {
            on_shown(Shown::Text(&span.text)); // needed if the picture can't be drawn
            if let Some(picture) = &span.picture {
                on_shown(Shown::Picture(picture));
            }
            if span.formula {
                on_shown(Shown::Formula(&span.text));
            }
        }
    }
    for block in blocks {
        match block {
            Block::Heading(_, spans) | Block::Para(spans) => visit_spans(spans, on_shown),
            Block::List { items, .. } => items.iter().for_each(|item| visit(&item.blocks, on_shown)),
            Block::Quote(blocks) | Block::Callout(blocks) => visit(blocks, on_shown),
            Block::Code { text, mermaid: true } => on_shown(Shown::Diagram(text)),
            Block::Code { text, .. } => on_shown(Shown::Text(text)),
            Block::Formula(text) => {
                on_shown(Shown::Text(text));
                on_shown(Shown::Formula(text));
            }
            Block::Rule => {}
            Block::Table { header, rows, .. } => {
                header.iter().chain(rows.iter().flatten()).for_each(|cell| visit_spans(cell, on_shown));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Blocks of a note in a vault with no images.
    fn to_blocks(md: &str) -> Vec<Block> {
        super::to_blocks(md, &|_| None)
    }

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
                    Block::Formula(text) => out.push_str(&format!("{pad}formula {}\n", text.replace('\n', "⏎"))),
                    Block::Quote(b) => {
                        out.push_str(&format!("{pad}quote\n"));
                        walk(b, depth + 1, out);
                    }
                    Block::Callout(b) => {
                        out.push_str(&format!("{pad}callout\n"));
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
                    Block::Table { header, rows, .. } => {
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
    fn highlighted_text_is_its_own_run() {
        let blocks = to_blocks("a ==b **c**== d\n\n<mark>e\n\nf");
        let Block::Para(first) = &blocks[0] else { panic!("{blocks:?}") };
        let runs: Vec<_> = first.iter().map(|span| (span.text.as_str(), span.highlight, span.bold)).collect();
        assert_eq!(runs, [("a ", false, false), ("b ", true, false), ("c", true, true), (" d", false, false)]);
        let Block::Para(last) = &blocks[2] else { panic!("{blocks:?}") };
        assert!(!last[0].highlight);
    }

    #[test]
    fn formulas_are_apart_from_the_text() {
        let md = "Prije $a$ i **$b$**, 5$\n$$\nc\n+ d\n$$\ndalje $$e$$\n\n- $$f$$\n\n# $$g$$ h\n\n| $$i$$ |\n|--|\n| $j$ |";
        let blocks = to_blocks(md);
        assert_eq!(
            outline(&blocks),
            "p Prije $a$ i $b$, 5$ \nformula $$c⏎+ d$$\np dalje \nformula $$e$$\n-\n  formula $$f$$\n\
             h1 $$g$$ h\n| $$i$$\n| $j$\n"
        );
        let Block::Para(first) = &blocks[0] else { panic!("{blocks:?}") };
        let formulas: Vec<_> = first.iter().map(|s| (s.text.as_str(), s.formula, s.bold)).collect();
        assert_eq!(
            formulas,
            [("Prije ", false, false), ("$a$", true, false), (" i ", false, false), ("$b$", true, true), (", 5$ ", false, false)]
        );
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
    fn callouts_start_with_their_title() {
        let blocks = to_blocks("> [!tip]- My **title**\n> text\n> > [!note]\n> > > quote\n\n> [note] x");
        assert_eq!(
            outline(&blocks),
            "callout\n  p My title\n  p text\n  callout\n    p Note\n    quote\n      p quote\nquote\n  p [note] x\n"
        );
        let Block::Callout(inner) = &blocks[0] else { panic!() };
        assert!(matches!(&inner[0], Block::Para(spans) if spans.iter().all(|span| span.bold)));
        assert!(matches!(&inner[1], Block::Para(spans) if spans.iter().all(|span| !span.bold)));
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
    fn finds_images_however_they_are_written() {
        let show = |md: &str| -> Vec<String> {
            let blocks = super::to_blocks(md, &|src| src.ends_with("png").then(|| format!("v/{src}")));
            let mut out = Vec::new();
            for block in &blocks {
                let Block::Para(spans) = block else { panic!("only paragraphs") };
                for Span { text, picture, .. } in spans {
                    out.push(match picture {
                        Some(Picture { path, width, height }) => {
                            let size = |size: &Option<u32>| size.map_or("-".into(), |size| size.to_string());
                            format!("<{path} {}x{} {text}>", size(width), size(height))
                        }
                        None => text.clone(),
                    });
                }
            }
            out
        };
        assert_eq!(show("a ![b *c*](x.png) d"), ["a ", "<v/x.png -x- b c>", " d"]);
        assert_eq!(show("![](x%20y.png)![[a/z.png]]"), ["<v/x%20y.png -x- x y.png>", "<v/a/z.png -x- a/z.png>"]);
        assert_eq!(show("![[a.png|300]] ![[a.png|30x20]]"), ["<v/a.png 300x- a.png>", " ", "<v/a.png 30x20 a.png>"]);
        assert_eq!(show("x <img alt='o &amp; p' data-src=no.png src=\"a.png\" width=50px>"), ["x ", "<v/a.png 50x- o & p>"]);
        assert_eq!(
            show("<p align=center>\n<img src='a.png' height=\"9\" width=\"50%\">\ntext <b>b</b> <img src=b.png>\n</p>"),
            ["<v/a.png -x9 a.png>", "\ntext b ", "<v/b.png -x- b.png>"]
        );
        // Not there, or not shown.
        assert_eq!(show("![](a%C4%8D.gif) ![x](https://a.hr/b.gif) ![[c.gif]]"), ["ač.gif x c.gif"]);
        assert_eq!(show("<!-- <img src=a.png> -->"), [""; 0]);
        assert_eq!(show("<div>\n<!-- <img src=a.png> -->x\u{e000}7\u{e001}\n</div>"), ["x7\u{e001}"]);
        assert_eq!(show("`![[a.png]]` ![a ![b](b.png) c](a.png)"), ["![[a.png]]", " ", "<v/a.png -x- a b c>"]);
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
