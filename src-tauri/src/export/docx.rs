//! Blocks → Word (.docx), with real heading styles, numbered lists and links.

use std::io::Cursor;

use docx_rs::*;
use pulldown_cmark::Alignment;

use super::blocks::{Block, Cell, Item, Row, Span};
use super::finish::Page;
use super::{fit, Drawing, Fonts, Formula, Images, Options};
use crate::error::{AppError, AppResult};

/// Left indent per level of list or quote, in twentieths of a point.
const STEP: i32 = 425;
/// Word has nine list levels.
const LIST_LEVELS: usize = 9;
const BULLETS: usize = 2; // 1 is docx-rs's own default numbering
const NUMBERS: usize = 3;

/// What Word leaves empty at the sides of a table cell.
const CELL_MARGINS: i32 = 2 * 108;
/// How many times as big as the text headings are.
const HEADING_SIZES: [f64; 6] = [1.8, 1.5, 1.3, 1.2, 1.1, 1.1];
/// The deepest headings that the list of contents has.
const CONTENTS_LEVELS: u8 = 3;
/// Twentieths of a point in a CSS pixel, and Word's unit for pictures.
const PIXEL: f64 = 15.0;
const EMU_PER_PIXEL: f64 = 9525.0;

/// A length in points, in twentieths of a point.
fn twips(points: f64) -> i32 {
    (points * 20.0).round() as i32
}

/// The size of text or of a heading, in half-points.
fn half_points(points: f64) -> usize {
    (points * 2.0).round().max(2.0) as usize
}

pub fn render(notes: &[Vec<Block>], options: &Options, images: &Images) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    build(notes, options, images)
        .pack(Cursor::new(&mut buf))
        .map_err(|e| AppError::Export(format!("DOCX build failed: {e}")))?;
    Ok(buf)
}

fn build(notes: &[Vec<Block>], options: &Options, images: &Images) -> XMLDocx {
    let Page { width, height, top, right, bottom, left } = options.page;
    let mut writer = Writer {
        images,
        out: Vec::new(),
        ordered_lists: Vec::new(),
        room: (twips(width - left - right), twips(height - top - bottom)),
        size: options.font_size,
        code_font: run_fonts(&options.fonts.code),
        headings: options.contents.then(Vec::new),
    };
    for (i, note) in notes.iter().enumerate() {
        let start = writer.out.len();
        writer.blocks(note, Place::default());
        if options.new_page && i > 0 {
            writer.start_page(start);
        }
    }
    if let Some(headings) = writer.headings.take().filter(|headings| !headings.is_empty()) {
        if options.new_page {
            writer.start_page(0);
        }
        let list = writer.contents(&headings);
        writer.out.splice(0..0, list);
    }

    let mut docx = Docx::new()
        .page_size(twips(width) as u32, twips(height) as u32)
        .page_margin(
            PageMargin::new()
                .top(twips(top))
                .right(twips(right))
                .bottom(twips(bottom))
                .left(twips(left))
                .header(twips(top / 2.0))
                .footer(twips(bottom / 2.0 - 6.0).max(0)),
        )
        .default_fonts(run_fonts(&options.fonts.text))
        .default_size(half_points(options.font_size))
        .add_abstract_numbering(numbering(BULLETS, None))
        .add_numbering(Numbering::new(BULLETS, BULLETS));
    if width > height {
        docx = docx.page_orient(PageOrientationType::Landscape);
    }
    if options.page_numbers {
        let number = Paragraph::new().align(AlignmentType::Center).add_page_num(PageNum::new());
        docx = docx.footer(Footer::new().add_paragraph(number));
    }
    for style in styles(options.font_size, &options.fonts) {
        docx = docx.add_style(style);
    }
    for (i, &start) in writer.ordered_lists.iter().enumerate() {
        // Each list counts on its own, from its own first number. (Overriding the
        // start of a shared definition is shorter, but not every app reads that.)
        docx = docx
            .add_abstract_numbering(numbering(NUMBERS + i, Some(start)))
            .add_numbering(Numbering::new(NUMBERS + i, NUMBERS + i));
    }
    for part in writer.out {
        docx = match part {
            Part::Paragraph(p) => docx.add_paragraph(*p),
            Part::Table(t) => docx.add_table(*t),
        };
    }
    let mut file = docx.build();
    correct_pictures(&mut file);
    lower_formulas(&mut file);
    file
}

/// docx-rs gives every picture the same number, which some versions of Word take
/// for damage, and names every file `.png`.
fn correct_pictures(file: &mut XMLDocx) {
    let is_jpeg = |data: &[u8]| matches!(image::guess_format(data), Ok(image::ImageFormat::Jpeg));
    let types: String = file
        .media
        .iter()
        .filter(|(_, data)| is_jpeg(data))
        .map(|(id, _)| {
            format!(r#"<Override PartName="/word/media/{id}.png" ContentType="image/jpeg" />"#)
        })
        .collect();
    if let (false, Ok(xml)) = (types.is_empty(), std::str::from_utf8(&file.content_type)) {
        file.content_type = xml.replace("</Types>", &format!("{types}</Types>")).into_bytes();
    }

    const NUMBER: &str = r#"<wp:docPr id=""#;
    if let (false, Ok(xml)) = (file.media.is_empty(), std::str::from_utf8(&file.document)) {
        let same = format!("{NUMBER}1\"");
        let mut parts = xml.split(&same);
        let mut out = parts.next().unwrap_or_default().to_string();
        for (i, part) in parts.enumerate() {
            out.push_str(&format!("{NUMBER}{}\"{part}", i + 1));
        }
        file.document = out.into_bytes();
    }
}

/// docx-rs can't move text up or down, so [`Writer::formula`] marks formulas with
/// another property that takes a number, and that nothing else here has.
fn lower_formulas(file: &mut XMLDocx) {
    if let Ok(xml) = std::str::from_utf8(&file.document) {
        file.document = xml.replace("<w:spacing w:val=", "<w:position w:val=").into_bytes();
    }
}

/// Word's built-in heading and quote styles (it knows them by name, so they show
/// up in its navigation and tables of contents), plus one for code.
fn styles(font_size: f64, fonts: &Fonts) -> Vec<Style> {
    let mut styles: Vec<Style> = HEADING_SIZES
        .into_iter()
        .enumerate()
        .map(|(i, size)| {
            let mut style = Style::new(format!("Heading{}", i + 1), StyleType::Paragraph)
                .name(format!("heading {}", i + 1))
                .based_on("Normal")
                .next("Normal")
                .bold()
                .fonts(run_fonts(&fonts.headings))
                .size(half_points(size * font_size))
                .line_spacing(LineSpacing::new().before(240).after(120))
                .outline_lvl(i);
            style.paragraph_property = style.paragraph_property.keep_next(true);
            style
        })
        .collect();
    styles.push(Style::new("Quote", StyleType::Paragraph).name("Quote").based_on("Normal").italic());
    styles.push(
        Style::new("Code", StyleType::Paragraph).name("Code").based_on("Normal").fonts(run_fonts(&fonts.code)),
    );
    styles
}

fn run_fonts(name: &str) -> RunFonts {
    // Word picks the font by script: "č" isn't in the `ascii` range.
    RunFonts::new().ascii(name).hi_ansi(name).cs(name)
}

/// The look of a list at each level. `start` is the first number of an ordered one.
fn numbering(id: usize, start: Option<usize>) -> AbstractNumbering {
    (0..LIST_LEVELS).fold(AbstractNumbering::new(id), |list, level| {
        let (format, text) = match (start.is_some(), level % 3) {
            (true, _) => ("decimal", format!("%{}.", level + 1)),
            (false, 0) => ("bullet", "•".to_string()),
            (false, 1) => ("bullet", "◦".to_string()),
            (false, _) => ("bullet", "▪".to_string()),
        };
        list.add_level(
            Level::new(
                level,
                Start::new(start.unwrap_or(1)),
                NumberFormat::new(format),
                LevelText::new(text),
                LevelJc::new("left"),
            )
            .indent(
                Some(STEP * (level as i32 + 1)),
                Some(SpecialIndentType::Hanging(STEP)),
                None,
                None,
            ),
        )
    })
}

/// Where a block sits: how far in, how many lists deep, and in a quote or not.
#[derive(Clone, Copy, Default, PartialEq)]
struct Place {
    indent: i32,
    lists: usize,
    quote: bool,
}

enum Part {
    Paragraph(Box<Paragraph>),
    Table(Box<Table>),
}

struct Writer<'a> {
    images: &'a Images,
    out: Vec<Part>,
    /// First number of each ordered list so far.
    ordered_lists: Vec<usize>,
    /// Room for text on a page (its width and height), in twentieths of a point.
    room: (i32, i32),
    /// Of the text, in points.
    size: f64,
    code_font: RunFonts,
    /// The headings so far, if there will be a list of them.
    headings: Option<Vec<(u8, String)>>,
}

impl Writer<'_> {
    /// The picture of a span, if it has one, at most `room` wide.
    fn picture(&self, span: &Span, room: i32) -> Option<Run> {
        let picture = span.picture.as_ref()?;
        let drawing = self.images.pictures.get(&picture.path)?;
        self.picture_run(drawing, drawing.size_for(picture), room)
    }

    /// The drawing of a formula, if there is one, next to text of `size` points.
    fn formula(&self, text: &str, size: f64, room: i32) -> Option<Run> {
        let Formula { drawing, below } = self.images.formulas.get(text)?;
        let em = size * 20.0 / PIXEL;
        let own = (drawing.width * em, drawing.height * em);
        let shown = self.fit_page(own, room);
        // In half-points.
        let below = (below * size * 2.0 * shown.1 / own.1).round() as i32;
        let run = self.picture_run(drawing, own, room)?;
        Some(if below > 0 { run.character_spacing(-below) } else { run })
    }

    /// A picture of `size` (in CSS pixels), but at most `room` wide and a page high.
    fn picture_run(&self, drawing: &Drawing, size: (f64, f64), room: i32) -> Option<Run> {
        use image::ImageFormat::{Jpeg, Png};
        image::guess_format(&drawing.data).ok().filter(|format| matches!(format, Png | Jpeg))?;
        let (width, height) = self.fit_page(size, room);
        let emu = |pixels: f64| (pixels * EMU_PER_PIXEL).round().max(1.0) as u32;
        let pic = Pic::new_with_dimensions(drawing.data.clone(), 1, 1).size(emu(width), emu(height));
        Some(Run::new().add_image(pic))
    }

    /// `size`, made smaller if that takes to fit on a page, with `room` for its width.
    fn fit_page(&self, size: (f64, f64), room: i32) -> (f64, f64) {
        // A line of text must fit below it, or Word may cut it off.
        fit(size, (f64::from(room.max(STEP)) / PIXEL, f64::from(self.room.1) / PIXEL - 40.0))
    }

    /// Start a new page before the part at `index`.
    fn start_page(&mut self, index: usize) {
        match self.out.get_mut(index) {
            Some(Part::Paragraph(p)) => {
                **p = std::mem::replace(&mut **p, Paragraph::new()).page_break_before(true);
            }
            _ => self.out.insert(index, Part::Paragraph(Box::new(Paragraph::new().page_break_before(true)))),
        }
    }

    /// A list of `headings`, each a link to its place.
    fn contents(&self, headings: &[(u8, String)]) -> Vec<Part> {
        let title = Run::new()
            .add_text("Contents")
            .bold()
            .size(half_points(HEADING_SIZES[0] * self.size));
        let title = Paragraph::new().line_spacing(LineSpacing::new().after(160)).add_run(title);
        let highest = headings.iter().map(|(level, _)| *level).min().unwrap_or(1);
        let line = |(index, (level, text)): (usize, &(u8, String))| {
            let link = Hyperlink::new(bookmark(index), HyperlinkType::Anchor).add_run(text_run(text));
            let p = Paragraph::new().line_spacing(LineSpacing::new().after(60)).add_hyperlink(link);
            indented(p, STEP * i32::from(level - highest))
        };
        std::iter::once(title)
            .chain(headings.iter().enumerate().map(line))
            .map(|p| Part::Paragraph(Box::new(p)))
            .collect()
    }

    fn paragraph(&mut self, p: Paragraph) {
        self.out.push(Part::Paragraph(Box::new(p)));
    }

    fn blocks(&mut self, blocks: &[Block], place: Place) {
        for block in blocks {
            match block {
                Block::Heading(..) | Block::Para(_) => {
                    let mut p = self.fill_paragraph(Paragraph::new(), block, place);
                    if let (Block::Heading(level, spans), Some(headings)) = (block, &mut self.headings) {
                        let text: String = spans.iter().map(|span| span.text.as_str()).collect();
                        if *level <= CONTENTS_LEVELS && place == Place::default() && !text.trim().is_empty() {
                            let index = headings.len();
                            headings.push((*level, text.trim().to_string()));
                            p = p.add_bookmark_start(index + 1, bookmark(index)).add_bookmark_end(index + 1);
                        }
                    }
                    self.paragraph(indented(p, place.indent));
                }
                Block::List { start, items } => self.list(*start, items, place),
                Block::Quote(inner) => {
                    self.blocks(inner, Place { indent: place.indent + STEP, quote: true, ..place });
                }
                Block::Callout(inner) => {
                    self.blocks(inner, Place { indent: place.indent + STEP, ..place });
                }
                Block::Code { text, mermaid } => {
                    let diagram = self.images.diagrams.get(text.trim()).filter(|_| *mermaid);
                    let picture = diagram.and_then(|diagram| {
                        self.picture_run(diagram, (diagram.width, diagram.height), self.room.0 - place.indent)
                    });
                    if let Some(picture) = picture {
                        let p = Paragraph::new().line_spacing(LineSpacing::new().after(160));
                        self.paragraph(indented(p.add_run(picture), place.indent));
                        continue;
                    }
                    let last = text.lines().count().saturating_sub(1);
                    for (i, line) in text.lines().enumerate() {
                        let after = if i == last { 120 } else { 0 };
                        let p = Paragraph::new()
                            .style("Code")
                            .line_spacing(LineSpacing::new().after(after));
                        let p = add_text(p, line, &|run| run);
                        self.paragraph(indented(p, place.indent));
                    }
                }
                Block::Formula(text) => {
                    let p = Paragraph::new().line_spacing(LineSpacing::new().after(160));
                    let p = match self.formula(text, self.size, self.room.0 - place.indent) {
                        // Alone on its line, it needn't be lower.
                        Some(mut formula) => {
                            formula.run_property.character_spacing = None;
                            p.add_run(formula).align(AlignmentType::Center)
                        }
                        None => add_text(p, text, &|run| run),
                    };
                    self.paragraph(indented(p, place.indent));
                }
                Block::Rule => {
                    let mut p = Paragraph::new().line_spacing(LineSpacing::new().after(120));
                    let line = ParagraphBorder::new(ParagraphBorderPosition::Bottom);
                    p.property = p.property.set_borders(
                        ParagraphBorders::with_empty().set(line.size(6).color("999999")),
                    );
                    self.paragraph(indented(p, place.indent));
                }
                Block::Table { aligned, header, rows } => self.table(aligned, header, rows, place),
            }
        }
    }

    fn list(&mut self, start: Option<u64>, items: &[Item], place: Place) {
        let level = place.lists.min(LIST_LEVELS - 1);
        let number_id = match start {
            None => BULLETS,
            Some(start) => {
                self.ordered_lists.push(start as usize);
                NUMBERS + self.ordered_lists.len() - 1
            }
        };
        let inner = Place { indent: place.indent + STEP, lists: place.lists + 1, ..place };

        for item in items {
            // The bullet goes on the item's first paragraph, or on an empty one.
            let (first, rest) = match item.blocks.split_first() {
                Some((first @ (Block::Heading(..) | Block::Para(_)), rest)) => (Some(first), rest),
                _ => (None, &item.blocks[..]),
            };
            let empty = Block::Para(Vec::new());
            let mut p = Paragraph::new();
            match item.task {
                Some(done) => {
                    let mark = if done { "☑" } else { "☐" };
                    p = p
                        .add_tab(Tab::new().val(TabValueType::Left).pos(inner.indent as usize))
                        .add_run(Run::new().add_text(mark).add_tab());
                }
                None => p = p.numbering(NumberingId::new(number_id), IndentLevel::new(level)),
            }
            let p = self.fill_paragraph(p, first.unwrap_or(&empty), inner);
            self.paragraph(p.indent(
                Some(inner.indent),
                Some(SpecialIndentType::Hanging(STEP)),
                None,
                None,
            ));
            self.blocks(rest, inner);
        }
    }

    fn table(&mut self, aligned: &[Alignment], header: &Row, rows: &[Row], place: Place) {
        let columns = rows.iter().chain([header]).map(Vec::len).max().unwrap_or(0).max(1) as i32;
        let room = (self.room.0 - place.indent) / columns - CELL_MARGINS;
        let cell = |(column, spans): (usize, &Cell), bold: bool| {
            let style = |run: Run| if bold { run.bold() } else { run };
            let p = match aligned.get(column) {
                Some(Alignment::Center) => Paragraph::new().align(AlignmentType::Center),
                Some(Alignment::Right) => Paragraph::new().align(AlignmentType::Right),
                _ => Paragraph::new(),
            };
            let p = self.add_spans(p, spans, (self.size, room), &style);
            TableCell::new().add_paragraph(p)
        };
        let mut table_rows = Vec::new();
        if !header.is_empty() {
            table_rows.push(TableRow::new(header.iter().enumerate().map(|c| cell(c, true)).collect()));
        }
        for row in rows {
            table_rows.push(TableRow::new(row.iter().enumerate().map(|c| cell(c, false)).collect()));
        }
        if !table_rows.is_empty() {
            let table = Table::new(table_rows).indent(place.indent);
            self.out.push(Part::Table(Box::new(table)));
            // Word joins two tables that have no paragraph between them.
            self.paragraph(Paragraph::new());
        }
    }

    /// Put a heading's or paragraph's style and text into `p`.
    fn fill_paragraph(&self, p: Paragraph, block: &Block, place: Place) -> Paragraph {
        let room = self.room.0 - place.indent;
        match block {
            Block::Heading(level, spans) => {
                let size = HEADING_SIZES[usize::from(*level).clamp(1, 6) - 1] * self.size;
                let p = p.style(&format!("Heading{level}"));
                self.add_spans(p, spans, (size, room), &|run| run)
            }
            Block::Para(spans) => {
                let after = if place.lists > 0 { 60 } else { 160 };
                let mut p = p.line_spacing(LineSpacing::new().after(after));
                if place.quote {
                    p = p.style("Quote");
                }
                self.add_spans(p, spans, (self.size, room), &|run| run)
            }
            _ => p,
        }
    }

    fn add_spans(
        &self,
        mut p: Paragraph,
        spans: &[Span],
        (size, room): (f64, i32), // of the text, and for pictures
        style: &dyn Fn(Run) -> Run,
    ) -> Paragraph {
        for span in spans {
            let styled = |run: Run| {
                let mut run = style(run);
                if span.bold {
                    run = run.bold();
                }
                if span.italic {
                    run = run.italic();
                }
                if span.strike {
                    run = run.strike();
                }
                if span.highlight {
                    run = run.highlight("yellow");
                }
                if span.code {
                    run = run.fonts(self.code_font.clone());
                }
                run
            };
            // A picture can't be a link here, so the address follows it.
            let formula = || span.formula.then(|| self.formula(&span.text, size, room)).flatten();
            let picture = self.picture(span, room).or_else(formula);
            let address = span.link.as_ref().map(|url| format!(" ({url})"));
            let text = match &picture {
                Some(_) => address.as_deref().unwrap_or_default(),
                None => &span.text,
            };
            if let Some(picture) = picture {
                p = p.add_run(picture);
            }
            p = match &span.link {
                None if text.is_empty() => p,
                None => add_text(p, text, &styled),
                Some(url) => {
                    let run = text_run(text).color("0563C1").underline("single");
                    p.add_hyperlink(Hyperlink::new(url, HyperlinkType::External).add_run(styled(run)))
                }
            };
        }
        p
    }
}

/// The name of the place where a heading is.
fn bookmark(index: usize) -> String {
    format!("heading{}", index + 1)
}

fn indented(p: Paragraph, indent: i32) -> Paragraph {
    if indent == 0 {
        p
    } else {
        p.indent(Some(indent), None, None, None)
    }
}

fn add_text(p: Paragraph, text: &str, style: &dyn Fn(Run) -> Run) -> Paragraph {
    p.add_run(style(text_run(text)))
}

/// A run with `text`, its tabs and line breaks as Word's own.
fn text_run(text: &str) -> Run {
    let mut run = Run::new();
    for (i, line) in text.split('\n').enumerate() {
        if i > 0 {
            run = run.add_break(BreakType::TextWrapping);
        }
        for (j, part) in line.split('\t').enumerate() {
            if j > 0 {
                run = run.add_tab();
            }
            if !part.is_empty() {
                run = run.add_text(part);
            }
        }
    }
    run
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export::blocks::to_blocks;

    /// `document.xml` and `numbering.xml` for a note.
    fn xml(md: &str) -> (String, String) {
        let docx = build(&[to_blocks(md, &|_| None)], &Options::for_tests("docx"), &Images::default());
        (String::from_utf8(docx.document).unwrap(), String::from_utf8(docx.numberings).unwrap())
    }

    /// Each paragraph with text, and the part of its XML that says how it looks.
    fn paragraph<'a>(document: &'a str, text: &str) -> &'a str {
        document
            .split("<w:p ")
            .find(|p| p.contains(&format!(">{text}</w:t>")))
            .unwrap_or_else(|| panic!("no paragraph with {text}"))
    }

    #[test]
    fn cells_are_aligned_and_callouts_are_not_quotes() {
        let (document, _) = xml("| a | b |\n|:-:|--:|\n| c | d |\n\n> [!note] T\n> in\n\n> q");
        for (text, aligned) in [("a", "center"), ("b", "right"), ("c", "center"), ("d", "right")] {
            assert!(paragraph(&document, text).contains(&format!("<w:jc w:val=\"{aligned}\"")), "{text}");
        }
        assert!(paragraph(&document, "T").contains("<w:b />"));
        assert!(paragraph(&document, "in").contains("<w:ind "));
        assert!(!paragraph(&document, "in").contains("Quote"));
        assert!(paragraph(&document, "q").contains("Quote"));
    }

    #[test]
    fn pictures_keep_their_type_size_and_place() {
        let encoded = |format| {
            let mut data = Vec::new();
            let image = image::DynamicImage::new_rgb8(8, 6);
            image.write_to(&mut Cursor::new(&mut data), format).unwrap();
            Drawing { data, width: 800.0, height: 600.0 }
        };
        let mut images = Images::default();
        images.pictures.insert("a.jpg".into(), encoded(image::ImageOutputFormat::Jpeg(80)));
        images.pictures.insert("b.png".into(), encoded(image::ImageOutputFormat::Png));
        images.pictures.insert("bad.png".into(), Drawing { data: vec![1, 2], width: 1.0, height: 1.0 });
        images.diagrams.insert("graph TD;".into(), encoded(image::ImageOutputFormat::Png));
        let md = "one ![](a.jpg) two\n\n![[b.png|80]]\n\n![broken](bad.png)\n\n\
            - ![](a.jpg)\n\n| ![](a.jpg) | x |\n|---|---|\n\n[![](b.png)](https://x.hr)\n\n\
            ```mermaid\ngraph TD;\n```\n";
        let file = build(&[to_blocks(md, &|src| Some(src.to_string()))], &Options::for_tests("docx"), &images);
        let document = String::from_utf8(file.document).unwrap();

        let after = |start: &str| -> Vec<String> {
            document.split(start).skip(1).map(|rest| rest.split('"').next().unwrap().to_string()).collect()
        };
        assert_eq!(after("<wp:docPr id=\""), ["1", "2", "3", "4", "5", "6"]);
        // In pixels: as wide as the page, 80 as the note says, then what the list and
        // the table cell leave.
        let widths: Vec<i32> =
            after("<wp:extent cx=\"").iter().map(|emu| emu.parse::<i32>().unwrap() / 9525).collect();
        assert_eq!(widths, [566, 80, 538, 269, 566, 566]);
        assert!(document.contains(">broken</w:t>") && document.contains("> (https://x.hr)</w:t>"));
        assert!(!document.contains("graph TD"));

        // The same picture is in the file once, with its true type.
        assert_eq!(file.media.len(), 2);
        let types = String::from_utf8(file.content_type).unwrap();
        let jpeg = &file.media[0].0;
        assert_eq!(types.matches("<Override PartName=\"/word/media/").count(), 1);
        assert!(types.contains(&format!("/word/media/{jpeg}.png\" ContentType=\"image/jpeg\"")));
        assert!(types.ends_with("</Types>"));
    }

    #[test]
    fn headings_use_word_styles() {
        let (document, _) = xml("# One\n\n### Three\n\ntext");
        assert!(paragraph(&document, "One").contains(r#"<w:pStyle w:val="Heading1" />"#));
        assert!(paragraph(&document, "Three").contains(r#"<w:pStyle w:val="Heading3" />"#));
        assert!(!paragraph(&document, "text").contains("Heading"));
    }

    #[test]
    fn lists_use_word_numbering() {
        let (document, numbering) = xml("- a\n\n  5. b\n  6. c\n- d\n\ntext\n\n1. e");
        let list = |text: &str| -> (usize, usize) {
            let p = paragraph(&document, text);
            let value = |tag: &str| -> usize {
                let from = p.find(tag).unwrap() + tag.len();
                p[from..].split('"').next().unwrap().parse().unwrap()
            };
            (value("<w:numId w:val=\""), value("<w:ilvl w:val=\""))
        };
        assert_eq!(list("a"), (BULLETS, 0));
        assert_eq!(list("d"), (BULLETS, 0));
        assert_eq!(list("b"), (NUMBERS, 1));
        assert_eq!(list("c"), (NUMBERS, 1));
        assert_eq!(list("e"), (NUMBERS + 1, 0)); // counts on its own
        assert!(!paragraph(&document, "text").contains("w:numId"));
        let list = |id: usize| {
            let from = numbering.find(&format!(r#"<w:abstractNum w:abstractNumId="{id}""#)).unwrap();
            numbering[from..].split("</w:abstractNum>").next().unwrap()
        };
        assert!(list(NUMBERS).contains(r#"<w:start w:val="5" />"#));
        assert!(list(NUMBERS + 1).contains(r#"<w:start w:val="1" />"#));
    }

    #[test]
    fn has_the_page_the_fonts_and_the_numbers_that_were_asked_for() {
        let page = Page { width: 841.9, height: 595.3, top: 40.0, right: 50.0, bottom: 60.0, left: 70.0 };
        let fonts = Fonts { text: "Lora".into(), headings: "Inter".into(), code: "Fira Code".into() };
        let mut options = Options { page, fonts, font_size: 12.0, ..Options::for_tests("docx") };
        let notes = [to_blocks("# A\n\n`x`", &|_| None)];
        let docx = build(&notes, &options, &Images::default());
        let (document, styles) = (String::from_utf8(docx.document).unwrap(), String::from_utf8(docx.styles).unwrap());
        assert!(document.contains(r#"<w:pgSz w:w="16838" w:h="11906" w:orient="landscape" />"#), "{document}");
        assert!(document.contains(r#"w:top="800" w:right="1000" w:bottom="1200" w:left="1400""#), "{document}");
        assert!(!document.contains("<w:footerReference"));
        assert!(styles.contains(r#"<w:sz w:val="24" />"#) && styles.contains(r#"w:ascii="Lora""#), "{styles}");
        assert!(styles.contains(r#"<w:sz w:val="43" />"#) && styles.contains(r#"w:ascii="Inter""#), "{styles}");
        assert!(document.contains(r#"w:ascii="Fira Code""#));

        options.page_numbers = true;
        let docx = build(&notes, &options, &Images::default());
        assert!(String::from_utf8(docx.document).unwrap().contains("<w:footerReference"));
        assert!(docx.footers.iter().any(|footer| String::from_utf8_lossy(footer).contains("<w:instrText>PAGE</w:instrText>")));
    }

    #[test]
    fn contents_lead_to_the_headings_and_notes_start_new_pages() {
        let notes = ["# A\n\n- # not this\n\n## b", "| t |\n|---|", "### c\n\n#### d"].map(|md| to_blocks(md, &|_| None));
        let mut options = Options { contents: true, ..Options::for_tests("docx") };
        let document = |options: &Options| {
            String::from_utf8(build(&notes, options, &Images::default()).document).unwrap()
        };
        let made = document(&options);
        let after = |start: &str| -> Vec<String> {
            made.split(start).skip(1).map(|rest| rest.split('"').next().unwrap().to_string()).collect()
        };
        assert_eq!(after("<w:hyperlink w:anchor=\""), ["heading1", "heading2", "heading3"]);
        assert_eq!(after("w:name=\""), ["heading1", "heading2", "heading3"]);
        assert!(made.find("Contents").unwrap() < made.find("<w:bookmarkStart").unwrap());
        assert!(!made.contains("<w:pageBreakBefore"));

        options.new_page = true;
        assert_eq!(document(&options).matches("<w:pageBreakBefore").count(), 3);
        options.contents = false;
        assert_eq!(document(&options).matches("<w:pageBreakBefore").count(), 2);
    }

    #[test]
    fn a_rule_is_one_line_not_a_box() {
        let (document, _) = xml("---");
        assert!(document.contains("<w:bottom "));
        assert!(!document.contains("<w:top ") && !document.contains("<w:left "));
    }

    #[test]
    fn text_survives_as_valid_xml() {
        let (document, _) = xml("a\u{1b}b & <https://x.hr/?a=1&b=2> \\<c>\n\n```\n\tč\u{0}\n```");
        assert!(!document.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')));
        assert!(document.contains("ab &amp; "));
        assert!(document.contains("&lt;c&gt;"));
        assert!(document.contains("<w:hyperlink "));
        assert!(paragraph(&document, "č").contains("<w:tab />"));
    }

    #[test]
    fn formulas_stand_on_the_line_of_the_text() {
        let mut png = Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(4, 4).write_to(&mut png, image::ImageOutputFormat::Png).unwrap();
        let mut images = Images::default();
        for source in ["$a$", "$$b$$"] {
            let drawing = Drawing { data: png.get_ref().clone(), width: 2.0, height: 1.5 };
            images.formulas.insert(source.into(), Formula { drawing, below: 0.5 });
        }
        let notes = [to_blocks("a $a$\n\n# $a$\n\n$$b$$\n\n$c$", &|_| None)];
        let docx = build(&notes, &Options::for_tests("docx"), &images);
        let document = String::from_utf8(docx.document).unwrap();
        // In half-points, for text of 10 and of 18 points.
        let lower: Vec<_> = document.split("<w:position w:val=\"").skip(1).map(|p| &p[..p.find('"').unwrap()]).collect();
        assert_eq!(lower, ["-10", "-18"]);
        assert_eq!(document.matches("<pic:pic ").count(), 3);
        assert!(document.contains(">$c$</w:t>"));
    }
}
