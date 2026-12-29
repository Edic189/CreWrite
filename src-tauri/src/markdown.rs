//! Markdown rendering + link/tag extraction (Phases 2–3).
//!
//! A note is split into optional YAML frontmatter and a Markdown body. We then
//! transform Obsidian-style constructs in the raw body (`pulldown-cmark` would
//! otherwise tear `[[..]]` apart trying to parse the inner `[..]` as a reference
//! link), leaving code, Markdown links and HTML tags alone:
//!   - `[[target]]`, `[[target|alias]]`, `[[target#heading]]` → `<a>` anchors,
//!     resolved against the vault index (existing vs. missing).
//!   - `#tag` → `<span class="tag">` chips.
//! Markdown links to notes (`[text](note.md)`) become the same kind of anchor.
//! The transformed body is parsed as GFM and the resulting HTML is **sanitized**
//! (`ammonia`) before reaching the webview — notes are untrusted input and the
//! webview has IPC access.
//!
//! The same scan ([`scan_text`]) powers [`extract`], which feeds the vault index,
//! and [`label_wikilinks`], which prepares a note for export. This module is
//! Tauri-free and unit-tested.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::ops::Range;
use std::path::Path;
use std::sync::LazyLock;

use ammonia::Builder;
use percent_encoding::percent_decode_str;
use pulldown_cmark::{html, CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};
use regex::Regex;
use serde::Serialize;

use crate::callouts::{self, mark_callouts};
use crate::highlight::mark_highlights;
use crate::math::Source;
use crate::vault::images::media_type;
use crate::vault::is_web_address;

/// One link to a note, with its resolution result.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLink {
    /// The raw target text (alias/heading stripped), e.g. "Folder/Note".
    pub target: String,
    /// Resolved vault-relative path, or `None` if no matching note exists.
    pub path: Option<String>,
}

/// Result of rendering a note's raw text.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedNote {
    /// Sanitized HTML for the body (frontmatter excluded). `data-lines` says which
    /// lines of the note (from 0) a paragraph, heading or code is from ("4-6", without 6),
    /// and where a list item starts ("4").
    pub html: String,
    /// How many lines the note has.
    pub lines: usize,
    /// Parsed frontmatter as a generic JSON value, if a valid block was found.
    pub frontmatter: Option<serde_json::Value>,
    /// Human-readable YAML parse error, if the frontmatter was malformed.
    pub frontmatter_error: Option<String>,
    /// Wikilinks found in the body (in document order, de-duplicated).
    pub links: Vec<ResolvedLink>,
    /// Tags found in the body (sorted, de-duplicated, without the leading `#`).
    pub tags: Vec<String>,
}

/// Lightweight extraction for the vault index (no HTML built).
#[derive(Debug, Clone, Default)]
pub struct Extracted {
    /// Frontmatter `title`, if present.
    pub title: Option<String>,
    /// Raw wikilink targets (alias/heading stripped).
    pub links: Vec<String>,
    /// What Markdown links to files lead to (decoded, heading stripped).
    pub file_links: Vec<String>,
    /// Tags from the body and frontmatter (de-duplicated).
    pub tags: Vec<String>,
    /// How the text starts (see [`excerpt`]).
    pub excerpt: String,
}

// `[[ ... ]]` — inner text captured, brackets/newlines excluded.
static WIKILINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\[\]\n]+)\]\]").expect("valid wikilink regex"));

// A `#tag` preceded by start-of-segment or a boundary char. Group 1 is the
// leading boundary (preserved on render), group 2 is the tag incl. `#`.
static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(^|[\s(])(#[\p{L}\p{N}_/\-]+)").expect("valid tag regex"));

// An address on the web that is written on its own. Group 1 is what is before it.
static ADDRESS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(^|[\s(])(https?://[^\s<>|\\]+)").expect("valid address regex"));

// An HTML comment or tag, within a block of raw HTML.
static HTML_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->|<[^>]*>").expect("valid html tag regex"));

// A raw HTML element whose content is not text to read (or is preformatted).
static HTML_RAW_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*<(pre|script|style|textarea)\b").expect("valid raw html regex")
});

/// GFM feature set we enable.
fn gfm_options() -> Options {
    let mut options = Options::empty();
    options.insert(Options::ENABLE_TABLES);
    options.insert(Options::ENABLE_FOOTNOTES);
    options.insert(Options::ENABLE_STRIKETHROUGH);
    options.insert(Options::ENABLE_TASKLISTS);
    options.insert(Options::ENABLE_SMART_PUNCTUATION);
    options.insert(Options::ENABLE_MATH);
    options
}

/// What the parser finds in a note's body.
fn parse<'s>(source: &'s Source) -> impl Iterator<Item = (Event<'s>, Range<usize>)> + 's {
    let events = Parser::new_ext(source.text(), gfm_options()).into_offset_iter();
    events.map(|(event, range)| (source.restore(event, &range), range))
}

/// Render raw note text into sanitized HTML, parsed frontmatter, and the
/// links/tags discovered. `resolve` maps a raw wikilink target to a note path, and
/// `follow` the target of a Markdown link to a note, if it is about one.
pub fn render(
    content: &str,
    resolve: impl Fn(&str) -> Option<String>,
    follow: impl Fn(&str) -> Option<ResolvedLink>,
) -> RenderedNote {
    let (frontmatter, frontmatter_error, body) = parse_frontmatter(content);

    let mut links: Vec<ResolvedLink> = Vec::new();
    let mut seen_links: BTreeSet<String> = BTreeSet::new();
    let mut tags: BTreeSet<String> = BTreeSet::new();

    // Pre-transform wikilinks/tags into inline HTML, then let pulldown-cmark
    // parse the rest as Markdown and pass our HTML through.
    let transformed = scan_text(body, |chunk| {
        transform_chunk(chunk, &resolve, &mut links, &mut seen_links, &mut tags)
    });

    // The changes above are all within a line.
    let first_line = content[..content.len() - body.len()].matches('\n').count();
    let breaks: Vec<usize> = transformed.match_indices('\n').map(|(at, _)| at).collect();
    let line = |at: usize| first_line + breaks.partition_point(|&line_break| line_break < at);
    let lines = |range: Range<usize>| {
        let end = range.start + transformed[range.clone()].trim_end().len();
        format!("data-lines=\"{}-{}\"", line(range.start), line(end) + 1)
    };

    let mut raw_html = String::new();
    let mut task = 0usize;
    let mut in_note_link = false;
    let source = Source::new(&transformed);
    let events = mark_highlights(&transformed, parse(&source));
    let events = mark_callouts(&transformed, events, |callout, part, range| {
        let (block, title) = if callout.fold.is_some() { ("details", "summary") } else { ("div", "p") };
        let html = match part {
            callouts::Part::Start => format!(
                "<{block} class=\"callout\" data-callout=\"{}\"{}><{title} class=\"callout-title\" {}>",
                escape_text(&callout.kind),
                if callout.fold == Some(true) { " open=\"\"" } else { "" },
                lines(range),
            ),
            callouts::Part::TitleEnd => format!("</{title}>\n"),
            callouts::Part::End => format!("</{block}>\n"),
        };
        vec![Event::Html(html.into())]
    });
    let events = events.into_iter().map(|(event, range)| match event {
        Event::Start(Tag::Paragraph) => Event::Html(format!("<p {}>", lines(range)).into()),
        Event::Start(Tag::Heading { level, .. }) => {
            Event::Html(format!("<{level} {}>", lines(range)).into())
        }
        Event::Start(Tag::CodeBlock(kind)) => {
            let language = match &kind {
                CodeBlockKind::Fenced(info) => info.split(' ').next().unwrap_or(""),
                CodeBlockKind::Indented => "",
            };
            let class = match language {
                "" => String::new(),
                language => format!(" class=\"language-{}\"", escape_text(language)),
            };
            Event::Html(format!("<pre {}><code{class}>", lines(range)).into())
        }
        Event::Start(Tag::Item) => {
            Event::Html(format!("<li data-lines=\"{}\">", line(range.start)).into())
        }
        // Number each checkbox so a click can be traced to its task in the source
        // (see `toggle_task`). A checkbox written as raw HTML gets no number.
        Event::TaskListMarker(checked) => {
            let state = if checked { " checked=\"\"" } else { "" };
            let input = format!("<input disabled=\"\" type=\"checkbox\" data-task=\"{task}\"{state}/>\n");
            task += 1;
            Event::InlineHtml(input.into())
        }
        Event::Start(Tag::Link { link_type, ref dest_url, ref title, .. }) => {
            match file_target(link_type, dest_url).and_then(|target| follow(&target)) {
                Some(link) => {
                    in_note_link = true;
                    let place = dest_url.split_once('#').map_or("", |(_, place)| place);
                    let place = percent_decode_str(place).decode_utf8_lossy();
                    let path = link.path.as_deref();
                    Event::InlineHtml(note_anchor(&link.target, path, &place, title).into())
                }
                None => event,
            }
        }
        Event::End(TagEnd::Link) if std::mem::take(&mut in_note_link) => {
            Event::InlineHtml("</a>".into())
        }
        other => other,
    });
    html::push_html(&mut raw_html, events);

    RenderedNote {
        html: sanitize(&raw_html),
        lines: content.matches('\n').count() + 1,
        frontmatter,
        frontmatter_error,
        links,
        tags: tags.into_iter().collect(),
    }
}

/// Extract links/tags/title for the index, without building HTML.
pub fn extract(content: &str) -> Extracted {
    let (frontmatter, _err, body) = parse_frontmatter(content);

    let mut links: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut tags: BTreeSet<String> = BTreeSet::new();

    let parts = find_parts(body);
    map_text(body, &parts.literal, |chunk| {
        for caps in WIKILINK_RE.captures_iter(chunk) {
            let Wikilink { target, .. } = clean_wikilink(&caps[1]);
            if !target.is_empty() && seen.insert(target.clone()) {
                links.push(target);
            }
        }
        for caps in TAG_RE.captures_iter(chunk) {
            let name = &caps[2][1..]; // drop leading '#'
            if is_valid_tag(name) {
                tags.insert(name.to_string());
            }
        }
        String::new() // extraction doesn't need the rebuilt text
    });

    let mut title = None;
    if let Some(obj) = frontmatter.as_ref().and_then(|v| v.as_object()) {
        title = obj.get("title").and_then(|v| v.as_str()).map(str::to_string);
        if let Some(tag_value) = obj.get("tags").or_else(|| obj.get("tag")) {
            collect_frontmatter_tags(tag_value, &mut tags);
        }
    }

    Extracted {
        title,
        links,
        file_links: parts.file_links.into_iter().map(|link| link.target).collect(),
        tags: tags.into_iter().collect(),
        excerpt: excerpt(body),
    }
}

/// How the text of a note starts, for lists of notes: without headings, code and
/// images, which say little on their own.
fn excerpt(body: &str) -> String {
    const READ: usize = 1000;
    const SHOWN: usize = 160;
    let cut = |text: &str, length: usize| text.char_indices().nth(length).map(|(at, _)| at);
    let text = plain_text(&body[..cut(body, READ).unwrap_or(body.len())], false);
    match cut(&text, SHOWN) {
        Some(end) => format!("{}…", text[..end].trim_end()),
        None => text,
    }
}

/// The text of some Markdown as it is read, on one line.
fn plain_text(markdown: &str, with_headings: bool) -> String {
    // The parser doesn't know these.
    static EXTRAS_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\[![\w-]+\][+-]?|==([^=\n]+)==").expect("valid extras regex")
    });
    let is_hidden = |tag: &TagEnd| match tag {
        TagEnd::Heading(_) => !with_headings,
        TagEnd::CodeBlock | TagEnd::Image | TagEnd::HtmlBlock => true,
        _ => false,
    };
    let markdown = label_wikilinks(markdown);
    let mut text = String::new();
    let mut hidden = 0;
    for (event, _) in parse(&Source::new(&markdown)) {
        match event {
            Event::Start(tag) if is_hidden(&tag.to_end()) => hidden += 1,
            Event::End(tag) if is_hidden(&tag) => hidden -= 1,
            Event::Text(part) | Event::Code(part) | Event::InlineMath(part) if hidden == 0 => {
                text.push_str(&part);
            }
            Event::DisplayMath(part) if with_headings => text.push_str(&part),
            Event::SoftBreak | Event::HardBreak => text.push(' '),
            Event::End(TagEnd::Paragraph | TagEnd::Item | TagEnd::Heading(_) | TagEnd::TableCell) => {
                text.push(' ');
            }
            Event::Start(Tag::List(_)) => text.push(' '), // within an item
            _ => {}
        }
    }
    let text = EXTRAS_RE.replace_all(&text, "$1");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A link in a note's text, and what is around it.
#[derive(Debug, PartialEq)]
pub struct LinkInText {
    /// The line that it is in, as it is read, in three parts.
    pub before: String,
    pub label: String,
    pub after: String,
    /// Where it is written in the note, in bytes.
    pub range: Range<usize>,
}

/// The first link in a note that `is_it` accepts.
pub fn find_link(content: &str, mut is_it: impl FnMut(Target) -> bool) -> Option<LinkInText> {
    let body = body_without_frontmatter(content);
    let parts = find_parts(body);
    let is_literal = |link: &Range<usize>| {
        parts.literal.iter().any(|range| range.start < link.end && link.start < range.end)
    };
    let by_name = WIKILINK_RE.captures_iter(body).find_map(|caps| {
        let range = caps.get(0)?.range();
        let target = clean_wikilink(&caps[1]).target;
        (!is_literal(&range) && is_it(Target::Name(&target))).then_some(range)
    });
    let by_path = parts
        .file_links
        .iter()
        .find(|link| is_it(Target::File(&link.target)))
        .map(|link| link.range.clone());
    let link = by_name.into_iter().chain(by_path).min_by_key(|range| range.start)?;

    let start = body[..link.start].rfind('\n').map_or(0, |at| at + 1);
    let end = body[link.end..].find('\n').map_or(body.len(), |at| link.end + at);
    let before = body[start..link.start].trim_start();
    // The "!" of a note that is embedded.
    let before = before.strip_suffix('!').unwrap_or(before);
    // Marks that nothing reads as markup, so the text can be taken apart again.
    const OPEN: char = '\u{e000}';
    const CLOSE: char = '\u{e001}';
    let line = format!("{before}{OPEN}{}{CLOSE}{}", &body[link.clone()], &body[link.end..end]);
    // On its own, a row of a table isn't one.
    let line = if line.starts_with('|') { line.replace("\\|", "\u{e002}").replace('|', " ").replace('\u{e002}', "\\|") } else { line };
    let text = plain_text(&line, true);
    let (before, rest) = text.split_once(OPEN)?;
    let (label, after) = rest.split_once(CLOSE)?;
    let offset = content.len() - body.len();
    Some(LinkInText {
        before: before.to_string(),
        label: label.to_string(),
        after: after.to_string(),
        range: link.start + offset..link.end + offset,
    })
}

/// Toggle the task-list checkbox that [`render`] numbered `index` in `content`.
/// Returns the updated content, or `None` if there is no such task.
///
/// Tasks are found by the same parser that renders them, so the two always agree
/// on what is a task (quotes, callouts, nested lists, code blocks…).
pub fn toggle_task(content: &str, index: usize) -> Option<String> {
    let (_, body) = split_frontmatter(content);
    let (checked, range) = parse(&Source::new(body))
        .filter_map(|(event, range)| match event {
            Event::TaskListMarker(checked) => Some((checked, range)),
            _ => None,
        })
        .nth(index)?;

    // The range covers "[ ]"; the state is the character inside.
    let state = content.len() - body.len() + range.start + 1;
    let mut out = content.to_string();
    out.replace_range(state..state + 1, if checked { " " } else { "x" });
    Some(out)
}

/// Replace each `[[wikilink]]` in `body` with the text it is shown as, for
/// output that has nowhere to link to, and `![[picture.png]]` with an `<img>`.
pub fn label_wikilinks(body: &str) -> String {
    scan_text(body, |chunk| {
        let mut out = String::with_capacity(chunk.len());
        let mut last = 0;
        for caps in WIKILINK_RE.captures_iter(chunk) {
            let whole = caps.get(0).expect("group 0");
            out.push_str(&chunk[last..whole.start()]);
            last = whole.end();
            if chunk[..whole.start()].ends_with('!') {
                out.pop(); // of an image or a note that is embedded
            }
            if let Some((target, label)) = image_embed(chunk, &caps) {
                out.push_str(&image_html(&target, &label));
            } else {
                out.push_str(&escape_text(&clean_wikilink(&caps[1]).label));
            }
        }
        out.push_str(&chunk[last..]);
        out
    })
}

/// The target of a link, without a heading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target<'a> {
    /// Of a `[[wikilink]]`.
    Name(&'a str),
    /// Of a Markdown link to a file, or of an image, decoded.
    File(&'a str),
}

/// Give each link in a note the target that `new_target` returns for its present
/// one, if any. None if that changes nothing. The rest of the text stays exactly as
/// it is.
pub fn retarget_links(
    content: &str,
    mut new_target: impl FnMut(Target) -> Option<String>,
) -> Option<String> {
    edit_links(content, |link| match link {
        Link::Url(url) => new_target(Target::File(url.target.as_deref()?)).map(|new| (url.path.clone(), new)),
        Link::Wiki(inner) => {
            let (target, _) = wikilink_parts(inner);
            let name = inner[target.clone()].replace('\\', "/");
            let new = (!name.is_empty()).then(|| new_target(Target::Name(&name))).flatten()?;
            Some((target, new))
        }
    })
}

/// Give each link in a note the heading that `new_heading` returns for what it leads to
/// (None is the note itself) and its present heading, if any. None if that changes
/// nothing.
pub fn rename_headings(
    content: &str,
    mut new_heading: impl FnMut(Option<Target>, &str) -> Option<String>,
) -> Option<String> {
    edit_links(content, |link| match link {
        Link::Url(url) => {
            let (range, heading) = url.heading.as_ref()?;
            new_heading(url.target.as_deref().map(Target::File), heading).map(|new| (range.clone(), new))
        }
        Link::Wiki(inner) => {
            let (target, heading) = wikilink_parts(inner);
            let heading = heading?;
            let name = inner[target].replace('\\', "/");
            let target = (!name.is_empty()).then_some(Target::Name(&name));
            new_heading(target, &inner[heading.clone()]).map(|new| (heading, new))
        }
    })
}

/// A link as it is written.
enum Link<'a> {
    Url(&'a WrittenUrl),
    /// What is between the brackets of a wikilink.
    Wiki(&'a str),
}

/// Change the part of each link that `edit` returns, if any, to the text it returns.
fn edit_links(
    content: &str,
    mut edit: impl FnMut(Link) -> Option<(Range<usize>, String)>,
) -> Option<String> {
    let mut changed = false;

    let body = body_without_frontmatter(content);
    let frontmatter = &content[..content.len() - body.len()];
    let mut body = body.to_string();
    let mut urls = written_urls(&body);
    urls.sort_by_key(|url| std::cmp::Reverse(url.path.start));
    urls.dedup();
    for url in &urls {
        if let Some((range, new)) = edit(Link::Url(url)) {
            changed = true;
            let in_brackets = body[..url.path.start].ends_with('<');
            body.replace_range(range, &encode_path(&new, in_brackets));
        }
    }

    let mut replace = |text: &str, in_frontmatter: bool| {
        WIKILINK_RE
            .replace_all(text, |caps: &regex::Captures| {
                // In the frontmatter, a link is inside a quoted string.
                let is_fine = |new: &str| !in_frontmatter || !new.contains(['"', '\'']);
                match edit(Link::Wiki(&caps[1])).filter(|(_, new)| is_fine(new)) {
                    Some((range, new)) => {
                        changed = true;
                        format!("[[{}{new}{}]]", &caps[1][..range.start], &caps[1][range.end..])
                    }
                    None => caps[0].to_string(),
                }
            })
            .into_owned()
    };

    let frontmatter = replace(frontmatter, true);
    let body = scan_text(&body, |chunk| replace(chunk, false));
    changed.then(|| frontmatter + &body)
}

/// Where in the inner text of a wikilink its target is, and its heading if it has one.
fn wikilink_parts(inner: &str) -> (Range<usize>, Option<Range<usize>>) {
    let trimmed = |range: Range<usize>| {
        let text = &inner[range.clone()];
        let start = range.start + (text.len() - text.trim_start().len());
        start..start + text.trim().len()
    };
    let end = match inner.find('|') {
        // In a table, the `|` before the alias is written `\|`.
        Some(at) => at - usize::from(inner[..at].ends_with('\\')),
        None => inner.len(),
    };
    let target_end = inner[..end].find(['#', '^']).unwrap_or(end);
    let has_heading = inner[target_end..end].starts_with('#');
    let heading = has_heading.then(|| trimmed(target_end + 1..end));
    (trimmed(0..target_end), heading.filter(|heading| !heading.is_empty()))
}

/// The URL of a Markdown link to a file or a heading, or of an image, as it is written.
#[derive(PartialEq)]
struct WrittenUrl {
    /// Where the path is, without the heading.
    path: Range<usize>,
    /// See [`file_target`]. None for a link within the note.
    target: Option<String>,
    /// Where the heading is, if there is one, and what it is.
    heading: Option<(Range<usize>, String)>,
}

fn written_urls(body: &str) -> Vec<WrittenUrl> {
    let mut urls = Vec::new();
    let mut add = |start: usize, dest_url: &str| {
        let target = file_target(LinkType::Inline, dest_url);
        if target.is_none() && !dest_url.starts_with('#') {
            return;
        }
        let Some(range) = written_url(body, start) else { return };
        let url = &body[range.clone()];
        // The heading starts at "#", which can be written "&#35;" too.
        let sign = url.match_indices('#').find_map(|(at, _)| match url[..at].strip_suffix('&') {
            Some(before) => url[at..].starts_with("#35;").then_some(before.len()..at + 4),
            None => Some(at..at + 1),
        });
        let sign = sign.unwrap_or(url.len()..url.len());
        let (path, heading) = (&url[..sign.start], &url[sign.end..]);
        let (dest_path, dest_heading) = dest_url.split_once('#').unwrap_or((dest_url, ""));
        // Make sure these are it, as the parser reads them.
        let (open, close) = if body[..range.start].ends_with('<') { ("<", ">") } else { ("", " ") };
        let reads_as = |written: &str, want: &str| {
            let link = format!("[x]({open}{written}{close})");
            let is_it = Parser::new_ext(&link, gfm_options()).any(|event| {
                matches!(event, Event::Start(Tag::Link { dest_url, .. }) if &*dest_url == want)
            });
            is_it
        };
        if !reads_as(url, dest_url) || !reads_as(path, dest_path) {
            return;
        }
        let place = range.start + sign.end..range.end;
        let heading = (!heading.is_empty() && reads_as(heading, dest_heading))
            .then(|| percent_decode_str(dest_heading).decode_utf8().ok())
            .flatten()
            .map(|heading| (place, heading.into_owned()));
        urls.push(WrittenUrl { path: range.start..range.start + path.len(), target, heading });
    };

    let parts = find_parts(body);
    for link in parts.file_links.iter().chain(&parts.images).chain(&parts.own_links) {
        if let Some(text_end) = link.text_end {
            if let Some(at) = body[text_end..link.range.end].find("](") {
                add(text_end + at + 2, &link.dest_url);
            }
        }
    }
    if !body.contains("]:") {
        return urls;
    }
    let source = Source::new(body);
    let events = Parser::new_ext(source.text(), gfm_options()).into_offset_iter();
    for (_, def) in events.reference_definitions().iter() {
        // `[label]: url`
        let mut escaped = false;
        let label_end = body[def.span.clone()].find(|c| {
            let is_end = c == ']' && !escaped;
            escaped = c == '\\' && !escaped;
            is_end
        });
        if let Some(at) = label_end {
            add(def.span.start + at + 2, &def.dest);
        }
    }
    urls
}

/// Where the URL is in `body`, after the `(` or `:` that ends at `start`.
fn written_url(body: &str, start: usize) -> Option<Range<usize>> {
    let rest = body.get(start..)?;
    let start = start + (rest.len() - rest.trim_start().len());
    let in_brackets = body[start..].starts_with('<');
    let start = start + usize::from(in_brackets);
    let mut depth = 0;
    let mut escaped = false;
    let len = body[start..].find(|c: char| {
        if std::mem::take(&mut escaped) {
            return false;
        }
        match c {
            '\\' => escaped = true,
            '\n' => return true,
            '>' if in_brackets => return true,
            _ if in_brackets => {}
            '(' => depth += 1,
            ')' if depth == 0 => return true,
            ')' => depth -= 1,
            c => return c.is_ascii_whitespace(),
        }
        false
    });
    Some(start..start + len.unwrap_or(body.len() - start))
}

/// The file that a Markdown link leads to: decoded, without a heading. None for web
/// and mail addresses, and for links within the note.
fn file_target(link_type: LinkType, dest_url: &str) -> Option<String> {
    if link_type == LinkType::Email || is_web_address(dest_url) {
        return None;
    }
    let path = dest_url.split('#').next().filter(|path| !path.is_empty())?;
    Some(percent_decode_str(path).decode_utf8().ok()?.into_owned())
}

/// `path` as it is written in a Markdown link. Only what would mean something else
/// there is encoded; within `<` and `>` that is less.
fn encode_path(path: &str, in_brackets: bool) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        let encode = c.is_ascii_control() || "%#?:&<>|`\\".contains(c) || (" ()".contains(c) && !in_brackets);
        if encode {
            out.push_str(&format!("%{:02X}", c as u32));
        } else {
            out.push(c);
        }
    }
    out
}

/// Walk `body`, calling `on_text` with each run of text that can hold wikilinks
/// and tags, and passing the rest (see [`Parts::literal`]) through verbatim.
/// Returns the rebuilt string (`on_text`'s outputs spliced back in).
fn scan_text<F: FnMut(&str) -> String>(body: &str, on_text: F) -> String {
    map_text(body, &find_parts(body).literal, on_text)
}

/// [`scan_text`], where the literal parts are already known.
fn map_text<F: FnMut(&str) -> String>(
    body: &str,
    literal: &[Range<usize>],
    mut on_text: F,
) -> String {
    let mut out = String::with_capacity(body.len());
    let mut pos = 0;
    for range in literal {
        if range.start > pos {
            out.push_str(&on_text(&body[pos..range.start]));
        }
        // Ranges can nest (HTML inside a link): emit only what is still ahead.
        if range.end > pos {
            out.push_str(&body[pos.max(range.start)..range.end]);
            pos = range.end;
        }
    }
    if pos < body.len() {
        out.push_str(&on_text(&body[pos..]));
    }
    out
}

/// What the Markdown parser finds in a note's body, so that this always agrees with
/// what gets rendered.
struct Parts {
    /// Where `[[..]]` and `#..` mean nothing special: code, formulas, Markdown links
    /// (`[x](#heading)`), their definitions, and HTML tags. Sorted by their start.
    literal: Vec<Range<usize>>,
    /// The Markdown links to files.
    file_links: Vec<FileLink>,
    /// The images from files (`![x](y.png)`).
    images: Vec<FileLink>,
    /// The Markdown links to headings of the same note, with an empty target.
    own_links: Vec<FileLink>,
}

struct FileLink {
    range: Range<usize>,
    /// See [`file_target`].
    target: String,
    dest_url: String,
    /// Where the text shown ends, if the URL is written after it.
    text_end: Option<usize>,
}

fn find_parts(body: &str) -> Parts {
    let source = Source::new(body);
    let events = Parser::new_ext(source.text(), gfm_options()).into_offset_iter();
    let mut ranges: Vec<Range<usize>> =
        events.reference_definitions().iter().map(|(_, def)| def.span.clone()).collect();
    let mut file_links: Vec<FileLink> = Vec::new();
    let mut images: Vec<FileLink> = Vec::new();
    let mut own_links: Vec<FileLink> = Vec::new();

    for (event, range) in events {
        let event = source.restore(event, &range);
        // What is within the last link or image moves the end of its text.
        for last in [file_links.last_mut(), images.last_mut(), own_links.last_mut()].into_iter().flatten() {
            if let FileLink { range: link, text_end: Some(end), .. } = last {
                if range.start > link.start && range.end < link.end {
                    *end = range.end.max(*end);
                }
            }
        }
        if let Event::Start(Tag::Image { link_type: LinkType::Inline, dest_url, .. }) = &event {
            if let Some(outer) = images.last_mut().filter(|outer| range.end < outer.range.end) {
                outer.text_end = None; // an image in the text of an image: too much to follow
            }
            let is_embed = WIKILINK_RE.find(&body[range.clone()]).is_some_and(|m| m.start() == 1);
            if let Some(target) = file_target(LinkType::Inline, dest_url).filter(|_| !is_embed) {
                images.push(FileLink {
                    target,
                    dest_url: dest_url.to_string(),
                    text_end: Some(range.start + 2),
                    range: range.clone(),
                });
            }
        }
        if let Event::Start(Tag::Link { link_type, dest_url, .. }) = &event {
            let is_wikilink = match link_type {
                LinkType::Shortcut => {
                    body[..range.start].ends_with('[') && body[range.end..].starts_with(']')
                }
                _ => WIKILINK_RE.find(&body[range.clone()]).is_some_and(|m| m.start() == 0),
            };
            let is_own = dest_url.starts_with('#');
            let target = if is_own { Some(String::new()) } else { file_target(*link_type, dest_url) };
            if let Some(target) = target.filter(|_| !is_wikilink) {
                let links = if is_own { &mut own_links } else { &mut file_links };
                links.push(FileLink {
                    target,
                    dest_url: dest_url.to_string(),
                    text_end: (*link_type == LinkType::Inline).then_some(range.start + 1),
                    range: range.clone(),
                });
            }
        }
        match event {
            Event::Start(Tag::CodeBlock(_))
            | Event::Code(_)
            | Event::InlineHtml(_)
            | Event::InlineMath(_)
            | Event::DisplayMath(_) => ranges.push(range),
            Event::Start(Tag::Link { link_type, .. } | Tag::Image { link_type, .. }) => {
                // `[[Note]](1893)` is a wikilink with something in brackets after
                // it, and `[[Note]]` stays one even where `[Note]` is defined.
                let is_wikilink = link_type == LinkType::Shortcut
                    || WIKILINK_RE.find(&body[range.clone()]).is_some_and(|m| m.start() == 0);
                if !is_wikilink {
                    ranges.push(range);
                }
            }
            Event::Start(Tag::HtmlBlock) => {
                let block = &body[range.clone()];
                if HTML_RAW_RE.is_match(block) {
                    ranges.push(range);
                } else {
                    // Text between the tags can still hold links and tags.
                    ranges.extend(
                        HTML_TAG_RE
                            .find_iter(block)
                            .map(|m| range.start + m.start()..range.start + m.end()),
                    );
                }
            }
            _ => {}
        }
    }
    ranges.sort_by_key(|range| range.start);
    Parts { literal: ranges, file_links, images, own_links }
}

/// Transform one chunk of text: replace wikilinks/tags with inline HTML,
/// leaving the rest as raw Markdown for pulldown-cmark to handle.
fn transform_chunk(
    chunk: &str,
    resolve: &impl Fn(&str) -> Option<String>,
    links: &mut Vec<ResolvedLink>,
    seen_links: &mut BTreeSet<String>,
    tags: &mut BTreeSet<String>,
) -> String {
    let mut out = String::with_capacity(chunk.len());
    let mut last = 0;
    for caps in WIKILINK_RE.captures_iter(chunk) {
        let m = caps.get(0).expect("group 0");
        out.push_str(&transform_tags(&chunk[last..m.start()], tags)); // tags in the gap
        if chunk[..m.start()].ends_with('!') {
            out.pop(); // a note that is embedded is shown as a link
        }
        match image_embed(chunk, &caps) {
            Some((target, label)) => out.push_str(&image_html(&target, &label)),
            None => out.push_str(&wikilink_html(&caps[1], resolve, links, seen_links)),
        }
        last = m.end();
    }
    out.push_str(&transform_tags(&chunk[last..], tags));
    out
}

/// The file and the label of `![[picture.png|label]]`, if that is what this
/// wikilink in `chunk` is. Notes embedded this way are shown as links.
fn image_embed(chunk: &str, link: &regex::Captures) -> Option<(String, String)> {
    let start = link.get(0)?.start();
    let Wikilink { target, label, .. } = clean_wikilink(&link[1]);
    let is_image = chunk[..start].ends_with('!') && media_type(Path::new(&target)).is_some();
    is_image.then_some((target, label))
}

/// Build an `<img>` for an embedded picture. In Obsidian, a label like `300` or
/// `300x200` is its size.
fn image_html(target: &str, label: &str) -> String {
    let (width, height) = label.split_once('x').unwrap_or((label, ""));
    let is_number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let details = if is_number(width) && (height.is_empty() || is_number(height)) {
        let height = if height.is_empty() { String::new() } else { format!(" height=\"{height}\"") };
        format!(" width=\"{width}\"{height}")
    } else {
        format!(" alt=\"{}\"", escape_text(label))
    };
    // Within a span, or a picture alone on a line would start a block of HTML, and
    // the lines after it would not be read as Markdown.
    format!("<span><img src=\"{}\"{details}></span>", escape_text(&target.replace('%', "%25")))
}

/// Make plain web addresses in `text` links (`<https://…>`), without the punctuation of
/// the sentence they are in.
fn link_addresses(text: &str) -> Cow<'_, str> {
    const PUNCTUATION: [char; 12] = ['?', '!', '.', ',', ':', ';', '*', '_', '~', '=', '\'', '"'];
    ADDRESS_RE.replace_all(text, |caps: &regex::Captures| {
        let mut url = &caps[2];
        loop {
            let mut end = url.trim_end_matches(PUNCTUATION);
            if end.matches(')').count() > end.matches('(').count() {
                end = end.strip_suffix(')').unwrap_or(end);
            }
            if end.len() == url.len() {
                break;
            }
            url = end;
        }
        format!("{}<{url}>{}", &caps[1], &caps[2][url.len()..])
    })
}

/// Replace `#tag` occurrences with chip spans, and plain web addresses with links; leave
/// other text as raw Markdown.
fn transform_tags(text: &str, tags: &mut BTreeSet<String>) -> String {
    let text = &*link_addresses(text);
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    for caps in TAG_RE.captures_iter(text) {
        let whole = caps.get(0).expect("group 0");
        let boundary = caps.get(1).expect("group 1").as_str();
        let tag_with_hash = caps.get(2).expect("group 2").as_str();
        let name = &tag_with_hash[1..];

        out.push_str(&text[last..whole.start()]);
        out.push_str(boundary);
        if is_valid_tag(name) {
            tags.insert(name.to_string());
            out.push_str(&format!(
                "<span class=\"tag\" data-tag=\"{}\">{}</span>",
                escape_text(name),
                escape_text(tag_with_hash),
            ));
        } else {
            out.push_str(tag_with_hash);
        }
        last = whole.end();
    }
    out.push_str(&text[last..]);
    out
}

/// Build an `<a>` for a wikilink, recording its resolution.
fn wikilink_html(
    inner: &str,
    resolve: &impl Fn(&str) -> Option<String>,
    links: &mut Vec<ResolvedLink>,
    seen_links: &mut BTreeSet<String>,
) -> String {
    let Wikilink { target, place, label } = clean_wikilink(inner);
    if target.is_empty() {
        if !place.is_empty() {
            return format!("{}{}</a>", note_anchor("", None, &place, ""), escape_text(&label));
        }
        // Leads nowhere — show literally, wrapped so pulldown-cmark doesn't try to
        // re-parse the brackets.
        return format!("<span>{}</span>", escape_text(&format!("[[{inner}]]")));
    }

    let path = resolve(&target);
    if seen_links.insert(target.clone()) {
        links.push(ResolvedLink {
            target: target.clone(),
            path: path.clone(),
        });
    }

    format!("{}{}</a>", note_anchor(&target, path.as_deref(), &place, ""), escape_text(&label))
}

/// The start of an `<a>` to the note at `path`, or to one that doesn't exist, or
/// (without a `target`) to a place in the same note.
fn note_anchor(target: &str, path: Option<&str>, place: &str, title: &str) -> String {
    let is_missing = path.is_none() && !target.is_empty();
    let mut out = format!("<a class=\"wikilink{}\"", if is_missing { " missing" } else { "" });
    let details =
        [("data-path", path.unwrap_or("")), ("data-target", target), ("data-place", place), ("title", title)];
    for (name, value) in details {
        if !value.is_empty() {
            out.push_str(&format!(" {name}=\"{}\"", escape_text(value)));
        }
    }
    out + ">"
}

/// The parts of a wikilink's inner text: `target#place|label`.
struct Wikilink {
    /// Empty for a place in the same note.
    target: String,
    /// A heading (or "chapter#heading"), or a `^block`. Empty for the whole note.
    place: String,
    /// The text to show.
    label: String,
}

fn clean_wikilink(inner: &str) -> Wikilink {
    // In a table the separator is written `\|`, or it would end the cell.
    let inner = inner.replace("\\|", "|");
    let (link_part, alias) = match inner.split_once('|') {
        Some((l, a)) => (l, Some(a.trim())),
        None => (inner.as_str(), None),
    };
    let (target, place) = link_part.split_at(link_part.find(['#', '^']).unwrap_or(link_part.len()));
    let target = target.trim().replace('\\', "/");
    let place = place.strip_prefix('#').unwrap_or(place).trim();
    let own_text = if target.is_empty() { place } else { link_part.trim() };
    Wikilink {
        label: alias.filter(|alias| !alias.is_empty()).unwrap_or(own_text).to_string(),
        place: place.to_string(),
        target,
    }
}

/// A tag must be non-empty and not purely numeric (so `#123` isn't a tag).
fn is_valid_tag(name: &str) -> bool {
    !name.is_empty() && name.chars().any(|c| !c.is_ascii_digit())
}

/// Merge frontmatter `tags`/`tag` (string or list) into `tags`.
fn collect_frontmatter_tags(value: &serde_json::Value, tags: &mut BTreeSet<String>) {
    match value {
        serde_json::Value::String(s) => {
            for part in s.split([',', ' ']) {
                let t = part.trim().trim_start_matches('#');
                if is_valid_tag(t) {
                    tags.insert(t.to_string());
                }
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                if let Some(s) = item.as_str() {
                    let t = s.trim().trim_start_matches('#');
                    if is_valid_tag(t) {
                        tags.insert(t.to_string());
                    }
                }
            }
        }
        _ => {}
    }
}

/// Escape text that goes into the Markdown source as HTML, so that neither reads
/// anything in it as markup (`[[__init__]]` is a name, not bold text).
fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' | '<' | '>' | '"' | '*' | '_' | '`' | '~' | '|' | '[' | ']' | '\\' | '$' => {
                out.push_str(&format!("&#{};", c as u32));
            }
            _ => out.push(c),
        }
    }
    out
}

/// The readable text of a piece of raw HTML: tags and comments dropped.
pub fn html_text(html: &str) -> String {
    static TEXT_ONLY: LazyLock<Builder<'static>> = LazyLock::new(|| {
        let mut builder = Builder::empty();
        builder.clean_content_tags(["script", "style"].into());
        builder
    });
    // `clean` escapes what is left; nothing else comes out as an entity.
    TEXT_ONLY
        .clean(html)
        .to_string()
        .replace("&nbsp;", "\u{a0}")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
}

/// Run generated HTML through a configured `ammonia` cleaner.
///
/// Beyond ammonia's safe defaults we permit:
/// - `input` (`type`/`checked`/`disabled`/`data-task` only) for GFM task-list
///   checkboxes.
/// - `class` on code/pre/span (syntax highlighting, tag/mermaid hints).
/// - `class` + `data-path`/`data-target`/`data-place` on `a`, and `data-tag` on `span`, so
///   the frontend can wire wikilink/tag clicks. These carry no script capability.
/// - the classes that tell a footnote from a link to it.
/// - the boxes that `render` makes of callouts, and how the cells of a table are aligned.
/// - `data-lines` on the elements that `render` puts it on.
fn sanitize(raw_html: &str) -> String {
    static CLEANER: LazyLock<Builder<'static>> = LazyLock::new(|| {
        let mut builder = Builder::default();
        builder.add_tags(["input"]);
        builder.add_tag_attributes("input", ["type", "checked", "disabled", "data-task"]);
        builder.add_tag_attributes("code", ["class"]);
        builder.add_tag_attributes("pre", ["class"]);
        builder.add_tag_attributes("span", ["class", "data-tag"]);
        builder.add_tag_attributes("a", ["class", "data-path", "data-target", "data-place"]);
        for tag in ["p", "li", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "summary"] {
            builder.add_tag_attributes(tag, ["data-lines"]);
        }
        for tag in ["div", "details"] {
            builder.add_tag_attributes(tag, ["data-callout", "open"]);
            builder.add_allowed_classes(tag, ["callout"]);
        }
        for tag in ["p", "summary"] {
            builder.add_allowed_classes(tag, ["callout-title"]);
        }
        for tag in ["th", "td"] {
            builder.add_tag_attributes(tag, ["style"]);
        }
        builder.filter_style_properties(["text-align"].into());
        builder.add_allowed_classes("sup", ["footnote-reference", "footnote-definition-label"]);
        builder
    });
    CLEANER.clean(raw_html).to_string()
}

/// Return the body of `content` with any leading YAML frontmatter removed.
pub fn body_without_frontmatter(content: &str) -> &str {
    split_frontmatter(content).1
}

/// Parse a leading `---` YAML frontmatter block. Returns
/// `(value, parse_error, body)`. On a malformed block, `value` is `None`,
/// `parse_error` is `Some`, and the whole original input is the body.
fn parse_frontmatter(content: &str) -> (Option<serde_json::Value>, Option<String>, &str) {
    let (raw, body) = split_frontmatter(content);
    match raw {
        Some(raw) if !raw.trim().is_empty() => {
            match serde_yaml::from_str::<serde_json::Value>(raw) {
                Ok(value) => (Some(value), None, body),
                Err(e) => (None, Some(e.to_string()), body),
            }
        }
        _ => (None, None, body),
    }
}

/// Split a leading `---` frontmatter fence from the body. See module docs.
pub fn split_frontmatter(content: &str) -> (Option<&str>, &str) {
    // Some Windows editors put an invisible byte-order mark at the very start.
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let after_open = content
        .strip_prefix("---\n")
        .or_else(|| content.strip_prefix("---\r\n"));
    let Some(after_open) = after_open else {
        return (None, content);
    };

    let mut offset = 0;
    for line in after_open.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\n', '\r']);
        if trimmed == "---" || trimmed == "..." {
            let yaml = &after_open[..offset];
            let body = &after_open[offset + line.len()..];
            return (Some(yaml), body);
        }
        offset += line.len();
    }
    (None, content)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// For notes without Markdown links to others.
    fn render(content: &str, resolve: impl Fn(&str) -> Option<String>) -> RenderedNote {
        super::render(content, resolve, |_| None)
    }

    #[test]
    fn callouts_are_boxes_with_a_title() {
        let html = |md: &str| render(md, |_| None).html.replace('\n', "");
        assert_eq!(
            html("> [!Note] My *title* [[x]]\n> text\n> more\n>\n> - a\n\nend"),
            format!(
                "<div class=\"callout\" data-callout=\"note\"><p class=\"callout-title\" data-lines=\"0-1\">\
                 My <em>title</em> {}</p><p data-lines=\"1-3\">textmore</p>\
                 <ul><li data-lines=\"4\">a</li></ul></div><p data-lines=\"6-7\">end</p>",
                html("[[x]]").replace("<p data-lines=\"0-1\">", "").replace("</p>", "")
            )
        );
        // Without a title, folded, and one in another.
        assert!(html("> [!my-tip]").contains("data-lines=\"0-1\">My tip</p></div>"));
        assert_eq!(
            html("> [!tip]- T\n> x\n> > [!bug]+\n> > y"),
            "<details class=\"callout\" data-callout=\"tip\"><summary class=\"callout-title\" data-lines=\"0-1\">\
             T</summary><p data-lines=\"1-2\">x</p>\
             <details class=\"callout\" data-callout=\"bug\" open=\"\"><summary class=\"callout-title\" data-lines=\"2-3\">\
             Bug</summary><p data-lines=\"3-4\">y</p></details></details>"
        );
        for quote in ["> [!note", "> a [!note] b", "> [note] a", "> - [!note]", "[!note] a"] {
            assert!(!html(quote).contains("callout"), "{quote}");
        }
        // Tasks in one are found where they are.
        assert_eq!(toggle_task("> [!todo] T\n> - [ ] a", 0).unwrap(), "> [!todo] T\n> - [x] a");
        assert!(!html("<div class=\"callout x\" onclick=\"a()\" style=\"position:fixed\">b</div>").contains(['x', 'y']));
    }

    #[test]
    fn cells_are_aligned_and_properties_in_order() {
        let html = render("| a | b | c |\n|:-:|--:|---|\n| 1 | 2 | 3 |", |_| None).html;
        for cell in ["<th style=\"text-align: center\">a</th>", "<td style=\"text-align: right\">2</td>", "<td>3</td>"] {
            assert!(html.replace("text-align:", "text-align: ").replace(":  ", ": ").contains(cell), "{html}");
        }
        assert!(!render("<p style=\"text-align:right\">a</p>", |_| None).html.contains("style"));
        assert!(!render("<table><tr><td style=\"position:fixed\">a</td></tr></table>", |_| None).html.contains("fixed"));

        let note = render("---\nz: 1\na: 2\nm: [y, x]\n---\n", |_| None);
        assert_eq!(note.frontmatter.unwrap().to_string(), "{\"z\":1,\"a\":2,\"m\":[\"y\",\"x\"]}");
    }

    #[test]
    fn highlights_and_plain_addresses() {
        let body = |md: &str| {
            let html = render(md, |_| None).html;
            let html = html.trim().strip_prefix("<p data-lines=\"0-1\">").unwrap_or(&html).to_string();
            html.strip_suffix("</p>").unwrap_or(&html).to_string()
        };
        assert_eq!(body("a ==b *c*== d"), "a <mark>b <em>c</em></mark> d");
        assert_eq!(body("==[[x]]== `==y==`"), format!("<mark>{}</mark> <code>==y==</code>", body("[[x]]")));
        for plain in ["a == b == c", "a === b", "===a===", "a ==b", "**a ==b** c=="] {
            assert!(!body(plain).contains("mark"), "{plain}");
        }
        assert!(body("    ==a==").contains("==a=="));
        assert!(body("| a |\n|--|\n|==b==|").contains("<td><mark>b</mark></td>"));

        let link = |url: &str| format!("<a href=\"{url}\" rel=\"noopener noreferrer\">{url}</a>");
        assert_eq!(body("(https://x.hr/a_b_c)."), format!("({}).", link("https://x.hr/a_b_c")));
        assert_eq!(body("https://x.hr/a_(b), c"), format!("{}, c", link("https://x.hr/a_(b)")));
        assert_eq!(body("`https://x.hr`"), "<code>https://x.hr</code>");
        assert!(body("[a](https://x.hr)").ends_with(">a</a>"));
    }

    #[test]
    fn formulas_are_left_for_the_webview_to_draw() {
        let html = render("Za $a<b$ i 5$ ili 10$.\n\n$$\na\n+ b\n$$\n", |_| None).html;
        assert!(html.contains("Za <span class=\"math math-inline\">a&lt;b</span> i 5$ ili 10$."), "{html}");
        assert!(html.contains("<span class=\"math math-display\">a\n+ b</span>"), "{html}");
        let table = render("| $a\\|b$ |\n|---|\n| $c$ |\n", |_| None).html;
        assert!(table.contains(">a|b</span>") && table.contains(">c</span>"), "{table}");
    }

    #[test]
    fn formulas_hold_no_links_or_tags() {
        let found = extract("$[[A]] #b$ [[C]] #d\n\n$$\n[[E]]\n- #f\n$$\n\n5$ [[G]] i 6$ #h");
        assert_eq!((found.links, found.tags), (vec!["C".to_string(), "G".into()], vec!["d".to_string(), "h".into()]));
        assert_eq!(label_wikilinks("$[[A]]$ [[B]]"), "$[[A]]$ B");
        // A name can have the sign in it.
        assert_eq!(extract("[[N#A $x$|b]] [[$A]] [[$B$]]").links, ["N", "$A", "$B$"]);
        let html = render("[[$A]] i [[$B]] $x$", |_| None).html;
        assert!(html.contains("$A</a> i <a") && html.contains("$B</a> <span class=\"math math-inline\">x<"), "{html}");
        let tasks = "$$\n- [ ] a\n$$\n\n- [ ] b";
        assert_eq!(toggle_task(tasks, 0).unwrap(), "$$\n- [ ] a\n$$\n\n- [x] b");
        assert_eq!(extract("Za $x$ vrijedi\n\n$$\ny\n$$\n\ntekst").excerpt, "Za x vrijedi tekst");
    }

    #[test]
    fn excerpt_is_the_text_without_markup() {
        for (content, want) in [
            ("---\ntags: [a]\n---\n# Naslov\n\nOvo je **važan** plan za [[pića/Čaj|čaj]] i [web](https://a.hr).\n", "Ovo je važan plan za čaj i web."),
            ("## Zadaci\n- [x] Prvi\n- [ ] Drugi\n    - `treći`\n", "Prvi Drugi treći"),
            ("> [!note] Napomena\n> Rok je ==petak==.\n", "Napomena Rok je petak."),
            ("```js\nkod()\n```\n![[slika.png]] ![opis](a.png) <b>tekst</b>\nkraj", "tekst kraj"),
            ("| Stavka | Cijena |\n|--|--|\n| Papir | 12 € |\n", "Stavka Cijena Papir 12 €"),
            ("# Samo naslov", ""),
            ("a == b, 1 < 2 &amp; #posao", "a == b, 1 < 2 & #posao"),
            ("", ""),
        ] {
            assert_eq!(extract(content).excerpt, want, "{content}");
        }
        let long = extract(&"čaj ".repeat(5000)).excerpt;
        assert!(long.chars().count() <= 161 && long.ends_with("čaj…"), "{long}");
    }

    #[test]
    fn finds_a_link_and_the_text_around_it() {
        let shown = |content: &str| {
            let link = find_link(content, |target| matches!(target, Target::Name("Čaj") | Target::File("Čaj.md")))?;
            Some((format!("{}[{}]{}", link.before, link.label, link.after), content[link.range].to_string()))
        };
        for (content, text, source) in [
            ("---\na: 1\n---\nuvod [[Kava]]\r\nSve je u **[[Čaj]]**, *kažu*.\r\nkraj", "Sve je u [Čaj], kažu.", "[[Čaj]]"),
            ("- [ ] piti [[Čaj#Vrste|zeleni]] sad", "piti [zeleni] sad", "[[Čaj#Vrste|zeleni]]"),
            ("a\n    - ovdje [čaj](%C4%8Caj.md)", "ovdje [čaj]", "[čaj](%C4%8Caj.md)"),
            ("## O [[Čaj]]", "O [Čaj]", "[[Čaj]]"),
            ("x ![[Čaj]] y", "x [Čaj] y", "[[Čaj]]"),
            ("| a | b |\n|--|--|\n| jedan | [[Čaj\\|dva]] |", "jedan [dva]", "[[Čaj\\|dva]]"),
            ("`[[Čaj]]` pa [[Čaj]]", "[[Čaj]] pa [Čaj]", "[[Čaj]]"),
            ("[prije](%C4%8Caj.md) i [[Čaj]]", "[prije] i Čaj", "[prije](%C4%8Caj.md)"),
        ] {
            let (got, at) = shown(content).unwrap_or_else(|| panic!("not found: {content}"));
            assert_eq!((got.as_str(), at.as_str()), (text, source), "{content}");
        }
        assert_eq!(shown("`[[Čaj]]` [[Kava]]"), None);
    }

    #[test]
    fn markdown_links_lead_to_notes() {
        let follow = |target: &str| {
            let is_note = target.ends_with(".md");
            is_note.then(|| ResolvedLink {
                target: target.to_string(),
                path: (!target.contains("nema")).then(|| format!("x/{target}")),
            })
        };
        let html = |md: &str| super::render(md, no_resolve, follow).html;
        let out = html("[**Moj** `čaj`](Zeleni%20%C4%8Daj.md#kako \"Ovo & ono\") i [nema](<ne ma/nema.md>), [r][1]\n\n[1]: r.md");
        assert!(out.contains("data-path=\"x/Zeleni čaj.md\"") && out.contains("title=\"Ovo &amp; ono\""), "{out}");
        assert!(out.contains("><strong>Moj</strong> <code>čaj</code></a> i <a class=\"wikilink missing\""), "{out}");
        assert!(out.contains("data-target=\"ne ma/nema.md\"") && out.contains("data-path=\"x/r.md\""), "{out}");
        assert_eq!(out.matches("</a>").count(), 3);
        // Everything else is a link as before.
        for md in ["[a](https://x.hr/a.md)", "[a](//x.hr/a.md)", "[a](mailto:a@b.md)", "<a@b.md>", "[a](#b.md)", "[a](b.pdf)"] {
            let out = html(md);
            assert!(!out.contains("wikilink") && out.contains("href="), "{md}: {out}");
        }
        assert!(html("[![a.md](b.png)](c.md)").contains("data-path=\"x/c.md\""));
        assert!(!html("`[a](b.md)`").contains("wikilink"));
        assert!(!html("[a](%22onclick=%22alert(1).md)").contains("\"onclick"));
    }

    #[test]
    fn html_says_which_lines_it_is_from() {
        let lines = |md: &str| -> Vec<String> {
            let html = render(md, no_resolve).html;
            let found = html.split('<').filter_map(|tag| {
                let (tag, rest) = tag.split_once(" data-lines=\"")?;
                Some(format!("{tag} {}", rest.split('"').next()?))
            });
            found.collect()
        };
        let md = "# A\n\nb [[x|y]] #t\n![[c.png]]\nd\n\n- e\n- f\n  - g\n\n> h\n> i\n\n1. j\n\n   k\n\nl\n===\n\nm\n\n```a&b c\nn\n\n```\n\n    o\n\n```\np";
        let want = [
            "h1 0-1", "p 2-5", "li 6", "li 7", "li 8", "p 10-12", "li 13", "p 13-14", "p 15-16", "h1 17-19", "p 20-21",
            "pre 22-26", "pre 27-28", "pre 29-31",
        ];
        assert_eq!(lines(md), want);
        assert_eq!(lines(&md.replace('\n', "\r\n")), want);
        assert_eq!(render(md, no_resolve).lines, 31);
        // Counted from the start of the file.
        assert_eq!(lines("\u{feff}---\ntitle: x\n---\n\na\n"), ["p 4-5"]);
        assert_eq!(render("", no_resolve).lines, 1);
        // Otherwise, the HTML is as the parser would write it.
        let mut plain = String::new();
        html::push_html(&mut plain, Parser::new_ext(md, gfm_options()));
        let plain = sanitize(&plain).replace("[[x|y]]", "").replace("#t", "").replace("![[c.png]]", "");
        let ours = Regex::new(r#" data-lines="[^"]*"|<span.*?</span>|<a .*?</a>"#).unwrap();
        let html = render(md, no_resolve).html;
        assert_eq!(ours.replace_all(&html, "").replace("\n<", "<"), plain.replace("\n<", "<"));
    }

    #[test]
    fn links_say_where_in_the_note_they_lead() {
        let follow = |target: &str| Some(ResolvedLink { target: target.to_string(), path: Some(target.to_string()) });
        let html = |md: &str| super::render(md, |_| Some("N.md".into()), follow).html;
        for (md, place, label) in [
            ("[[N#Kako se kuha?]]", "Kako se kuha?", "N#Kako se kuha?"),
            ("[[N#A#B|x]]", "A#B", "x"),
            ("[[N#^blok]]", "^blok", "N#^blok"),
            ("[[N^blok|x]]", "^blok", "x"),
            ("[[#A *b* c]]", "A *b* c", "A *b* c"),
            ("[[#A|x]]", "A", "x"),
            ("[x](N.md#a%20%C4%8D)", "a č", "x"),
        ] {
            let out = html(md);
            assert!(out.contains(&format!("data-place=\"{place}\"")) && out.contains(&format!(">{label}</a>")), "{md}: {out}");
            assert_eq!(out.contains("data-path=\"N.md\""), !md.starts_with("[[#"), "{md}: {out}");
            assert!(!out.contains("missing"), "{md}: {out}");
        }
        assert!(!html("[[N]] [x](N.md) [[N#]]").contains("data-place"));
        assert!(html("[[#]]").contains("[[#]]"));
        assert!(html("[x](#a%20b)").contains("href=\"#a%20b\""));
        assert_eq!(label_wikilinks("[[#A]] [[N#A]]"), "A N#A");
        assert!(extract("[[#A]]").links.is_empty());

        let out = html("a[^x]\n\n[^x]: b\n");
        assert!(out.contains("<sup class=\"footnote-reference\"><a href=\"#x\""), "{out}");
        assert!(out.contains("<sup class=\"footnote-definition-label\">1</sup>"), "{out}");
        assert!(!html("<sup class=\"toolbar\">a</sup>").contains("toolbar"));
    }

    #[test]
    fn retargeting_changes_nothing_but_the_targets() {
        const PARTS: &[&str] = &[
            "[", "]", "(", ")", "](", "[x](", "<", ">", "a.md", "š%20b.md#h", "c d.md", "\\(", "\\]", "\\", "`", "``", "!",
            "![i](j.png)", "[[W]]", "[[W|", "|", "\n", "\n\n", "\r\n", "\n> ", "\n- ", "\n1. ", "    ", " ", "*", "**", "_", "~~",
            "&amp;", "&#35;", "&#40;", " \"t\"", " 't)'", "\n\n[x]: ", "[x]", "[x][]", "[y][x]", "\n[a\\]b]: <", "<b>", "</b>",
            "<!--", "-->", "\n| a | b |\n|---|---|\n| ", " | ", "\n```\n", "<https://x.hr>", "<a@b.md>", "#tag", "[^1]", "\n[^1]: ",
            "https://x.hr", "\n---\n", "\n# ", "[k](l.md)", "[**m**](<n o.md> \"p\")", "š", "\t",
        ];
        let mut seed = 2026u64;
        let mut random = |n: usize| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            (seed >> 33) as usize % n
        };
        let new = |target: &str| format!("x: ({}%).md", target.replace('\\', "/"));
        let link = |target: String| Some(ResolvedLink { path: Some(target.clone()), target });
        let (mut changed, mut left, mut images) = (0, 0, 0);
        for _ in 0..6_000 {
            let md: String = (0..2 + random(16)).map(|_| PARTS[random(PARTS.len())]).collect();
            if md.contains("![") && md.contains("]:") {
                continue; // an image and a link can share a definition
            }
            let found = extract(&md);
            let Some(updated) = retarget_links(&md, |target| match target {
                Target::File(file) => Some(new(file)),
                Target::Name(_) => None,
            }) else {
                left += usize::from(!found.file_links.is_empty());
                continue;
            };
            let after = extract(&updated);
            let want: Vec<String> = found.file_links.iter().map(|target| new(target)).collect();
            if after.file_links != want {
                left += 1;
                continue;
            }
            changed += 1;
            assert_eq!((&after.links, &after.tags), (&found.links, &found.tags), "{md:?} → {updated:?}");
            let before = super::render(&md, no_resolve, |target| link(new(target))).html;
            let after = super::render(&updated, no_resolve, |target| link(target.to_string())).html;
            let src = Regex::new("src=\"([^\"]*)\"").unwrap();
            assert_eq!(src.replace_all(&before, ""), src.replace_all(&after, ""), "{md:?} → {updated:?}");
            for (before, after) in src.captures_iter(&before).zip(src.captures_iter(&after)) {
                let file = |src: &str| file_target(LinkType::Inline, &src.replace("&amp;", "&"));
                images += usize::from(before[1] != after[1]);
                if before[1] != after[1] {
                    assert_eq!(file(&after[1]), file(&before[1]).map(|src| new(&src)), "{md:?} → {updated:?}");
                }
            }
        }
        // Some places can't be told for sure, and are left as they were.
        assert!(changed > 1000 && images > 300 && left < 5, "changed {changed} ({images} images), left {left}");
    }

    #[test]
    fn extracts_markdown_links() {
        let md = "[a](a%20b.md#c) [b](https://x.hr/b.md) <c@d.md> [[W]](1893) [[V]](v.md) `[x](x.md)`\n[d][e] [f]\n\n\
                  [[f]] [see [[Q]]](q.md)\n\n[e]: <e e.md>\n[f]: f.md\n[unused]: u.md";
        let found = extract(md);
        assert_eq!(found.file_links, ["a b.md", "e e.md", "f.md", "q.md"]);
        assert_eq!(found.links, ["W", "V", "f"]);
    }

    #[test]
    fn retargets_markdown_links() {
        let retarget = |md: &str, new: &str| {
            retarget_links(md, |target| match target {
                Target::File("Čaj (1).md") => Some(new.to_string()),
                _ => None,
            })
        };
        for (md, want) in [
            ("a [x](Čaj%20(1).md) b", "a [x](N%20%231.md) b"),
            ("[x](Čaj%20\\(1\\).md#a(b) \"t\")", "[x](N%20%231.md#a(b) \"t\")"),
            ("[x]( <Čaj (1).md#a b> 't')", "[x]( <N %231.md#a b> 't')"),
            ("[x](%C4%8Caj%20&#40;1).md)", ""), // the brackets don't match: no link
            ("[x](Čaj%20&#40;1&#41;.md#h)", "[x](N%20%231.md#h)"),
            ("[\\]( `](`](Čaj%20(1).md)", "[\\]( `](`](N%20%231.md)"),
            ("[](Čaj%20(1).md)", "[](N%20%231.md)"),
            ("[x](Čaj%20(1).md&#35;h)", "[x](N%20%231.md&#35;h)"),
            ("[x](Čaj%20(1).md&num;h)", ""), // left as it is
            ("[![](Čaj%20(1).md)](Čaj%20(1).md)", "[![](N%20%231.md)](N%20%231.md)"),
            ("![a `](` b](Čaj%20(1).md \"t\") ![[Čaj (1).md]](Čaj%20(1).md)", "![a `](` b](N%20%231.md \"t\") ![[Čaj (1).md]](Čaj%20(1).md)"),
            ("![a ![b](Čaj%20(1).md)](Čaj%20(1).md)", "![a ![b](N%20%231.md)](Čaj%20(1).md)"),
            ("> [x](\n> Čaj%20(1).md)", ""), // left as it is
            ("| a |\n|---|\n| [x](Čaj%20(1).md) |", "| a |\n|---|\n| [x](N%20%231.md) |"),
            ("[x][r] [r]\n\n[r]: Čaj%20(1).md#z 'T'\r\n[a\\]: b]: <Čaj (1).md>", "[x][r] [r]\n\n[r]: N%20%231.md#z 'T'\r\n[a\\]: b]: <N %231.md>"),
            ("---\na: [x](Čaj%20(1).md)\n---\n`[x](Čaj%20(1).md)` [x](Drugo.md)", ""),
            ("[x](Čaj%20(1).md) [[Čaj (1).md]] [y](Čaj%20(1).md)", "[x](N%20%231.md) [[Čaj (1).md]] [y](N%20%231.md)"),
        ] {
            assert_eq!(retarget(md, "N #1.md").as_deref().unwrap_or(""), want, "{md}");
        }
        // Any name comes back out as it went in.
        for new in ["a%20b.md", "a&amp;b.md", "š (č.md", "a) b.md", "../x: y?.md", "a`b|c<d>.md", "[a](b).md", " a\t.md"] {
            for md in ["[x](Čaj%20(1).md)", "[x](<Čaj (1).md>)", "[x]\n\n[x]: Čaj%20(1).md"] {
                assert_eq!(extract(&retarget(md, new).unwrap()).file_links, [new], "{md}");
            }
        }
    }

    fn no_resolve(_: &str) -> Option<String> {
        None
    }

    #[test]
    fn embedded_pictures_become_images() {
        let out = render("![[šuma 1.png]]\n**b** ![[a/b.JPG|300]] ![[c.svg|20x10]] ![[d.png|opis]]", no_resolve);
        for part in [
            "<img src=\"šuma 1.png\" alt=\"šuma 1.png\">",
            "<strong>b</strong>",
            "<img src=\"a/b.JPG\" width=\"300\">",
            "<img src=\"c.svg\" width=\"20\" height=\"10\">",
            "<img src=\"d.png\" alt=\"opis\">",
        ] {
            assert!(out.html.contains(part), "{part} not in {}", out.html);
        }
        assert!(!out.html.contains('!') && out.links.is_empty());
        assert!(render("![[100%.png]]", no_resolve).html.contains("src=\"100%25.png\""));
        // Only pictures: a note, a link to a picture, and code stay what they are.
        assert!(render("![[Note]] [[a.png]]", no_resolve).html.matches("wikilink").count() == 2);
        assert!(!render("![[Note]]", no_resolve).html.contains('!'), "a note is a link");
        assert!(render("`![[a.png]]`", no_resolve).html.contains("![[a.png]]"));
        assert!(!render("![[\"onerror=alert(1) x=\".png]]", no_resolve).html.contains("onerror=\"alert"));
    }

    #[test]
    fn renders_basic_gfm() {
        let out = render("# Title\n\n- [x] done\n- [ ] todo\n\n~~old~~ **bold**", no_resolve);
        assert!(out.html.contains(">Title</h1>"));
        assert!(out.html.contains("<del>old</del>"));
        assert!(out.html.contains("type=\"checkbox\""));
    }

    #[test]
    fn parses_frontmatter_and_body() {
        let out = render("---\ntitle: Hello\ntags:\n  - a\n---\n# Body", no_resolve);
        let fm = out.frontmatter.expect("frontmatter present");
        assert_eq!(fm["title"], "Hello");
        assert!(out.html.contains(">Body</h1>"));
        assert!(!out.html.contains("title:"));
    }

    #[test]
    fn malformed_frontmatter_reports_error_but_still_renders() {
        let out = render("---\ntitle: : :\n bad\n---\n# Still here", no_resolve);
        assert!(out.frontmatter.is_none());
        assert!(out.frontmatter_error.is_some());
        assert!(out.html.contains("Still here"));
    }

    #[test]
    fn sanitizes_dangerous_html() {
        let out = render("Hi <script>alert(1)</script> <img src=x onerror=alert(2)>", no_resolve);
        assert!(!out.html.contains("<script"));
        assert!(!out.html.contains("onerror"));
    }

    #[test]
    fn sanitizes_javascript_links() {
        let out = render("[click](javascript:alert(1))", no_resolve);
        assert!(!out.html.contains("javascript:"));
    }

    #[test]
    fn resolves_existing_and_missing_wikilinks() {
        let resolve = |t: &str| {
            if t.eq_ignore_ascii_case("Existing") {
                Some("notes/Existing.md".to_string())
            } else {
                None
            }
        };
        let out = render("See [[Existing]] and [[Ghost|the ghost]].", resolve);
        assert!(out
            .html
            .contains("<a class=\"wikilink\" data-path=\"notes/Existing.md\""));
        assert!(out.html.contains("class=\"wikilink missing\""));
        assert!(out.html.contains(">the ghost</a>"));
        assert_eq!(out.links.len(), 2);
    }

    #[test]
    fn renders_tags_but_not_headings_or_code() {
        let out = render("# Heading\n\nA #project/alpha tag.\n\n`#notatag`", no_resolve);
        assert!(out.html.contains(">Heading</h1>")); // heading, not a tag
        assert!(out.html.contains("data-tag=\"project/alpha\""));
        assert!(out.tags.contains(&"project/alpha".to_string()));
        assert!(!out.html.contains("data-tag=\"notatag\"")); // inline code untouched
    }

    #[test]
    fn ignores_numeric_tags() {
        let out = render("Issue #123 is open", no_resolve);
        assert!(out.tags.is_empty());
        assert!(!out.html.contains("data-tag"));
    }

    #[test]
    fn keeps_markdown_around_wikilinks() {
        // Emphasis adjacent to a wikilink must still render.
        let out = render("**bold** and [[Note]] text", |_| Some("Note.md".into()));
        assert!(out.html.contains("<strong>bold</strong>"));
        assert!(out.html.contains("class=\"wikilink\""));
    }

    #[test]
    fn extract_collects_links_and_tags() {
        let ex = extract("---\ntitle: T\ntags: [x, y]\n---\n[[A]] and [[B|alias]] #z");
        assert_eq!(ex.title.as_deref(), Some("T"));
        assert!(ex.links.contains(&"A".to_string()));
        assert!(ex.links.contains(&"B".to_string()));
        assert!(ex.tags.contains(&"x".to_string()));
        assert!(ex.tags.contains(&"z".to_string()));
    }

    #[test]
    fn wikilinks_in_code_are_ignored() {
        let ex = extract("```\n[[NotALink]]\n```\n[[RealLink]]");
        assert_eq!(ex.links, vec!["RealLink".to_string()]);
    }

    #[test]
    fn inline_code_wikilink_ignored() {
        let ex = extract("`[[NotALink]]` but [[Real]]");
        assert_eq!(ex.links, vec!["Real".to_string()]);
    }

    #[test]
    fn markdown_links_and_html_are_left_alone() {
        let md = "[jump](#section) [ref][r] <a href=\"x\" title=\"a #no b\">t</a>\n\n[r]: #anchor\n";
        let out = render(md, no_resolve);
        assert!(out.html.contains("<a href=\"#section\""), "{}", out.html);
        assert!(out.html.contains(">jump</a>"));
        assert!(out.html.contains("<a href=\"#anchor\""), "{}", out.html);
        assert!(out.tags.is_empty(), "{:?}", out.tags);
        assert!(extract(md).tags.is_empty());
    }

    #[test]
    fn code_is_what_the_parser_says_is_code() {
        // Indented code shows its text, not our HTML for links and tags.
        let out = render("para\n\n    [[Code]] #code\n\nafter #tag", no_resolve);
        assert!(out.html.contains("[[Code]] #code"), "{}", out.html);
        assert_eq!(out.tags, ["tag"]);
        assert!(out.links.is_empty());

        // A one-line ``` span is not an open fence.
        let ex = extract("```x```\n\n[[Link]] #tag\n\n```\n[[No]]\n```\n[[Last]]");
        assert_eq!(ex.links, ["Link", "Last"]);
        assert_eq!(ex.tags, ["tag"]);

        // A code span may run over a line break.
        assert!(extract("a `b\n[[No]]` c").links.is_empty());
    }

    #[test]
    fn wikilinks_next_to_markdown_syntax() {
        let links = |md: &str| extract(md).links;
        assert_eq!(links("[[Krleža]](1893)"), ["Krleža"]);
        assert_eq!(links("[[Note]]\n\n[Note]: https://example.com"), ["Note"]);
        assert_eq!(links("<details>\n[[Inside]]\n</details>"), ["Inside"]);
        assert!(links("<!-- [[Hidden]] -->").is_empty());

        // Characters that are Markdown syntax elsewhere are part of the name.
        let out = render("[[__init__]] and [[a*b|x*y*z]]", no_resolve);
        assert!(out.html.contains(">__init__</a>"), "{}", out.html);
        assert!(out.html.contains(">x*y*z</a>"), "{}", out.html);
        assert_eq!(out.links[1].target, "a*b");
    }

    #[test]
    fn wikilink_alias_in_a_table() {
        let md = "| a | b |\n|---|---|\n| [[Note\\|alias]] | x |";
        let out = render(md, |t| (t == "Note").then(|| "Note.md".into()));
        assert!(out.html.contains("data-path=\"Note.md\""), "{}", out.html);
        assert!(out.html.contains(">alias</a>"));
        assert_eq!(out.html.matches("<td>").count(), 2);
        assert_eq!(extract(md).links, ["Note"]);
    }

    #[test]
    fn byte_order_mark_does_not_hide_frontmatter() {
        let md = "\u{feff}---\ntitle: T\n---\n# Body\n\n- [ ] task";
        let out = render(md, no_resolve);
        assert_eq!(out.frontmatter.unwrap()["title"], "T");
        assert!(out.html.contains(">Body</h1>"));
        assert_eq!(toggle_task(md, 0).unwrap(), md.replace("[ ]", "[x]"));
        assert!(render("\u{feff}# Body", no_resolve).html.contains(">Body</h1>"));
    }

    #[test]
    fn labels_wikilinks_for_export() {
        assert_eq!(label_wikilinks("See [[a/Note|the note]], [[Other]]."), "See the note, Other.");
        assert_eq!(label_wikilinks("`[[code]]`"), "`[[code]]`");
        assert_eq!(
            label_wikilinks("![[x/a.png|300]] ![[Note]]"),
            "<span><img src=\"x/a.png\" width=\"300\"></span> Note"
        );
    }

    #[test]
    fn html_text_keeps_only_what_is_read() {
        assert_eq!(html_text("<b>a &amp; b</b><!-- c --> &lt;d&gt;<style>e{}</style>"), "a & b <d>");
    }

    #[test]
    fn toggles_task_by_index() {
        let md = "- [ ] a\n- [x] b\n- [ ] c";
        assert_eq!(toggle_task(md, 0).unwrap(), "- [x] a\n- [x] b\n- [ ] c");
        assert_eq!(toggle_task(md, 1).unwrap(), "- [ ] a\n- [ ] b\n- [ ] c");
        assert_eq!(toggle_task(md, 2).unwrap(), "- [ ] a\n- [x] b\n- [x] c");
        assert!(toggle_task(md, 3).is_none()); // out of range
    }

    #[test]
    fn task_index_skips_fenced_code() {
        // The `- [ ]` inside the fence isn't rendered as a checkbox, so index 1
        // must refer to "second", not the fenced line.
        let md = "- [ ] real\n\n```\n- [ ] fake\n```\n\n- [ ] second";
        let out = toggle_task(md, 1).unwrap();
        assert!(out.contains("- [x] second"));
        assert!(out.contains("- [ ] fake")); // untouched
    }

    #[test]
    fn every_rendered_checkbox_toggles_its_own_task() {
        let md = "---\ntitle: Š\n---\n\
            - [ ] t0 [[Bilješke|a]] #tag\n  - [x] t1\n    1. [ ] t2\n\n\
            > - [ ] t3 in a quote\n> > * [X] t4 deeper\n\n\
            > [!todo] Callout\n> - [ ] t5\n\n\
            ```\n- [ ] code\n```\n\n    - [ ] indented code\n\n\
            <input type=\"checkbox\"> raw html\n\n\
            text\n1) [ ] t6\r\n- [ ]\tt7\n- [ ]not a task\n- [y] not a task\n- [ ] `t8`\n";
        let html = render(md, |_| Some("Bilješke.md".into())).html;

        let mut tasks = 0;
        while html.contains(&format!("data-task=\"{tasks}\"")) {
            tasks += 1;
        }
        assert_eq!(tasks, 9);
        for index in 0..tasks {
            let toggled = toggle_task(md, index).unwrap();
            let changed: Vec<(&str, &str)> =
                md.lines().zip(toggled.lines()).filter(|(old, new)| old != new).collect();
            assert_eq!(changed.len(), 1);
            assert!(changed[0].0.contains(&format!("t{index}")), "{index} changed {changed:?}");
            // And back again.
            let restored = toggle_task(&toggled, index).unwrap();
            assert_eq!(restored.replace("[x]", "[X]"), md.replace("[x]", "[X]"));
        }
        assert!(toggle_task(md, tasks).is_none());
    }

    #[test]
    fn toggle_preserves_frontmatter() {
        let md = "---\ntitle: T\n---\n- [ ] task";
        let out = toggle_task(md, 0).unwrap();
        assert!(out.starts_with("---\ntitle: T\n---\n"));
        assert!(out.contains("- [x] task"));
    }
}
