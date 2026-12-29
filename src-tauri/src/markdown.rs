//! Markdown rendering + link/tag extraction (Phases 2–3).
//!
//! A note is split into optional YAML frontmatter and a Markdown body. We then
//! transform Obsidian-style constructs in the raw body (`pulldown-cmark` would
//! otherwise tear `[[..]]` apart trying to parse the inner `[..]` as a reference
//! link), leaving code, Markdown links and HTML tags alone:
//!   - `[[target]]`, `[[target|alias]]`, `[[target#heading]]` → `<a>` anchors,
//!     resolved against the vault index (existing vs. missing).
//!   - `#tag` → `<span class="tag">` chips.
//! The transformed body is parsed as GFM and the resulting HTML is **sanitized**
//! (`ammonia`) before reaching the webview — notes are untrusted input and the
//! webview has IPC access.
//!
//! The same scan ([`scan_text`]) powers [`extract`], which feeds the vault index,
//! and [`label_wikilinks`], which prepares a note for export. This module is
//! Tauri-free and unit-tested.

use std::collections::BTreeSet;
use std::ops::Range;
use std::path::Path;
use std::sync::LazyLock;

use ammonia::Builder;
use pulldown_cmark::{html, Event, LinkType, Options, Parser, Tag};
use regex::Regex;
use serde::Serialize;

use crate::vault::images::media_type;

/// One wikilink discovered while rendering, with its resolution result.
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
    /// Sanitized HTML for the body (frontmatter excluded).
    pub html: String,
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
    /// Tags from the body and frontmatter (de-duplicated).
    pub tags: Vec<String>,
}

// `[[ ... ]]` — inner text captured, brackets/newlines excluded.
static WIKILINK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[\[([^\[\]\n]+)\]\]").expect("valid wikilink regex"));

// A `#tag` preceded by start-of-segment or a boundary char. Group 1 is the
// leading boundary (preserved on render), group 2 is the tag incl. `#`.
static TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(^|[\s(])(#[\p{L}\p{N}_/\-]+)").expect("valid tag regex"));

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
    options
}

/// Render raw note text into sanitized HTML, parsed frontmatter, and the
/// links/tags discovered. `resolve` maps a raw wikilink target to a note path.
pub fn render(content: &str, resolve: impl Fn(&str) -> Option<String>) -> RenderedNote {
    let (frontmatter, frontmatter_error, body) = parse_frontmatter(content);

    let mut links: Vec<ResolvedLink> = Vec::new();
    let mut seen_links: BTreeSet<String> = BTreeSet::new();
    let mut tags: BTreeSet<String> = BTreeSet::new();

    // Pre-transform wikilinks/tags into inline HTML, then let pulldown-cmark
    // parse the rest as Markdown and pass our HTML through.
    let transformed = scan_text(body, |chunk| {
        transform_chunk(chunk, &resolve, &mut links, &mut seen_links, &mut tags)
    });

    let mut raw_html = String::new();
    let mut task = 0usize;
    let events = Parser::new_ext(&transformed, gfm_options()).map(|event| match event {
        // Number each checkbox so a click can be traced to its task in the source
        // (see `toggle_task`). A checkbox written as raw HTML gets no number.
        Event::TaskListMarker(checked) => {
            let state = if checked { " checked=\"\"" } else { "" };
            let input = format!("<input disabled=\"\" type=\"checkbox\" data-task=\"{task}\"{state}/>\n");
            task += 1;
            Event::InlineHtml(input.into())
        }
        other => other,
    });
    html::push_html(&mut raw_html, events);

    RenderedNote {
        html: sanitize(&raw_html),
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

    scan_text(body, |chunk| {
        for caps in WIKILINK_RE.captures_iter(chunk) {
            let (target, _) = clean_wikilink(&caps[1]);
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
        tags: tags.into_iter().collect(),
    }
}

/// Toggle the task-list checkbox that [`render`] numbered `index` in `content`.
/// Returns the updated content, or `None` if there is no such task.
///
/// Tasks are found by the same parser that renders them, so the two always agree
/// on what is a task (quotes, callouts, nested lists, code blocks…).
pub fn toggle_task(content: &str, index: usize) -> Option<String> {
    let (_, body) = split_frontmatter(content);
    let (checked, range) = Parser::new_ext(body, gfm_options())
        .into_offset_iter()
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
            if let Some((target, label)) = image_embed(chunk, &caps) {
                out.pop(); // the "!"
                out.push_str(&image_html(&target, &label));
            } else {
                out.push_str(&escape_text(&clean_wikilink(&caps[1]).1));
            }
        }
        out.push_str(&chunk[last..]);
        out
    })
}

/// Give each `[[wikilink]]` in a note the target that `new_target` returns for its
/// present one (alias/heading stripped), if any. None if that changes nothing.
/// The rest of the text stays exactly as it is.
pub fn retarget_wikilinks(
    content: &str,
    mut new_target: impl FnMut(&str) -> Option<String>,
) -> Option<String> {
    let mut changed = false;
    let mut replace = |text: &str, in_frontmatter: bool| {
        WIKILINK_RE
            .replace_all(text, |caps: &regex::Captures| {
                let inner = &caps[1];
                let end = inner.find(['|', '#', '^']).unwrap_or(inner.len());
                // In a table, the `|` before the alias is written `\|`.
                let part = if inner[end..].starts_with('|') {
                    inner[..end].strip_suffix('\\').unwrap_or(&inner[..end])
                } else {
                    &inner[..end]
                };
                let target = part.trim();
                let new = (!target.is_empty())
                    .then(|| new_target(&target.replace('\\', "/")))
                    .flatten()
                    // There, a link is inside a quoted string.
                    .filter(|new| !in_frontmatter || !new.contains(['"', '\'']));
                match new {
                    Some(new) => {
                        changed = true;
                        let start = part.len() - part.trim_start().len();
                        let rest = &inner[start + target.len()..];
                        format!("[[{}{new}{rest}]]", &inner[..start])
                    }
                    None => caps[0].to_string(),
                }
            })
            .into_owned()
    };

    let body = body_without_frontmatter(content);
    let frontmatter = replace(&content[..content.len() - body.len()], true);
    let body = scan_text(body, |chunk| replace(chunk, false));
    changed.then(|| frontmatter + &body)
}

/// Walk `body`, calling `on_text` with each run of text that can hold wikilinks
/// and tags, and passing the rest (see [`literal_ranges`]) through verbatim.
/// Returns the rebuilt string (`on_text`'s outputs spliced back in).
fn scan_text<F: FnMut(&str) -> String>(body: &str, mut on_text: F) -> String {
    let mut out = String::with_capacity(body.len());
    let mut pos = 0;
    for range in literal_ranges(body) {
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

/// The parts of `body` where `[[..]]` and `#..` mean nothing special: code,
/// Markdown links (`[x](#heading)`), their definitions, and HTML tags. Found by
/// the Markdown parser itself, so this always agrees with what gets rendered.
fn literal_ranges(body: &str) -> Vec<Range<usize>> {
    let events = Parser::new_ext(body, gfm_options()).into_offset_iter();
    let mut ranges: Vec<Range<usize>> =
        events.reference_definitions().iter().map(|(_, def)| def.span.clone()).collect();

    for (event, range) in events {
        match event {
            Event::Start(Tag::CodeBlock(_)) | Event::Code(_) | Event::InlineHtml(_) => {
                ranges.push(range);
            }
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
    ranges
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
        match image_embed(chunk, &caps) {
            Some((target, label)) => {
                out.pop(); // the "!"
                out.push_str(&image_html(&target, &label));
            }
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
    let (target, label) = clean_wikilink(&link[1]);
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

/// Replace `#tag` occurrences with chip spans; leave other text as raw Markdown.
fn transform_tags(text: &str, tags: &mut BTreeSet<String>) -> String {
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
    let (target, label) = clean_wikilink(inner);
    if target.is_empty() {
        // e.g. `[[#heading]]` (intra-note) — show literally, wrapped so
        // pulldown-cmark doesn't try to re-parse the brackets.
        return format!("<span>{}</span>", escape_text(&format!("[[{inner}]]")));
    }

    let path = resolve(&target);
    if seen_links.insert(target.clone()) {
        links.push(ResolvedLink {
            target: target.clone(),
            path: path.clone(),
        });
    }

    match path {
        Some(p) => format!(
            "<a class=\"wikilink\" data-path=\"{}\" data-target=\"{}\">{}</a>",
            escape_text(&p),
            escape_text(&target),
            escape_text(&label),
        ),
        None => format!(
            "<a class=\"wikilink missing\" data-target=\"{}\">{}</a>",
            escape_text(&target),
            escape_text(&label),
        ),
    }
}

/// Split a wikilink's inner text into `(resolve_target, display_label)`.
/// Handles `target|alias` and strips `#heading` / `^block` from the target.
fn clean_wikilink(inner: &str) -> (String, String) {
    // In a table the separator is written `\|`, or it would end the cell.
    let inner = inner.replace("\\|", "|");
    let (link_part, alias) = match inner.split_once('|') {
        Some((l, a)) => (l, Some(a.trim())),
        None => (inner.as_str(), None),
    };
    let target = link_part
        .split(['#', '^'])
        .next()
        .unwrap_or("")
        .trim()
        .replace('\\', "/");
    let label = alias
        .filter(|a| !a.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| link_part.trim().to_string());
    (target, label)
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
            '&' | '<' | '>' | '"' | '*' | '_' | '`' | '~' | '|' | '[' | ']' | '\\' => {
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
/// - `class` + `data-path`/`data-target` on `a`, and `data-tag` on `span`, so
///   the frontend can wire wikilink/tag clicks. These carry no script capability.
fn sanitize(raw_html: &str) -> String {
    static CLEANER: LazyLock<Builder<'static>> = LazyLock::new(|| {
        let mut builder = Builder::default();
        builder.add_tags(["input"]);
        builder.add_tag_attributes("input", ["type", "checked", "disabled", "data-task"]);
        builder.add_tag_attributes("code", ["class"]);
        builder.add_tag_attributes("pre", ["class"]);
        builder.add_tag_attributes("span", ["class", "data-tag"]);
        builder.add_tag_attributes("a", ["class", "data-path", "data-target"]);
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
        assert!(render("`![[a.png]]`", no_resolve).html.contains("![[a.png]]"));
        assert!(!render("![[\"onerror=alert(1) x=\".png]]", no_resolve).html.contains("onerror=\"alert"));
    }

    #[test]
    fn renders_basic_gfm() {
        let out = render("# Title\n\n- [x] done\n- [ ] todo\n\n~~old~~ **bold**", no_resolve);
        assert!(out.html.contains("<h1>Title</h1>"));
        assert!(out.html.contains("<del>old</del>"));
        assert!(out.html.contains("type=\"checkbox\""));
    }

    #[test]
    fn parses_frontmatter_and_body() {
        let out = render("---\ntitle: Hello\ntags:\n  - a\n---\n# Body", no_resolve);
        let fm = out.frontmatter.expect("frontmatter present");
        assert_eq!(fm["title"], "Hello");
        assert!(out.html.contains("<h1>Body</h1>"));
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
        assert!(out.html.contains("<h1>Heading</h1>")); // heading, not a tag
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
        assert!(out.html.contains("<h1>Body</h1>"));
        assert_eq!(toggle_task(md, 0).unwrap(), md.replace("[ ]", "[x]"));
        assert!(render("\u{feff}# Body", no_resolve).html.contains("<h1>Body</h1>"));
    }

    #[test]
    fn labels_wikilinks_for_export() {
        assert_eq!(label_wikilinks("See [[a/Note|the note]], [[Other]]."), "See the note, Other.");
        assert_eq!(label_wikilinks("`[[code]]`"), "`[[code]]`");
        assert_eq!(
            label_wikilinks("![[x/a.png|300]] ![[Note]]"),
            "<span><img src=\"x/a.png\" width=\"300\"></span> !Note"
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
