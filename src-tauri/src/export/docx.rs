//! Blocks → Word (.docx), with real heading styles, numbered lists and links.

use std::io::Cursor;

use docx_rs::*;
use pulldown_cmark::Alignment;

use super::blocks::{Block, Cell, Item, Row, Span};
use super::{fit, Drawing, Formula, Images};
use crate::error::{AppError, AppResult};

/// Left indent per level of list or quote, in twentieths of a point.
const STEP: i32 = 425;
/// Word has nine list levels.
const LIST_LEVELS: usize = 9;
const BULLETS: usize = 2; // 1 is docx-rs's own default numbering
const NUMBERS: usize = 3;

/// Room for text on a page, in twentieths of a point: A4 without docx-rs's margins.
const PAGE_WIDTH: i32 = 11906 - 2 * 1701;
const PAGE_HEIGHT: i32 = 16838 - 1985 - 1701;
/// What Word leaves empty at the sides of a table cell.
const CELL_MARGINS: i32 = 2 * 108;
/// Sizes of text, in half-points. The one of a paragraph is what Word has by itself.
const HEADING_SIZES: [usize; 6] = [36, 30, 26, 24, 22, 22];
const BODY_SIZE: usize = 20;
/// Twentieths of a point in a CSS pixel, and Word's unit for pictures.
const PIXEL: f64 = 15.0;
const EMU_PER_PIXEL: f64 = 9525.0;

pub fn render(blocks: &[Block], images: &Images) -> AppResult<Vec<u8>> {
    let mut buf = Vec::new();
    build(blocks, images)
        .pack(Cursor::new(&mut buf))
        .map_err(|e| AppError::Export(format!("DOCX build failed: {e}")))?;
    Ok(buf)
}

fn build(blocks: &[Block], images: &Images) -> XMLDocx {
    let mut writer = Writer { images, out: Vec::new(), ordered_lists: Vec::new() };
    writer.blocks(blocks, Place::default());

    let mut docx = Docx::new()
        .add_abstract_numbering(numbering(BULLETS, None))
        .add_numbering(Numbering::new(BULLETS, BULLETS));
    for style in styles() {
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
fn styles() -> Vec<Style> {
    let mut styles: Vec<Style> = HEADING_SIZES
        .into_iter()
        .enumerate()
        .map(|(i, size)| {
            let mut style = Style::new(format!("Heading{}", i + 1), StyleType::Paragraph)
                .name(format!("heading {}", i + 1))
                .based_on("Normal")
                .next("Normal")
                .bold()
                .size(size)
                .line_spacing(LineSpacing::new().before(240).after(120))
                .outline_lvl(i);
            style.paragraph_property = style.paragraph_property.keep_next(true);
            style
        })
        .collect();
    styles.push(Style::new("Quote", StyleType::Paragraph).name("Quote").based_on("Normal").italic());
    styles.push(
        Style::new("Code", StyleType::Paragraph).name("Code").based_on("Normal").fonts(code_font()),
    );
    styles
}

fn code_font() -> RunFonts {
    // Word picks the font by script: "č" isn't in the `ascii` range.
    RunFonts::new().ascii("Courier New").hi_ansi("Courier New").cs("Courier New")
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
#[derive(Clone, Copy, Default)]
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
}

impl Writer<'_> {
    /// The picture of a span, if it has one, at most `room` wide.
    fn picture(&self, span: &Span, room: i32) -> Option<Run> {
        let picture = span.picture.as_ref()?;
        let drawing = self.images.pictures.get(&picture.path)?;
        picture_run(drawing, drawing.size_for(picture), room)
    }

    /// The drawing of a formula, if there is one, next to text of `size` half-points.
    fn formula(&self, text: &str, size: usize, room: i32) -> Option<Run> {
        let Formula { drawing, below } = self.images.formulas.get(text)?;
        let em = size as f64 * 10.0 / PIXEL;
        let own = (drawing.width * em, drawing.height * em);
        let shown = fit_page(own, room);
        // In half-points as well.
        let below = (below * size as f64 * shown.1 / own.1).round() as i32;
        let run = picture_run(drawing, own, room)?;
        Some(if below > 0 { run.character_spacing(-below) } else { run })
    }

    fn paragraph(&mut self, p: Paragraph) {
        self.out.push(Part::Paragraph(Box::new(p)));
    }

    fn blocks(&mut self, blocks: &[Block], place: Place) {
        for block in blocks {
            match block {
                Block::Heading(..) | Block::Para(_) => {
                    let p = self.fill_paragraph(Paragraph::new(), block, place);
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
                        picture_run(diagram, (diagram.width, diagram.height), PAGE_WIDTH - place.indent)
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
                    let p = match self.formula(text, BODY_SIZE, PAGE_WIDTH - place.indent) {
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
        let room = (PAGE_WIDTH - place.indent) / columns - CELL_MARGINS;
        let cell = |(column, spans): (usize, &Cell), bold: bool| {
            let style = |run: Run| if bold { run.bold() } else { run };
            let p = match aligned.get(column) {
                Some(Alignment::Center) => Paragraph::new().align(AlignmentType::Center),
                Some(Alignment::Right) => Paragraph::new().align(AlignmentType::Right),
                _ => Paragraph::new(),
            };
            let p = self.add_spans(p, spans, (BODY_SIZE, room), &style);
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
        let room = PAGE_WIDTH - place.indent;
        match block {
            Block::Heading(level, spans) => {
                let size = HEADING_SIZES[usize::from(*level).clamp(1, 6) - 1];
                let p = p.style(&format!("Heading{level}"));
                self.add_spans(p, spans, (size, room), &|run| run)
            }
            Block::Para(spans) => {
                let after = if place.lists > 0 { 60 } else { 160 };
                let mut p = p.line_spacing(LineSpacing::new().after(after));
                if place.quote {
                    p = p.style("Quote");
                }
                self.add_spans(p, spans, (BODY_SIZE, room), &|run| run)
            }
            _ => p,
        }
    }

    fn add_spans(
        &self,
        mut p: Paragraph,
        spans: &[Span],
        (size, room): (usize, i32), // of the text, and for pictures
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
                    run = run.fonts(code_font());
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

/// A picture of `size` (in CSS pixels), but at most `room` wide and a page high.
fn picture_run(drawing: &Drawing, size: (f64, f64), room: i32) -> Option<Run> {
    use image::ImageFormat::{Jpeg, Png};
    image::guess_format(&drawing.data).ok().filter(|format| matches!(format, Png | Jpeg))?;
    let (width, height) = fit_page(size, room);
    let emu = |pixels: f64| (pixels * EMU_PER_PIXEL).round().max(1.0) as u32;
    let pic = Pic::new_with_dimensions(drawing.data.clone(), 1, 1).size(emu(width), emu(height));
    Some(Run::new().add_image(pic))
}

/// `size`, made smaller if that takes to fit on a page, with `room` for its width.
fn fit_page(size: (f64, f64), room: i32) -> (f64, f64) {
    // A line of text must fit below it, or Word may cut it off.
    fit(size, (f64::from(room.max(STEP)) / PIXEL, f64::from(PAGE_HEIGHT) / PIXEL - 40.0))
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
        let docx = build(&to_blocks(md, &|_| None), &Images::default());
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
        let file = build(&to_blocks(md, &|src| Some(src.to_string())), &images);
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
        let docx = build(&to_blocks("a $a$\n\n# $a$\n\n$$b$$\n\n$c$", &|_| None), &images);
        let document = String::from_utf8(docx.document).unwrap();
        // In half-points, for text of 10 and of 18 points.
        let lower: Vec<_> = document.split("<w:position w:val=\"").skip(1).map(|p| &p[..p.find('"').unwrap()]).collect();
        assert_eq!(lower, ["-10", "-18"]);
        assert_eq!(document.matches("<pic:pic ").count(), 3);
        assert!(document.contains(">$c$</w:t>"));
    }
}
