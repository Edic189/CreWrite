//! Blocks → PDF (`genpdf`), with the DejaVu fonts embedded.
//!
//! `genpdf`'s own paragraph silently drops everything from a word wider than the
//! line (a long URL), and can't mix pictures into text. So text is laid out here
//! by [`Text`]; `genpdf` does pages and tables.

use std::cell::{OnceCell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use genpdf::elements::{FrameCellDecorator, LinearLayout, TableLayout};
use genpdf::fonts::{Font, FontCache, FontData, FontFamily};
use genpdf::render::Area;
use genpdf::style::{Color, Style};
use genpdf::{Context, Element, Margins, Position, RenderResult, Scale, Size};
use image::{DynamicImage, GenericImageView};
use printpdf::BuiltinFont;
use unicode_segmentation::UnicodeSegmentation;

use super::blocks::{Block, Row, Span};
use super::Images;
use crate::error::{AppError, AppResult};

const BODY_SIZE: u8 = 12; // points
const CODE_SIZE: u8 = 10;
const LINE_SPACING: f64 = 1.25;
const MM_PER_POINT: f64 = 25.4 / 72.0;

/// The webview draws each character the fonts lack into a picture this many
/// times the font size high, with the baseline one font size from the top.
/// `glyphImage.ts` has the same numbers.
const GLYPH_HEIGHT: f64 = 1.25;
const GLYPH_BELOW_BASELINE: f64 = 0.25;

pub fn render(blocks: &[Block], images: &Images) -> AppResult<Vec<u8>> {
    let writer = Writer::new(decode_all(&images.glyphs), decode_all(&images.diagrams))?;
    let layout = writer.layout(blocks, false, false)?;

    let used = writer.used.borrow();
    let mut doc = genpdf::Document::new(font_family(|face| used.contains(&face))?);
    if used.contains(&Face::Code) {
        let _ = writer.code_font.set(doc.add_font_family(code_font_family(true)?));
    }
    doc.set_minimal_conformance();
    let mut deco = genpdf::SimplePageDecorator::new();
    deco.set_margins(18);
    doc.set_page_decorator(deco);
    doc.push(layout);

    let mut buf = Vec::new();
    doc.render(&mut buf)
        .map_err(|e| AppError::Export(format!("PDF render failed: {e}")))?;
    Ok(buf)
}

/// One of the embedded fonts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Face {
    Regular,
    Bold,
    Italic,
    BoldItalic,
    Code,
}

/// Load a font. `embed`: put it in the PDF. The library adds every font it knows
/// to the file, at 350 KB each, so one that isn't used gets the name of a font
/// that PDF readers have themselves.
fn load_font(face: Face, embed: bool) -> AppResult<FontData> {
    let bytes: &[u8] = match face {
        Face::Regular => include_bytes!("../../assets/fonts/DejaVuSans.ttf"),
        Face::Bold => include_bytes!("../../assets/fonts/DejaVuSans-Bold.ttf"),
        Face::Italic => include_bytes!("../../assets/fonts/DejaVuSans-Oblique.ttf"),
        Face::BoldItalic => include_bytes!("../../assets/fonts/DejaVuSans-BoldOblique.ttf"),
        Face::Code => include_bytes!("../../assets/fonts/DejaVuSansMono.ttf"),
    };
    FontData::new(bytes.to_vec(), (!embed).then_some(BuiltinFont::Helvetica))
        .map_err(|e| AppError::Export(format!("font load failed: {e}")))
}

/// The fonts for text. The regular one is always embedded.
fn font_family(used: impl Fn(Face) -> bool) -> AppResult<FontFamily<FontData>> {
    Ok(FontFamily {
        regular: load_font(Face::Regular, true)?,
        bold: load_font(Face::Bold, used(Face::Bold))?,
        italic: load_font(Face::Italic, used(Face::Italic))?,
        bold_italic: load_font(Face::BoldItalic, used(Face::BoldItalic))?,
    })
}

/// The font for code. It has only the regular form.
fn code_font_family(embed: bool) -> AppResult<FontFamily<FontData>> {
    let unused = load_font(Face::Code, false)?;
    Ok(FontFamily {
        regular: load_font(Face::Code, embed)?,
        bold: unused.clone(),
        italic: unused.clone(),
        bold_italic: unused,
    })
}

type Pictures = HashMap<String, Rc<DynamicImage>>;

/// Decode PNGs, skipping any that can't be: the text they stand for is exported
/// instead. Without the alpha channel, which a PDF can't have here (the webview
/// draws on white).
fn decode_all(pngs: &HashMap<String, Vec<u8>>) -> Pictures {
    pngs.iter()
        .filter_map(|(key, png)| {
            let rgb = image::load_from_memory(png).ok()?.to_rgb8();
            (rgb.width() > 0 && rgb.height() > 0)
                .then(|| (key.clone(), Rc::new(DynamicImage::ImageRgb8(rgb))))
        })
        .collect()
}

// --- Characters ------------------------------------------------------------

/// Finds the characters (as the reader sees them: an emoji can be several code
/// points) that the embedded fonts can't show.
pub struct GlyphScanner {
    fonts: FontCache,
}

impl GlyphScanner {
    pub fn new() -> AppResult<Self> {
        Ok(Self { fonts: FontCache::new(font_family(|_| false)?) })
    }

    pub fn missing<'a>(&'a self, text: &'a str) -> impl Iterator<Item = &'a str> {
        text.graphemes(true).filter(|g| needs_picture(&self.fonts, g))
    }
}

fn has_glyph(fonts: &FontCache, font: Font, c: char) -> bool {
    fonts.get_rt_font(font).glyph(c).id().0 != 0
}

/// Characters that only affect their neighbours, and have no look of their own.
fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}'
        | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{e0000}'..='\u{e0fff}')
}

fn needs_picture(fonts: &FontCache, grapheme: &str) -> bool {
    if grapheme.is_ascii() {
        return false;
    }
    let regular = fonts.default_font_family().regular;
    grapheme.chars().any(|c| {
        // The font has a few emoji, but next to the coloured ones they look like
        // a mistake. U+FE0F asks for the coloured form of an older symbol.
        c == '\u{fe0f}' || c >= '\u{1f000}' && !is_invisible(c)
            || !is_invisible(c) && !c.is_whitespace() && !has_glyph(fonts, regular, c)
    })
}

// --- Text ------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq)]
struct Look {
    face: Face,
    strike: bool,
    color: Option<(u8, u8, u8)>,
}

/// The code font as it is known to the document, which it is added to only after
/// the text for it is ready.
type CodeFont = Rc<OnceCell<FontFamily<Font>>>;

/// The fonts, for measuring and writing text.
struct Fonts<'a> {
    cache: &'a FontCache,
    code: Option<FontFamily<Font>>,
}

impl Fonts<'_> {
    fn style(&self, look: Look, size: u8) -> Style {
        let mut style = Style::new().with_font_size(size);
        match look.face {
            Face::Regular => {}
            Face::Bold => style.set_bold(),
            Face::Italic => style.set_italic(),
            Face::BoldItalic => {
                style.set_bold();
                style.set_italic();
            }
            Face::Code => {
                if let Some(code) = self.code {
                    style.set_font_family(code);
                }
            }
        }
        if let Some((r, g, b)) = look.color {
            style.set_color(Color::Rgb(r, g, b));
        }
        style
    }

    /// Width of `text`, in mm.
    fn width(&self, text: &str, look: Look, size: u8) -> f64 {
        f64::from(self.style(look, size).str_width(self.cache, text))
    }
}

const GREY: (u8, u8, u8) = (85, 85, 85);
const LINK_BLUE: (u8, u8, u8) = (5, 99, 193);

enum Piece {
    Text(String, Look),
    Picture(Rc<DynamicImage>),
}

/// Pieces that stay together on a line, with the spaces that follow them.
#[derive(Default)]
struct Word {
    pieces: Vec<Piece>,
    /// Followed by a line break of the note's own.
    breaks: bool,
}

/// A piece and its distance from the start of the line, in mm.
type Line = Vec<(f64, Piece)>;

/// A paragraph: words wrapped into lines, which can go over several pages.
struct Text {
    words: Vec<Word>,
    lines: Option<std::vec::IntoIter<Line>>,
    next: Option<Line>,
    size: u8,
    code_font: CodeFont,
    /// Space before and after, in mm.
    above: f64,
    below: f64,
}

impl Element for Text {
    fn render(
        &mut self,
        context: &Context,
        area: Area<'_>,
        _style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        let fonts = &Fonts { cache: &context.font_cache, code: self.code_font.get().copied() };
        if self.lines.is_none() {
            let words = std::mem::take(&mut self.words);
            let mut lines = wrap(fonts, words, self.size, f64::from(area.size().width)).into_iter();
            self.next = lines.next();
            self.lines = Some(lines);
        }

        let regular = context.font_cache.default_font_family().regular;
        let glyph_height = f64::from(regular.glyph_height(self.size));
        let line_height = f64::from(regular.get_line_height(self.size)) * LINE_SPACING;
        let height = f64::from(area.size().height);

        let mut used = 0.0;
        while let Some(line) = self.next.take() {
            let y = used + self.above;
            if y + glyph_height > height {
                self.next = Some(line);
                break;
            }
            self.above = 0.0;
            draw_line(fonts, &area, line, y, glyph_height, self.size)?;
            used = y + line_height;
            self.next = self.lines.as_mut().and_then(Iterator::next);
            if self.next.is_none() {
                used += self.below;
            }
        }
        Ok(RenderResult {
            size: Size::new(area.size().width, used),
            has_more: self.next.is_some(),
        })
    }
}

fn draw_line(
    fonts: &Fonts<'_>,
    area: &Area<'_>,
    line: Line,
    y: f64,
    glyph_height: f64,
    size: u8,
) -> Result<(), genpdf::error::Error> {
    let em = f64::from(size) * MM_PER_POINT;
    let baseline = y + glyph_height;

    // Words in one style are written as one text, so they can be selected and
    // searched as such.
    let mut runs: Vec<(f64, Piece)> = Vec::new();
    for (x, piece) in line {
        match (runs.last_mut(), piece) {
            (Some((_, Piece::Text(text, look))), Piece::Text(more, more_look))
                if *look == more_look =>
            {
                text.push_str(&more);
            }
            (_, piece) => runs.push((x, piece)),
        }
    }

    for (x, piece) in runs {
        match piece {
            Piece::Text(text, look) => {
                let style = fonts.style(look, size);
                area.print_str(fonts.cache, Position::new(x, y), style, &text)?;
                if look.strike {
                    let end = x + fonts.width(text.trim_end(), look, size);
                    let middle = baseline - 0.28 * em;
                    area.draw_line(vec![Position::new(x, middle), Position::new(end, middle)], style);
                }
            }
            Piece::Picture(picture) => {
                let bottom = baseline + GLYPH_BELOW_BASELINE * em;
                let dpi = f64::from(picture.height()) * 25.4 / (GLYPH_HEIGHT * em);
                area.add_image(&picture, Position::new(x, bottom), Scale::default(), 0.0.into(), Some(dpi));
            }
        }
    }
    Ok(())
}

/// Break `words` into lines at most `width` mm wide. A word that doesn't fit on a
/// line of its own is broken wherever the line ends. There is always a line, so
/// an empty paragraph takes up space.
fn wrap(fonts: &Fonts<'_>, words: Vec<Word>, size: u8, width: f64) -> Vec<Line> {
    let piece_width = |piece: &Piece| match piece {
        Piece::Text(text, look) => fonts.width(text, *look, size),
        Piece::Picture(picture) => {
            GLYPH_HEIGHT * f64::from(size) * MM_PER_POINT * f64::from(picture.width())
                / f64::from(picture.height())
        }
    };

    let mut lines: Vec<Line> = Vec::new();
    let mut line = Line::new();
    let mut x = 0.0;
    for word in words {
        let full: f64 = word.pieces.iter().map(piece_width).sum();
        // Spaces at the end of a line may stick out.
        let spaces = match word.pieces.last() {
            Some(Piece::Text(text, look)) => {
                let trailing = &text[text.trim_end_matches(' ').len()..];
                fonts.width(trailing, *look, size)
            }
            _ => 0.0,
        };
        if x > 0.0 && x + full - spaces > width {
            lines.push(std::mem::take(&mut line));
            x = 0.0;
        }

        if full - spaces <= width {
            for piece in word.pieces {
                let advance = piece_width(&piece);
                line.push((x, piece));
                x += advance;
            }
        } else {
            for piece in word.pieces {
                let parts: Vec<Piece> = match piece {
                    Piece::Text(text, look) => {
                        text.graphemes(true).map(|g| Piece::Text(g.to_string(), look)).collect()
                    }
                    picture => vec![picture],
                };
                for part in parts {
                    let advance = piece_width(&part);
                    let is_space = matches!(&part, Piece::Text(text, _) if text == " ");
                    if x > 0.0 && x + advance > width && !is_space {
                        lines.push(std::mem::take(&mut line));
                        x = 0.0;
                    }
                    line.push((x, part));
                    x += advance;
                }
            }
        }
        if word.breaks {
            lines.push(std::mem::take(&mut line));
            x = 0.0;
        }
    }
    if !line.is_empty() || lines.is_empty() {
        lines.push(line);
    }
    lines
}

/// Collects styled text into [`Word`]s.
struct WordBuilder<'a> {
    writer: &'a Writer,
    words: Vec<Word>,
    /// The last word has its trailing space: what follows starts a new one.
    ended: bool,
}

impl WordBuilder<'_> {
    fn word(&mut self) -> &mut Word {
        if self.ended || self.words.last().map_or(true, |word| word.breaks) {
            self.words.push(Word::default());
            self.ended = false;
        }
        self.words.last_mut().expect("just added")
    }

    fn append(&mut self, text: &str, mut look: Look) {
        if look.face == Face::Code && !self.writer.can_show_as_code(text) {
            look.face = Face::Regular;
        }
        self.writer.used.borrow_mut().insert(look.face);
        let word = self.word();
        match word.pieces.last_mut() {
            Some(Piece::Text(last, last_look)) if *last_look == look => last.push_str(text),
            _ => word.pieces.push(Piece::Text(text.to_string(), look)),
        }
    }

    fn push(&mut self, text: &str, look: Look) {
        for grapheme in text.graphemes(true) {
            match grapheme {
                "\n" | "\r\n" => {
                    self.word().breaks = true;
                    self.ended = true;
                }
                " " | "\t" => {
                    // More spaces go to the same word, so none starts a line.
                    self.ended = false;
                    self.append(if grapheme == "\t" { "    " } else { " " }, look);
                    self.ended = true;
                }
                _ => {
                    if let Some(picture) = self.writer.glyphs.get(grapheme) {
                        // Lines may break around pictures: Chinese has no spaces.
                        let picture = picture.clone();
                        self.word().pieces.push(Piece::Picture(picture));
                        self.ended = true;
                        continue;
                    }
                    let shown: String = grapheme.chars().filter(|&c| !is_invisible(c)).collect();
                    if !shown.is_empty() {
                        self.append(&shown, look);
                    }
                }
            }
        }
    }
}

// --- Blocks ----------------------------------------------------------------

struct Writer {
    glyphs: Pictures,
    diagrams: Pictures,
    /// The fonts that the text so far needs.
    used: RefCell<HashSet<Face>>,
    code_font: CodeFont,
    /// Only to look up which characters the code font has.
    code_glyphs: FontCache,
}

impl Writer {
    fn new(glyphs: Pictures, diagrams: Pictures) -> AppResult<Self> {
        Ok(Self {
            glyphs,
            diagrams,
            used: RefCell::default(),
            code_font: CodeFont::default(),
            code_glyphs: FontCache::new(code_font_family(false)?),
        })
    }

    fn can_show_as_code(&self, text: &str) -> bool {
        let font = self.code_glyphs.default_font_family().regular;
        text.is_ascii() || text.chars().all(|c| has_glyph(&self.code_glyphs, font, c))
    }

    fn text(&self, spans: &[Span], size: u8, heading: bool, quote: bool) -> Text {
        let mut words =
            WordBuilder { writer: self, words: Vec::new(), ended: false };
        for (i, span) in spans.iter().enumerate() {
            let look = Look {
                face: match (span.bold || heading, span.italic || quote) {
                    _ if span.code => Face::Code,
                    (true, true) => Face::BoldItalic,
                    (true, false) => Face::Bold,
                    (false, true) => Face::Italic,
                    (false, false) => Face::Regular,
                },
                strike: span.strike,
                color: match (&span.link, span.code) {
                    (Some(_), _) => Some(LINK_BLUE),
                    (None, true) => Some(GREY),
                    (None, false) => None,
                },
            };
            words.push(&span.text, look);

            // The address of a link, once its whole text is written: this PDF
            // library can't make text clickable.
            let Some(url) = &span.link else { continue };
            if spans.get(i + 1).is_some_and(|next| next.link.as_ref() == Some(url)) {
                continue;
            }
            let start = spans[..=i].iter().rposition(|s| s.link.as_ref() != Some(url));
            let shown: String =
                spans[start.map_or(0, |s| s + 1)..=i].iter().map(|s| s.text.as_str()).collect();
            let address = url.strip_prefix("mailto:").unwrap_or(url);
            if shown.trim() != address {
                words.push(&format!(" ({address})"), Look { color: Some(GREY), ..look });
            }
        }
        Text {
            words: words.words,
            lines: None,
            next: None,
            size,
            code_font: self.code_font.clone(),
            above: 0.0,
            below: 0.0,
        }
    }

    /// `inner` is for blocks within a list or quote, which are set closer.
    fn layout(&self, blocks: &[Block], inner: bool, quote: bool) -> AppResult<LinearLayout> {
        let mut out = LinearLayout::vertical();
        let gap = if inner { 1.5 } else { 4.0 };
        for (i, block) in blocks.iter().enumerate() {
            match block {
                Block::Heading(level, spans) => {
                    let size = match level {
                        1 => 20,
                        2 => 17,
                        3 => 15,
                        4 => 13,
                        _ => 12,
                    };
                    // More space above bigger headings, and a clear gap below. None
                    // above the first one in a list item, next to its bullet.
                    let above = match (inner && i == 0, level) {
                        (true, _) => 0.0,
                        (false, 1 | 2) => 10.0,
                        (false, _) => 7.0,
                    };
                    let below = if inner { gap } else { 5.0 };
                    out.push(Text { above, below, ..self.text(spans, size, true, quote) });
                }
                Block::Para(spans) => {
                    out.push(Text { below: gap, ..self.text(spans, BODY_SIZE, false, quote) });
                }
                Block::List { start, items } => {
                    let last = start.unwrap_or(1).saturating_add(items.len() as u64);
                    for (n, item) in items.iter().enumerate() {
                        let mark = match (item.task, start) {
                            (Some(true), _) => "☑".to_string(),
                            (Some(false), _) => "☐".to_string(),
                            (None, Some(start)) => format!("{}.", start.saturating_add(n as u64)),
                            (None, None) => "•".to_string(),
                        };
                        // Room for the longest number, so all items line up.
                        let left = match start {
                            Some(_) => 4.0 + 2.8 * last.to_string().len() as f64,
                            None => 6.0,
                        };
                        let mark = Span { text: mark, ..Span::default() };
                        let empty = [Block::Para(Vec::new())];
                        let content = if item.blocks.is_empty() { &empty } else { &item.blocks[..] };
                        out.push(Indented {
                            inner: self.layout(content, true, quote)?,
                            left,
                            bar: false,
                            mark: Some(self.text(&[mark], BODY_SIZE, false, false)),
                        });
                    }
                    if !inner {
                        out.push(Space(2.5));
                    }
                }
                Block::Quote(blocks) => {
                    out.push(Indented {
                        inner: self.layout(blocks, true, true)?,
                        left: 5.0,
                        bar: true,
                        mark: None,
                    });
                    out.push(Space(gap));
                }
                Block::Code { text, mermaid } => {
                    if let Some(picture) = self.diagrams.get(text.trim()).filter(|_| *mermaid) {
                        out.push(Picture { picture: picture.clone(), done: false });
                        out.push(Space(gap));
                        continue;
                    }
                    let mut lines = LinearLayout::vertical();
                    for line in text.lines() {
                        let span = Span { text: line.to_string(), code: true, ..Span::default() };
                        lines.push(self.text(&[span], CODE_SIZE, false, false));
                    }
                    out.push(Indented { inner: lines, left: 4.0, bar: false, mark: None });
                    out.push(Space(gap));
                }
                Block::Rule => {
                    out.push(Rule);
                    out.push(Space(gap));
                }
                Block::Table { header, rows } => {
                    if let Some(table) = self.table(header, rows)? {
                        out.push(table);
                        out.push(Space(gap));
                    }
                }
            }
        }
        Ok(out)
    }

    fn table(&self, header: &Row, rows: &[Row]) -> AppResult<Option<TableLayout>> {
        let columns = rows.iter().chain([header]).map(Vec::len).max().unwrap_or(0);
        if columns == 0 {
            return Ok(None);
        }
        let mut table = TableLayout::new(vec![1; columns]);
        table.set_cell_decorator(FrameCellDecorator::new(true, true, false));

        // Header (bold) first, then body rows; short rows get empty cells.
        let header = (!header.is_empty()).then_some((header, true));
        for (cells, bold) in header.into_iter().chain(rows.iter().map(|row| (row, false))) {
            let mut row = table.row();
            for column in 0..columns {
                let spans = cells.get(column).map_or(&[][..], Vec::as_slice);
                let text = self.text(spans, BODY_SIZE, bold, false);
                row.push_element(text.padded(Margins::trbl(1, 2, 1, 2)));
            }
            row.push().map_err(|e| AppError::Export(format!("PDF table row failed: {e}")))?;
        }
        Ok(Some(table))
    }
}

/// Vertical space, in mm. Dropped where the page ends.
struct Space(f64);

impl Element for Space {
    fn render(
        &mut self,
        _context: &Context,
        area: Area<'_>,
        _style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        let height = self.0.min(f64::from(area.size().height));
        Ok(RenderResult { size: Size::new(0, height), has_more: false })
    }
}

/// A line across the page.
struct Rule;

impl Element for Rule {
    fn render(
        &mut self,
        _context: &Context,
        area: Area<'_>,
        _style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        let height = 4.0;
        if f64::from(area.size().height) < height {
            return Ok(RenderResult { size: Size::new(0, area.size().height), has_more: true });
        }
        let ends = vec![Position::new(0, 2), Position::new(area.size().width, 2)];
        area.draw_line(ends, Style::new().with_color(Color::Rgb(150, 150, 150)));
        Ok(RenderResult { size: Size::new(area.size().width, height), has_more: false })
    }
}

/// Blocks set in from the left, with a list mark or a quote's line beside them.
struct Indented {
    inner: LinearLayout,
    left: f64,
    bar: bool,
    mark: Option<Text>,
}

impl Element for Indented {
    fn render(
        &mut self,
        context: &Context,
        area: Area<'_>,
        style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        let mut inner = area.clone();
        inner.add_margins(Margins::trbl(0, 0, 0, self.left));
        let result = self.inner.render(context, inner, style)?;

        let height = f64::from(result.size.height);
        if height > 0.0 {
            // Only once there is something next to it: at the end of a page, the
            // first line may have moved to the next one.
            if let Some(mut mark) = self.mark.take() {
                if mark.render(context, area.clone(), style)?.has_more {
                    self.mark = Some(mark);
                }
            }
            if self.bar {
                let ends = vec![Position::new(1, 0.5), Position::new(1, height)];
                area.draw_line(ends, Style::new().with_color(Color::Rgb(180, 180, 180)));
            }
        }
        Ok(RenderResult { size: Size::new(area.size().width, height), ..result })
    }
}

/// A diagram. Moves to the next page when it doesn't fit in what is left of this
/// one, instead of being cut off.
struct Picture {
    picture: Rc<DynamicImage>,
    done: bool,
}

impl Element for Picture {
    fn render(
        &mut self,
        _context: &Context,
        area: Area<'_>,
        _style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        if self.done {
            return Ok(RenderResult { size: Size::new(0, 0), has_more: false });
        }
        // The webview draws at twice the size, at 96 dpi. Never taller than what
        // fits on an empty page.
        let (px_width, px_height) = (f64::from(self.picture.width()), f64::from(self.picture.height()));
        let room = f64::from(area.size().width);
        let mut width = (px_width / 2.0 / 96.0 * 25.4).min(room).max(1.0);
        let mut height = width * px_height / px_width;
        if height > 250.0 {
            height = 250.0;
            width = height * px_width / px_height;
        }
        if f64::from(area.size().height) + 0.5 < height {
            return Ok(RenderResult { size: Size::new(0, area.size().height), has_more: true });
        }
        let position = Position::new((room - width) / 2.0, height);
        let dpi = px_width * 25.4 / width;
        area.add_image(&self.picture, position, Scale::default(), 0.0.into(), Some(dpi));
        self.done = true;
        Ok(RenderResult { size: Size::new(width, height), has_more: false })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Lines of text as laid out `width` mm wide; pictures show as "@".
    fn lines(spans: &[Span], width: f64) -> Vec<String> {
        let glyph = DynamicImage::new_rgb8(10, 10);
        let glyphs = [("🎉".to_string(), Rc::new(glyph))].into();
        let writer = Writer::new(glyphs, Pictures::new()).unwrap();
        let words = writer.text(spans, BODY_SIZE, false, false).words;
        let mut cache = FontCache::new(font_family(|_| false).unwrap());
        let code = cache.add_font_family(code_font_family(false).unwrap());
        let fonts = Fonts { cache: &cache, code: Some(code) };
        let out = wrap(&fonts, words, BODY_SIZE, width);
        for line in &out {
            if let Some((x, Piece::Text(text, look))) = line.last() {
                let end = x + fonts.width(text.trim_end(), *look, BODY_SIZE);
                // Even the narrowest column gets a character per line.
                assert!(end <= width + 0.001 || line.len() <= 2 && text.trim_end().len() <= 1);
            }
        }
        out.iter()
            .map(|line| {
                line.iter()
                    .map(|(_, piece)| match piece {
                        Piece::Text(text, _) => text.as_str(),
                        Piece::Picture(_) => "@",
                    })
                    .collect()
            })
            .collect()
    }

    fn span(text: &str) -> Span {
        Span { text: text.into(), ..Span::default() }
    }

    #[test]
    fn a_word_longer_than_the_line_is_broken_not_dropped() {
        let url = format!("https://example.com/{}", "abcdefghij/".repeat(30));
        let text = format!("Before {url} after.");
        for width in [170.0, 40.0, 1.0] {
            let out = lines(&[span(&text)], width);
            assert!(out.len() > 3);
            assert_eq!(out.concat(), text);
        }
    }

    #[test]
    fn wraps_between_words_only() {
        let out = lines(&[span("jedan dva "), Span { bold: true, ..span("tri") }, span(", četiri")], 24.0);
        assert_eq!(out, ["jedan dva ", "tri, četiri"]);
    }

    #[test]
    fn keeps_line_breaks_indents_and_pictures() {
        assert_eq!(lines(&[span("a\n\n    b\tc 🎉!")], 100.0), ["a", "", "    b    c @!"]);
        assert_eq!(lines(&[], 100.0), [""]);
        // Without its picture, an emoji is at least there as a box.
        assert_eq!(lines(&[span("x 🚀")], 100.0), ["x 🚀"]);
    }

    #[test]
    fn a_list_mark_moves_to_the_next_page_with_its_text() {
        /// Offers its item 3 mm, as at the end of a page, and then a whole page.
        struct PageEnd(Indented);
        impl Element for PageEnd {
            fn render(
                &mut self,
                context: &Context,
                area: Area<'_>,
                style: Style,
            ) -> Result<RenderResult, genpdf::error::Error> {
                let mut rest = area.clone();
                rest.set_height(3.0.into());
                let result = self.0.render(context, rest, style)?;
                assert!(result.has_more && self.0.mark.is_some());
                let result = self.0.render(context, area, style)?;
                assert!(!result.has_more && self.0.mark.is_none());
                Ok(result)
            }
        }
        let writer = Writer::new(Pictures::new(), Pictures::new()).unwrap();
        let mut inner = LinearLayout::vertical();
        inner.push(Text { below: 1.5, ..writer.text(&[span("item")], BODY_SIZE, false, false) });
        let mark = Some(writer.text(&[span("•")], BODY_SIZE, false, false));
        let mut doc = genpdf::Document::new(font_family(|_| true).unwrap());
        doc.push(PageEnd(Indented { inner, left: 6.0, bar: false, mark }));
        doc.render(&mut Vec::new()).unwrap();
    }

    #[test]
    fn only_the_fonts_in_use_are_in_the_file() {
        let fonts_in = |md: &str| {
            let blocks = crate::export::blocks::to_blocks(md);
            let pdf = render(&blocks, &Images::default()).unwrap();
            // Fonts are named in the file even when they aren't in it.
            pdf.windows(9).filter(|w| w == b"FontFile2").count()
        };
        assert_eq!(fonts_in("obično"), 1);
        assert_eq!(fonts_in("`kod` ovdje"), 2);
        assert_eq!(fonts_in("# Naslov\n\ntekst"), 2);
        assert_eq!(fonts_in("# *N*\n\n**b** *i* `k`\n\n| a |\n|---|\n| b |"), 5);
    }

    #[test]
    fn code_lines_up_in_columns() {
        let writer = Writer::new(Pictures::new(), Pictures::new()).unwrap();
        let code = |text: &str| Span { code: true, ..span(text) };
        let mut cache = FontCache::new(font_family(|_| false).unwrap());
        let family = cache.add_font_family(code_font_family(false).unwrap());
        let fonts = Fonts { cache: &cache, code: Some(family) };
        let width = |text: &str| {
            let words = writer.text(&[code(text)], CODE_SIZE, false, false).words;
            let pieces = words.iter().flat_map(|word| &word.pieces);
            pieces.map(|piece| match piece {
                Piece::Text(text, look) => fonts.width(text, *look, CODE_SIZE),
                Piece::Picture(_) => 0.0,
            }).sum::<f64>()
        };
        assert!((width("iiii  |") - width("WWčž  |")).abs() < 0.001);
        assert!((width("├── a.rs") - width("│   mmmm")).abs() < 0.001);
        // What only the text font has is written in that one.
        let words = writer.text(&[code("a א")], CODE_SIZE, false, false).words;
        let faces: Vec<Face> = words
            .iter()
            .flat_map(|word| &word.pieces)
            .filter_map(|piece| match piece {
                Piece::Text(_, look) => Some(look.face),
                Piece::Picture(_) => None,
            })
            .collect();
        assert_eq!(faces, [Face::Code, Face::Regular]);
        // 80 characters fit next to the margin of a code block.
        assert!(width(&"x".repeat(80)) <= 210.0 - 2.0 * 18.0 - 4.0 + 0.5);
    }

    #[test]
    fn a_link_shows_where_it_leads() {
        let link = |text: &str, url: &str| Span { link: Some(url.into()), ..span(text) };
        let spans = [
            link("see ", "https://x.hr"),
            Span { bold: true, ..link("this", "https://x.hr") },
            span(", "),
            link("https://y.hr", "https://y.hr"),
            span(" "),
            link("me@x.hr", "mailto:me@x.hr"),
        ];
        assert_eq!(
            lines(&spans, 170.0),
            ["see this (https://x.hr), https://y.hr me@x.hr"]
        );
    }
}
