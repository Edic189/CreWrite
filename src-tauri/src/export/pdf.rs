//! Blocks → PDF (`genpdf`), with the DejaVu fonts embedded.
//!
//! `genpdf`'s own paragraph silently drops everything from a word wider than the
//! line (a long URL), and can't mix pictures into text. So text is laid out here
//! by [`Text`]; `genpdf` does pages and tables.

use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashSet;
use std::rc::Rc;

use genpdf::elements::{FrameCellDecorator, LinearLayout, TableLayout};
use genpdf::fonts::{Font, FontCache, FontData, FontFamily};
use genpdf::render::Area;
use genpdf::style::{Color, Style};
use genpdf::{Context, Element, Margins, Position, RenderResult, Size};
use printpdf::BuiltinFont;
use pulldown_cmark::Alignment;
use unicode_segmentation::UnicodeSegmentation;

use super::blocks::{Block, Row, Span};
use super::raster::{Raster, Rasters};
use super::{fit, Formula, Images};
use crate::error::{AppError, AppResult};

const BODY_SIZE: u8 = 12; // points
const CODE_SIZE: u8 = 10;
const LINE_SPACING: f64 = 1.25;
const MM_PER_POINT: f64 = 25.4 / 72.0;
const MM_PER_PIXEL: f64 = 25.4 / 96.0;
/// The highest a picture can be, in mm. It must fit on an empty page, with the
/// space above a heading; the layout fails otherwise.
const MAX_PICTURE_HEIGHT: f64 = 240.0;

/// The webview draws each character the fonts lack into a picture this many
/// times the font size high, with the baseline one font size from the top.
/// `glyphImage.ts` has the same numbers.
const GLYPH_HEIGHT: f64 = 1.25;
const GLYPH_BELOW_BASELINE: f64 = 0.25;

pub fn render(notes: &[Vec<Block>], images: &Images) -> AppResult<Vec<u8>> {
    let writer = Writer::new(images)?;
    let layouts = notes
        .iter()
        .map(|note| writer.layout(note, false, false, &Drop::default()))
        .collect::<AppResult<Vec<_>>>()?;

    let used = writer.used.borrow();
    let mut doc = genpdf::Document::new(font_family(|face| used.contains(&face))?);
    if used.contains(&Face::Code) {
        let _ = writer.code_font.set(doc.add_font_family(code_font_family(true)?));
    }
    doc.set_minimal_conformance();
    let mut deco = genpdf::SimplePageDecorator::new();
    deco.set_margins(18);
    doc.set_page_decorator(deco);
    for layout in layouts {
        doc.push(layout);
    }

    let mut buf = Vec::new();
    doc.render(&mut buf)
        .map_err(|e| AppError::Export(format!("PDF render failed: {e}")))?;
    writer.rasters.take().embed(buf)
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
    /// Its size, and how far it goes below the baseline, in mm.
    Picture { raster: Raster, width: f64, height: f64, below: f64 },
}

/// Pieces that stay together on a line, with the spaces that follow them.
#[derive(Default)]
struct Word {
    pieces: Vec<Piece>,
    /// Followed by a line break of the note's own.
    breaks: bool,
}

/// Pieces and their distance from the start of the line, in mm.
type Line = Vec<(f64, Piece)>;

/// How high above the baseline `line` goes, in mm, if text goes `text_height`.
fn ascent(line: &Line, text_height: f64) -> f64 {
    line.iter().fold(text_height, |highest, (_, piece)| match piece {
        Piece::Text(..) => highest,
        Piece::Picture { height, below, .. } => highest.max(height - below),
    })
}

/// How far below the baseline the pictures in `line` go, in mm.
fn descent(line: &Line) -> f64 {
    line.iter().fold(0.0, |lowest, (_, piece)| match piece {
        Piece::Text(..) => lowest,
        Piece::Picture { below, .. } => below.max(lowest),
    })
}

/// A paragraph: words wrapped into lines, which can go over several pages.
struct Text {
    words: Vec<Word>,
    lines: Option<std::vec::IntoIter<Line>>,
    next: Option<Line>,
    started: bool,
    size: u8,
    code_font: CodeFont,
    aligned: Alignment,
    /// Space before and after, in mm.
    above: f64,
    below: f64,
    drop: Drop,
}

/// How much lower the text in the first line of a paragraph is than usual, in mm,
/// because of a picture next to it. A list mark goes down as much.
type Drop = Rc<Cell<f64>>;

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
            // Text starts below the top of a picture that is higher.
            let y = used + self.above + ascent(&line, glyph_height) - glyph_height;
            let below = descent(&line);
            if y + glyph_height + below > height {
                self.next = Some(line);
                break;
            }
            if !std::mem::replace(&mut self.started, true) {
                self.drop.set(ascent(&line, glyph_height) - glyph_height);
            }
            self.above = 0.0;
            let free = || (f64::from(area.size().width) - width(fonts, &line, self.size)).max(0.0);
            let left = match self.aligned {
                Alignment::Center => free() / 2.0,
                Alignment::Right => free(),
                Alignment::Left | Alignment::None => 0.0,
            };
            let mut area = area.clone();
            area.add_offset(Position::new(left, 0));
            draw_line(fonts, &area, line, y, glyph_height, self.size)?;
            used = y + line_height.max(glyph_height + below);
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

/// How wide a line is without the space at its end, in mm.
fn width(fonts: &Fonts<'_>, line: &Line, size: u8) -> f64 {
    let ends = line.iter().map(|(x, piece)| match piece {
        Piece::Text(text, _) if text.trim_end().is_empty() => 0.0,
        Piece::Text(text, look) => x + fonts.width(text.trim_end(), *look, size),
        Piece::Picture { width, .. } => x + width,
    });
    ends.fold(0.0, f64::max)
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
            Piece::Picture { raster, width, height, below } => {
                raster.draw(area, x, baseline + below, width, height);
            }
        }
    }
    Ok(())
}

/// Break `words` into lines at most `width` mm wide. A word that doesn't fit on a
/// line of its own is broken wherever the line ends, and a picture is made smaller.
/// There is always a line, so an empty paragraph takes up space.
fn wrap(fonts: &Fonts<'_>, mut words: Vec<Word>, size: u8, width: f64) -> Vec<Line> {
    for piece in words.iter_mut().flat_map(|word| &mut word.pieces) {
        if let Piece::Picture { width: own, height, below, .. } = piece {
            let before = *own;
            (*own, *height) = fit((*own, *height), (width, MAX_PICTURE_HEIGHT));
            *below *= *own / before;
        }
    }
    let piece_width = |piece: &Piece| match piece {
        Piece::Text(text, look) => fonts.width(text, *look, size),
        Piece::Picture { width, .. } => *width,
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
    writer: &'a Writer<'a>,
    words: Vec<Word>,
    /// Font size.
    size: u8,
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

    /// A formula stays together with what is right next to it, like a comma.
    fn push_formula(&mut self, formula: &Formula) -> Option<()> {
        let raster = self.writer.raster(&formula.drawing.data)?;
        let em = f64::from(self.size) * MM_PER_POINT;
        let (width, height) = (formula.drawing.width * em, formula.drawing.height * em);
        self.word().pieces.push(Piece::Picture { raster, width, height, below: formula.below * em });
        Some(())
    }

    /// Lines may break before and after a picture.
    fn push_picture(&mut self, raster: Raster, width: f64, height: f64, below: f64) {
        self.word().pieces.push(Piece::Picture { raster, width, height, below });
        self.ended = true;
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
                    let glyph = self.writer.images.glyphs.get(grapheme);
                    if let Some(raster) = glyph.and_then(|png| self.writer.raster(png)) {
                        let em = f64::from(self.size) * MM_PER_POINT;
                        let height = GLYPH_HEIGHT * em;
                        let width = height * raster.width / raster.height;
                        self.push_picture(raster, width, height, GLYPH_BELOW_BASELINE * em);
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

struct Writer<'a> {
    images: &'a Images,
    /// The images that are shown so far.
    rasters: RefCell<Rasters>,
    /// The fonts that the text so far needs.
    used: RefCell<HashSet<Face>>,
    code_font: CodeFont,
    /// Only to look up which characters the code font has.
    code_glyphs: FontCache,
}

impl<'a> Writer<'a> {
    fn new(images: &'a Images) -> AppResult<Self> {
        Ok(Self {
            images,
            rasters: RefCell::default(),
            used: RefCell::default(),
            code_font: CodeFont::default(),
            code_glyphs: FontCache::new(code_font_family(false)?),
        })
    }

    /// None if the image can't be read: the text it stands for is shown instead.
    fn raster(&self, data: &'a [u8]) -> Option<Raster> {
        self.rasters.borrow_mut().add(data)
    }

    fn can_show_as_code(&self, text: &str) -> bool {
        let font = self.code_glyphs.default_font_family().regular;
        text.is_ascii() || text.chars().all(|c| has_glyph(&self.code_glyphs, font, c))
    }

    fn text(&self, spans: &[Span], size: u8, heading: bool, quote: bool) -> Text {
        let mut words =
            WordBuilder { writer: self, words: Vec::new(), size, ended: false };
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
            let formula = self.images.formulas.get(&span.text).filter(|_| span.formula);
            let is_drawn = formula.and_then(|formula| words.push_formula(formula)).is_some();
            let picture = span.picture.as_ref().and_then(|picture| {
                let drawing = self.images.pictures.get(&picture.path)?;
                Some((self.raster(&drawing.data)?, drawing.size_for(picture)))
            });
            match picture {
                Some((raster, (width, height))) => {
                    words.ended = true;
                    words.push_picture(raster, width * MM_PER_PIXEL, height * MM_PER_PIXEL, 0.0);
                }
                None if is_drawn => {}
                None => words.push(&span.text, look),
            }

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
            started: false,
            size,
            code_font: self.code_font.clone(),
            aligned: Alignment::None,
            above: 0.0,
            below: 0.0,
            drop: Drop::default(),
        }
    }

    /// `inner` is for blocks within a list or quote, which are set closer. `drop` is
    /// for the first line, if it is text.
    fn layout(&self, blocks: &[Block], inner: bool, quote: bool, drop: &Drop) -> AppResult<LinearLayout> {
        let mut out = LinearLayout::vertical();
        let gap = if inner { 1.5 } else { 4.0 };
        for (i, block) in blocks.iter().enumerate() {
            let drop = if i == 0 { drop.clone() } else { Drop::default() };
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
                    out.push(Text { above, below, drop, ..self.text(spans, size, true, quote) });
                }
                Block::Para(spans) => {
                    out.push(Text { below: gap, drop, ..self.text(spans, BODY_SIZE, false, quote) });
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
                        let drop = Drop::default();
                        out.push(Indented {
                            inner: self.layout(content, true, quote, &drop)?,
                            left,
                            drop,
                            bar: false,
                            mark: Some(self.text(&[mark], BODY_SIZE, false, false)),
                        });
                    }
                    if !inner {
                        out.push(Space(2.5));
                    }
                }
                Block::Quote(blocks) | Block::Callout(blocks) => {
                    let quote = quote || matches!(block, Block::Quote(_));
                    out.push(Indented {
                        inner: self.layout(blocks, true, quote, &Drop::default())?,
                        left: 5.0,
                        drop: Drop::default(),
                        bar: true,
                        mark: None,
                    });
                    out.push(Space(gap));
                }
                Block::Code { text, mermaid } => {
                    let diagram = self.images.diagrams.get(text.trim()).filter(|_| *mermaid);
                    let raster = diagram.and_then(|diagram| self.raster(&diagram.data));
                    if let (Some(diagram), Some(raster)) = (diagram, raster) {
                        let width = diagram.width * MM_PER_PIXEL;
                        let height = diagram.height * MM_PER_PIXEL;
                        out.push(Diagram { raster, width, height, done: false });
                        out.push(Space(gap));
                        continue;
                    }
                    let mut lines = LinearLayout::vertical();
                    for line in text.lines() {
                        let span = Span { text: line.to_string(), code: true, ..Span::default() };
                        lines.push(self.text(&[span], CODE_SIZE, false, false));
                    }
                    out.push(Indented { inner: lines, left: 4.0, drop: Drop::default(), bar: false, mark: None });
                    out.push(Space(gap));
                }
                Block::Formula(text) => {
                    let is_drawn = self.images.formulas.contains_key(text);
                    let span = Span { text: text.clone(), formula: true, ..Span::default() };
                    let aligned = if is_drawn { Alignment::Center } else { Alignment::None };
                    let text = self.text(&[span], BODY_SIZE, false, false);
                    out.push(Text { below: gap, aligned, drop, ..text });
                }
                Block::Rule => {
                    out.push(Rule);
                    out.push(Space(gap));
                }
                Block::Table { aligned, header, rows } => {
                    if let Some(table) = self.table(aligned, header, rows)? {
                        out.push(table);
                        out.push(Space(gap));
                    }
                }
            }
        }
        Ok(out)
    }

    fn table(&self, aligned: &[Alignment], header: &Row, rows: &[Row]) -> AppResult<Option<TableLayout>> {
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
                let aligned = aligned.get(column).copied().unwrap_or(Alignment::None);
                let text = Text { aligned, ..self.text(spans, BODY_SIZE, bold, false) };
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
    /// How far down the mark goes.
    drop: Drop,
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
                let mut beside = area.clone();
                beside.add_margins(Margins::trbl(self.drop.get(), 0, 0, 0));
                if mark.render(context, beside, style)?.has_more {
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
struct Diagram {
    raster: Raster,
    /// Its size where there is room for it, in mm.
    width: f64,
    height: f64,
    done: bool,
}

impl Element for Diagram {
    fn render(
        &mut self,
        _context: &Context,
        area: Area<'_>,
        _style: Style,
    ) -> Result<RenderResult, genpdf::error::Error> {
        if self.done {
            return Ok(RenderResult { size: Size::new(0, 0), has_more: false });
        }
        let room = f64::from(area.size().width);
        let (width, height) = fit((self.width, self.height), (room, MAX_PICTURE_HEIGHT));
        if f64::from(area.size().height) + 0.5 < height {
            return Ok(RenderResult { size: Size::new(0, area.size().height), has_more: true });
        }
        self.raster.draw(&area, (room - width) / 2.0, height, width, height);
        self.done = true;
        Ok(RenderResult { size: Size::new(width, height), has_more: false })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export::blocks::Picture;
    use crate::export::Drawing;

    fn encoded(width: u32, height: u32, format: image::ImageOutputFormat) -> Vec<u8> {
        let mut data = Vec::new();
        let image = image::DynamicImage::new_rgb8(width, height);
        image.write_to(&mut std::io::Cursor::new(&mut data), format).unwrap();
        data
    }

    /// An emoji, a photo of 400 × 300 pixels on the screen, and an icon of 16.
    fn images() -> Images {
        use image::ImageOutputFormat::{Jpeg, Png};
        let mut images = Images::default();
        images.glyphs.insert("🎉".into(), encoded(10, 10, Png));
        let drawing = |data, width, height| Drawing { data, width, height };
        images.pictures.insert("photo.jpg".into(), drawing(encoded(80, 60, Jpeg(80)), 400.0, 300.0));
        images.pictures.insert("icon.png".into(), drawing(encoded(32, 32, Png), 16.0, 16.0));
        images
    }

    fn picture(path: &str, alt: &str) -> Span {
        let picture = Picture { path: path.into(), width: None, height: None };
        Span { picture: Some(picture), ..span(alt) }
    }

    /// Lines of text as laid out `width` mm wide; pictures show as "@".
    fn lines(spans: &[Span], width: f64) -> Vec<String> {
        let images = images();
        let writer = Writer::new(&images).unwrap();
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
                        Piece::Picture { .. } => "@",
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
    fn pictures_are_part_of_the_text() {
        let icon = || picture("icon.png", "icon");
        assert_eq!(lines(&[span("a "), icon(), span(" b")], 100.0), ["a @ b"]);
        // 400 pixels are 106 mm.
        let photo = || picture("photo.jpg", "photo");
        assert_eq!(lines(&[span("a "), photo(), span(" "), photo(), span("b")], 170.0), ["a @ ", "@b"]);
        assert_eq!(lines(&[span("a"), photo(), span("b")], 50.0), ["a", "@", "b"]);
        // One that couldn't be drawn.
        assert_eq!(lines(&[span("a "), picture("x.png", "opis slike")], 100.0), ["a opis slike"]);

        let images = images();
        let writer = Writer::new(&images).unwrap();
        let cache = FontCache::new(font_family(|_| false).unwrap());
        let fonts = Fonts { cache: &cache, code: None };
        let sizes = |span: Span, width: f64| -> Vec<(f64, f64, f64)> {
            let words = writer.text(&[span], BODY_SIZE, false, false).words;
            let lines = wrap(&fonts, words, BODY_SIZE, width);
            let size = |(_, piece): &(f64, Piece)| match piece {
                Piece::Picture { width, height, .. } => Some((width.round(), height.round())),
                Piece::Text(..) => None,
            };
            let sizes = |line: &Line| {
                line.iter().filter_map(size).map(|(w, h)| (w, h, ascent(line, 5.0).round())).collect::<Vec<_>>()
            };
            lines.iter().flat_map(sizes).collect()
        };
        assert_eq!(sizes(photo(), 170.0), [(106.0, 79.0, 79.0)]);
        assert_eq!(sizes(photo(), 40.0), [(40.0, 30.0, 30.0)]);
        assert_eq!(sizes(icon(), 170.0), [(4.0, 4.0, 5.0)]);
        let tall = Picture { path: "photo.jpg".into(), width: Some(100), height: Some(5000) };
        assert_eq!(sizes(Span { picture: Some(tall), ..span("") }, 170.0), [(5.0, 240.0, 240.0)]);
    }

    #[test]
    fn formulas_are_as_big_as_the_text_and_stand_on_its_line() {
        let mut images = images();
        let data = std::mem::take(&mut images.pictures.get_mut("icon.png").unwrap().data);
        let drawing = Drawing { data, width: 10.0, height: 2.0 };
        images.formulas.insert("$a$".into(), Formula { drawing, below: 0.5 });
        let writer = Writer::new(&images).unwrap();
        let cache = FontCache::new(font_family(|_| false).unwrap());
        let fonts = Fonts { cache: &cache, code: None };
        let formula = Span { formula: true, ..span("$a$") };
        let em = 12.0 * MM_PER_POINT;
        for (room, scale) in [(100.0, 1.0), (5.0 * em, 0.5)] {
            let words = writer.text(&[formula.clone(), span(", b")], BODY_SIZE, false, false).words;
            assert_eq!(words.len(), 2, "the comma stays next to it");
            let lines = wrap(&fonts, words, BODY_SIZE, room);
            let Piece::Picture { width, height, below, .. } = &lines[0][0].1 else { panic!("no formula") };
            for (is, wanted) in [(width, 10.0), (height, 2.0), (below, 0.5)] {
                assert!((is - wanted * em * scale).abs() < 0.001, "{is} {wanted}");
            }
            assert!((descent(&lines[0]) - 0.5 * em * scale).abs() < 0.001);
        }
    }

    #[test]
    fn a_list_mark_is_next_to_the_text_of_its_line() {
        let images = images();
        let writer = Writer::new(&images).unwrap();
        let cache = FontCache::new(font_family(|_| false).unwrap());
        let text_height = f64::from(cache.default_font_family().regular.glyph_height(BODY_SIZE));
        let drop_for = |spans: Vec<Span>| {
            let drop = Drop::default();
            let mut doc = genpdf::Document::new(font_family(|_| false).unwrap());
            doc.push(writer.layout(&[Block::Para(spans)], true, false, &drop).unwrap());
            doc.render(&mut Vec::new()).unwrap();
            drop.get()
        };
        assert_eq!(drop_for(vec![span("a")]), 0.0);
        assert_eq!(drop_for(vec![span("a "), picture("icon.png", "")]), 0.0);
        let photo = 300.0 * MM_PER_PIXEL;
        let drop = drop_for(vec![span("a "), picture("photo.jpg", "")]);
        assert!((drop - (photo - text_height)).abs() < 0.001, "{drop}");
        // Only the first line counts.
        assert_eq!(drop_for(vec![span("a\n"), picture("photo.jpg", "")]), 0.0);
    }

    #[test]
    fn each_image_is_in_the_file_once() {
        use lopdf::Object;
        let images = images();
        let (photo, icon) = (|| picture("photo.jpg", ""), || picture("icon.png", ""));
        // Enough for several pages, and in all kinds of places.
        let mut blocks: Vec<Block> = (0..6).map(|_| Block::Para(vec![photo(), icon(), span("🎉🎉")])).collect();
        blocks.push(Block::Heading(1, vec![photo()]));
        blocks.push(Block::Table { aligned: vec![Alignment::Right], header: vec![vec![icon()]], rows: vec![vec![vec![photo()]]; 5] });
        blocks.push(Block::Quote(vec![Block::Para(vec![photo()])]));
        let pdf = render(&[blocks], &images).unwrap();

        let doc = lopdf::Document::load_mem(&pdf).unwrap();
        assert!(doc.get_pages().len() > 3);
        let mut found: Vec<(i64, i64, Vec<u8>)> = doc
            .objects
            .values()
            .filter_map(|object| object.as_stream().ok())
            .filter(|stream| stream.dict.get(b"Subtype").and_then(Object::as_name_str).is_ok_and(|name| name == "Image"))
            .map(|stream| {
                let size = |key: &[u8]| stream.dict.get(key).unwrap().as_i64().unwrap();
                (size(b"Width"), size(b"Height"), stream.content.clone())
            })
            .collect();
        found.sort();
        assert_eq!(found.iter().map(|&(w, h, _)| (w, h)).collect::<Vec<_>>(), [(10, 10), (32, 32), (80, 60)]);
        assert_eq!(found[2].2, images.pictures["photo.jpg"].data); // the JPEG as it was

        // Everything a page refers to is there.
        let mut doc = doc;
        for id in doc.traverse_objects(|_| {}) {
            assert!(doc.objects.contains_key(&id), "{id:?}");
        }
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
        let images = Images::default();
        let writer = Writer::new(&images).unwrap();
        let mut inner = LinearLayout::vertical();
        inner.push(Text { below: 1.5, ..writer.text(&[span("item")], BODY_SIZE, false, false) });
        let mark = Some(writer.text(&[span("•")], BODY_SIZE, false, false));
        let mut doc = genpdf::Document::new(font_family(|_| true).unwrap());
        doc.push(PageEnd(Indented { inner, left: 6.0, drop: Drop::default(), bar: false, mark }));
        doc.render(&mut Vec::new()).unwrap();
    }

    #[test]
    fn only_the_fonts_in_use_are_in_the_file() {
        let fonts_in = |md: &str| {
            let blocks = crate::export::blocks::to_blocks(md, &|_| None);
            let pdf = render(&[blocks], &Images::default()).unwrap();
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
        let images = Images::default();
        let writer = Writer::new(&images).unwrap();
        let code = |text: &str| Span { code: true, ..span(text) };
        let mut cache = FontCache::new(font_family(|_| false).unwrap());
        let family = cache.add_font_family(code_font_family(false).unwrap());
        let fonts = Fonts { cache: &cache, code: Some(family) };
        let width = |text: &str| {
            let words = writer.text(&[code(text)], CODE_SIZE, false, false).words;
            let pieces = words.iter().flat_map(|word| &word.pieces);
            pieces.map(|piece| match piece {
                Piece::Text(text, look) => fonts.width(text, *look, CODE_SIZE),
                Piece::Picture { .. } => 0.0,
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
                Piece::Picture { .. } => None,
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
