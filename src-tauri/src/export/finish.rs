//! What a PDF gets after the system has made it from a page of the webview: page
//! numbers, a background, its title, and the headings that PDF readers list beside it.
//!
//! The webview marks where each heading is with a link to `crewrite-heading:<number>`.
//! These links say on which page they ended up, and are taken out again.

use std::collections::BTreeMap;

use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use serde::Deserialize;

use crate::error::{AppError, AppResult};

const MARK: &[u8] = b"crewrite-heading:";
/// The name under which pages know the font of the numbers.
const FONT: &str = "CreWriteNumbers";
const NUMBER_SIZE: f64 = 9.0;
/// The width of a digit in Helvetica, for text 1 high.
const DIGIT: f64 = 0.556;

/// A page, in points.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub width: f64,
    pub height: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl Page {
    /// Whether text fits on it.
    pub fn is_valid(&self) -> bool {
        let all = [self.width, self.height, self.top, self.right, self.bottom, self.left];
        all.iter().all(|size| size.is_finite() && (0.0..=5000.0).contains(size))
            && self.width - self.left - self.right >= 100.0
            && self.height - self.top - self.bottom >= 100.0
    }
}

/// Red, green and blue, from 0 to 1.
pub type Color = [f64; 3];

#[derive(Debug, Deserialize)]
pub struct Heading {
    /// 1 to 6.
    pub level: u8,
    pub text: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finish {
    pub title: String,
    pub page: Page,
    /// The color of page numbers, if there are any.
    pub numbers: Option<Color>,
    pub background: Option<Color>,
    /// In the order of their numbers.
    pub headings: Vec<Heading>,
}

/// Where a heading is: its page (from 0), and how high on it.
type Place = (usize, f64);

pub struct Pdf {
    doc: Document,
    pages: Vec<ObjectId>,
    marks: BTreeMap<usize, Place>,
}

impl Pdf {
    pub fn read(bytes: &[u8]) -> AppResult<Self> {
        let doc = Document::load_mem(bytes).map_err(failed)?;
        let pages: Vec<ObjectId> = doc.get_pages().into_values().collect();
        let mut pdf = Self { doc, pages, marks: BTreeMap::new() };
        pdf.take_marks();
        Ok(pdf)
    }

    /// On which page each of `count` headings is, from 1. None if it isn't shown.
    pub fn pages_of_headings(&self, count: usize) -> Vec<Option<usize>> {
        (0..count).map(|index| self.marks.get(&index).map(|(page, _)| page + 1)).collect()
    }

    fn resolve<'a>(&'a self, object: &'a Object) -> Option<&'a Object> {
        match object {
            Object::Reference(id) => self.doc.get_object(*id).ok(),
            other => Some(other),
        }
    }

    fn dictionary<'a>(&'a self, object: &'a Object) -> Option<&'a Dictionary> {
        self.resolve(object)?.as_dict().ok()
    }

    /// Find the marks of headings, and take them off the pages.
    fn take_marks(&mut self) {
        for (index, &id) in self.pages.clone().iter().enumerate() {
            let Ok(page) = self.doc.get_dictionary(id) else { continue };
            let Some(links) = page.get(b"Annots").ok().and_then(|links| self.resolve(links)) else { continue };
            let Ok(links) = links.as_array() else { continue };
            let mut others = Vec::new();
            let mut found = Vec::new();
            for link in links {
                match self.dictionary(link).and_then(|link| self.mark(link)) {
                    Some((number, top)) => found.push((number, (index, top))),
                    None => others.push(link.clone()),
                }
            }
            if found.is_empty() {
                continue;
            }
            for (number, place) in found {
                self.marks.entry(number).or_insert(place);
            }
            if let Ok(Object::Dictionary(page)) = self.doc.get_object_mut(id) {
                if others.is_empty() {
                    page.remove(b"Annots");
                } else {
                    page.set("Annots", others);
                }
            }
        }
    }

    /// The number of the heading that a link marks, and its top.
    fn mark(&self, link: &Dictionary) -> Option<(usize, f64)> {
        let action = self.dictionary(link.get(b"A").ok()?)?;
        let Object::String(address, _) = self.resolve(action.get(b"URI").ok()?)? else { return None };
        let number = std::str::from_utf8(address.strip_prefix(MARK)?).ok()?.parse().ok()?;
        let corners = self.resolve(link.get(b"Rect").ok()?)?.as_array().ok()?;
        let top = [1, 3].iter().filter_map(|&i| corners.get(i).and_then(number_of)).fold(0.0, f64::max);
        Some((number, top))
    }

    pub fn finish(mut self, how: &Finish) -> AppResult<Vec<u8>> {
        self.set_title(&how.title);
        self.draw_on_pages(how).map_err(failed)?;
        self.list_headings(&how.headings);
        let mut out = Vec::new();
        self.doc.save_to(&mut out).map_err(|e| failed(e.into()))?;
        Ok(out)
    }

    fn set_title(&mut self, title: &str) {
        let info = match self.doc.trailer.get(b"Info") {
            Ok(Object::Reference(id)) => Some(*id),
            _ => None,
        };
        match info.map(|id| self.doc.get_object_mut(id)) {
            Some(Ok(Object::Dictionary(info))) => info.set("Title", text(title)),
            _ => {
                let id = self.doc.add_object(Dictionary::from_iter([("Title", text(title))]));
                self.doc.trailer.set("Info", id);
            }
        }
    }

    /// Put the background under what is on each page, and its number below it.
    fn draw_on_pages(&mut self, how: &Finish) -> lopdf::Result<()> {
        if how.background.is_none() && how.numbers.is_none() {
            return Ok(());
        }
        let Page { width, height, bottom, .. } = how.page;
        // What the system drew is closed in, so that its changes to the paper end with it.
        let mut before = Vec::new();
        if let Some(color) = how.background {
            before.extend([
                operation("q", &[]),
                operation("rg", &color),
                // The system rounds the size of the paper up to whole points.
                operation("re", &[0.0, 0.0, width + 1.0, height + 1.0]),
                operation("f", &[]),
                operation("Q", &[]),
            ]);
        }
        before.push(operation("q", &[]));
        let before = self.doc.add_object(Stream::new(Dictionary::new(), Content { operations: before }.encode()?));
        let font = how.numbers.map(|_| {
            self.doc.add_object(Dictionary::from_iter([
                ("Type", Object::Name(b"Font".to_vec())),
                ("Subtype", Object::Name(b"Type1".to_vec())),
                ("BaseFont", Object::Name(b"Helvetica".to_vec())),
            ]))
        });

        for (index, id) in self.pages.clone().into_iter().enumerate() {
            let mut after = vec![operation("Q", &[])];
            if let (Some(color), Some(font)) = (how.numbers, font) {
                let number = (index + 1).to_string();
                let x = (width - number.len() as f64 * DIGIT * NUMBER_SIZE) / 2.0;
                after.extend([
                    operation("q", &[]),
                    operation("BT", &[]),
                    Operation::new("Tf", vec![Object::Name(FONT.into()), real(NUMBER_SIZE)]),
                    operation("rg", &color),
                    operation("Td", &[x, bottom * 0.5 - NUMBER_SIZE / 2.0]),
                    Operation::new("Tj", vec![Object::String(number.into_bytes(), StringFormat::Literal)]),
                    operation("ET", &[]),
                    operation("Q", &[]),
                ]);
                self.add_font(id, font)?;
            }
            let after = self.doc.add_object(Stream::new(Dictionary::new(), Content { operations: after }.encode()?));

            let page = self.doc.get_object(id)?.as_dict()?;
            let mut contents = vec![Object::Reference(before)];
            match page.get(b"Contents") {
                Ok(Object::Array(streams)) => contents.extend(streams.iter().cloned()),
                Ok(stream) => match self.resolve(stream) {
                    Some(Object::Array(streams)) => contents.extend(streams.iter().cloned()),
                    _ => contents.push(stream.clone()),
                },
                Err(_) => {}
            }
            contents.push(Object::Reference(after));
            if let Object::Dictionary(page) = self.doc.get_object_mut(id)? {
                page.set("Contents", contents);
            }
        }
        Ok(())
    }

    /// Let a page use `font`. It gets fonts and resources of its own, since pages can share.
    fn add_font(&mut self, page: ObjectId, font: ObjectId) -> lopdf::Result<()> {
        let own = |object: lopdf::Result<&Object>| {
            object.ok().and_then(|object| self.dictionary(object)).cloned().unwrap_or_default()
        };
        let mut resources = own(self.doc.get_dictionary(page)?.get(b"Resources"));
        let mut fonts = own(resources.get(b"Font"));
        fonts.set(FONT, font);
        resources.set("Font", fonts);
        if let Object::Dictionary(page) = self.doc.get_object_mut(page)? {
            page.set("Resources", resources);
        }
        Ok(())
    }

    /// Add the list of headings, each within the last one before it that is higher.
    fn list_headings(&mut self, headings: &[Heading]) {
        let shown: Vec<(&Heading, Place)> = headings
            .iter()
            .enumerate()
            .filter(|(_, heading)| !heading.text.trim().is_empty())
            .filter_map(|(index, heading)| Some((heading, *self.marks.get(&index)?)))
            .collect();
        if shown.is_empty() {
            return;
        }
        let root = self.doc.new_object_id();
        let ids: Vec<ObjectId> = shown.iter().map(|_| self.doc.new_object_id()).collect();

        let mut children: BTreeMap<Option<usize>, Vec<usize>> = BTreeMap::new();
        let mut open: Vec<usize> = Vec::new();
        for (index, (heading, _)) in shown.iter().enumerate() {
            while open.last().is_some_and(|&last| shown[last].0.level >= heading.level) {
                open.pop();
            }
            children.entry(open.last().copied()).or_default().push(index);
            open.push(index);
        }

        for (parent, within) in &children {
            for (i, &index) in within.iter().enumerate() {
                let (heading, (page, top)) = shown[index];
                let place = vec![
                    Object::Reference(self.pages[page]),
                    Object::Name(b"XYZ".to_vec()),
                    Object::Null,
                    real(top + 8.0),
                    Object::Null,
                ];
                let mut item = Dictionary::from_iter([
                    ("Title", text(heading.text.trim())),
                    ("Parent", Object::Reference(parent.map_or(root, |parent| ids[parent]))),
                    ("Dest", Object::Array(place)),
                ]);
                if let Some(&before) = i.checked_sub(1).and_then(|i| within.get(i)) {
                    item.set("Prev", ids[before]);
                }
                if let Some(&next) = within.get(i + 1) {
                    item.set("Next", ids[next]);
                }
                if let Some(inner) = children.get(&Some(index)) {
                    item.set("First", ids[inner[0]]);
                    item.set("Last", ids[inner[inner.len() - 1]]);
                    item.set("Count", -(inner.len() as i64)); // closed at first
                }
                self.doc.objects.insert(ids[index], Object::Dictionary(item));
            }
        }
        let top = &children[&None];
        let list = Dictionary::from_iter([
            ("Type", Object::Name(b"Outlines".to_vec())),
            ("First", Object::Reference(ids[top[0]])),
            ("Last", Object::Reference(ids[top[top.len() - 1]])),
            ("Count", Object::Integer(top.len() as i64)),
        ]);
        self.doc.objects.insert(root, Object::Dictionary(list));
        let catalog = self.doc.trailer.get(b"Root").and_then(Object::as_reference);
        if let Ok(Ok(Object::Dictionary(catalog))) = catalog.map(|id| self.doc.get_object_mut(id)) {
            catalog.set("Outlines", root);
        }
    }
}

fn failed(error: lopdf::Error) -> AppError {
    AppError::Export(format!("finishing the PDF failed: {error}"))
}

fn number_of(object: &Object) -> Option<f64> {
    match object {
        Object::Integer(number) => Some(*number as f64),
        Object::Real(number) => Some(*number),
        _ => None,
    }
}

fn real(number: f64) -> Object {
    Object::Real(number)
}

fn operation(operator: &str, numbers: &[f64]) -> Operation {
    Operation::new(operator, numbers.iter().copied().map(real).collect())
}

/// A text for people, in a PDF's UTF-16.
fn text(text: &str) -> Object {
    let bytes = std::iter::once(0xfeff).chain(text.encode_utf16()).flat_map(u16::to_be_bytes).collect();
    Object::String(bytes, StringFormat::Hexadecimal)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: Page = Page { width: 595.0, height: 842.0, top: 50.0, right: 50.0, bottom: 60.0, left: 50.0 };

    /// A PDF with a mark for each number on its pages, and one other link on the first.
    fn pdf(marks: &[&[(usize, f64)]]) -> Vec<u8> {
        let mut doc = Document::with_version("1.4");
        let parent = doc.new_object_id();
        let shared = doc.add_object(Dictionary::new());
        let link = |address: String, top: f64| {
            let action = Dictionary::from_iter([
                ("S", Object::Name(b"URI".to_vec())),
                ("URI", Object::String(address.into_bytes(), StringFormat::Literal)),
            ]);
            Object::Dictionary(Dictionary::from_iter([
                ("Rect", Object::Array(vec![real(50.0), real(top - 10.0), real(51.0), real(top)])),
                ("A", Object::Dictionary(action)),
            ]))
        };
        let mut pages = Vec::new();
        for (index, marks) in marks.iter().enumerate() {
            let mut links: Vec<Object> =
                marks.iter().map(|(number, top)| link(format!("crewrite-heading:{number}"), *top)).collect();
            if index == 0 {
                links.push(link("https://x.hr".into(), 10.0));
            }
            let contents = doc.add_object(Stream::new(Dictionary::new(), b"1 0 0 1 5 5 cm".to_vec()));
            pages.push(Object::Reference(doc.add_object(Dictionary::from_iter([
                ("Type", Object::Name(b"Page".to_vec())),
                ("Parent", Object::Reference(parent)),
                ("Resources", Object::Reference(shared)),
                ("Contents", Object::Reference(contents)),
                ("Annots", Object::Array(links)),
            ]))));
        }
        let count = pages.len() as i64;
        let tree = [("Type", Object::Name(b"Pages".to_vec())), ("Kids", pages.into()), ("Count", count.into())];
        doc.objects.insert(parent, Object::Dictionary(Dictionary::from_iter(tree)));
        let root = [("Type", Object::Name(b"Catalog".to_vec())), ("Pages", Object::Reference(parent))];
        let root = doc.add_object(Dictionary::from_iter(root));
        doc.trailer.set("Root", root);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    fn headings(levels: &[(u8, &str)]) -> Vec<Heading> {
        levels.iter().map(|&(level, text)| Heading { level, text: text.into() }).collect()
    }

    fn read_text(object: &Object) -> String {
        let Object::String(bytes, _) = object else { panic!("no text") };
        let units: Vec<u16> = bytes[2..].chunks(2).map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect();
        String::from_utf16(&units).unwrap()
    }

    #[test]
    fn says_where_headings_are_and_takes_the_marks_out() {
        let made = Pdf::read(&pdf(&[&[(0, 700.0), (2, 300.0)], &[], &[(1, 650.0), (0, 20.0)]])).unwrap();
        assert_eq!(made.pages_of_headings(4), [Some(1), Some(3), Some(1), None]);
        let how = Finish { title: "Č".into(), page: PAGE, numbers: None, background: None, headings: vec![] };
        let done = Document::load_mem(&made.finish(&how).unwrap()).unwrap();
        let links: Vec<usize> = done
            .get_pages()
            .values()
            .map(|&page| done.get_dictionary(page).unwrap().get(b"Annots").map_or(0, |all| all.as_array().unwrap().len()))
            .collect();
        assert_eq!(links, [1, 0, 0]); // the link to a web page is still there
        assert!(done.catalog().unwrap().get(b"Outlines").is_err());
        let info = done.trailer.get(b"Info").and_then(Object::as_reference).unwrap();
        assert_eq!(read_text(done.get_dictionary(info).unwrap().get(b"Title").unwrap()), "Č");
    }

    #[test]
    fn headings_are_listed_within_the_higher_ones() {
        let made = Pdf::read(&pdf(&[&[(0, 700.0), (1, 600.0), (2, 500.0)], &[(3, 700.0), (4, 600.0), (5, 500.0)]])).unwrap();
        // A level can be skipped, one has no text, and the last isn't in the file.
        let headings = headings(&[(1, "Šuma"), (3, "a"), (2, "b"), (2, " "), (3, "c"), (1, "Kraj"), (1, "nema")]);
        let how = Finish { title: String::new(), page: PAGE, numbers: None, background: None, headings };
        let done = Document::load_mem(&made.finish(&how).unwrap()).unwrap();
        fn tree(doc: &Document, first: Option<ObjectId>, parent: ObjectId) -> String {
            let (mut out, mut next, mut before) = (String::new(), first, None);
            while let Some(id) = next {
                let item = doc.get_dictionary(id).unwrap();
                let link = |key: &[u8]| item.get(key).and_then(Object::as_reference).ok();
                assert_eq!((link(b"Parent"), link(b"Prev")), (Some(parent), before));
                out += &format!("{}[{}]", read_text(item.get(b"Title").unwrap()), tree(doc, link(b"First"), id));
                (before, next) = (Some(id), link(b"Next"));
            }
            out
        }
        let root = done.catalog().unwrap().get(b"Outlines").and_then(Object::as_reference).unwrap();
        let first = done.get_dictionary(root).unwrap().get(b"First").and_then(Object::as_reference).unwrap();
        assert_eq!(tree(&done, Some(first), root), "Šuma[a[]b[c[]]]Kraj[]");
    }

    #[test]
    fn draws_a_background_and_the_number_of_each_page() {
        let made = Pdf::read(&pdf(&[&[], &[]])).unwrap();
        let how = Finish {
            title: String::new(),
            page: PAGE,
            numbers: Some([0.5, 0.5, 0.5]),
            background: Some([0.1, 0.1, 0.1]),
            headings: vec![],
        };
        let done = Document::load_mem(&made.finish(&how).unwrap()).unwrap();
        for (number, page) in done.get_pages() {
            let content = String::from_utf8(done.get_page_content(page).unwrap()).unwrap();
            let [paper, drawn, shown] = ["re", "cm", "Tj"].map(|part| content.find(part).unwrap());
            assert!(paper < drawn && drawn < shown, "{content}");
            assert!(content.contains(&format!("({number})")), "{content}");
            assert_eq!(content.matches('q').count(), content.matches('Q').count());
            let resources = done.get_dictionary(page).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
            assert!(resources.get(b"Font").unwrap().as_dict().unwrap().has(FONT.as_bytes()));
        }
    }

    #[test]
    fn pages_have_room_for_text() {
        assert!(PAGE.is_valid());
        assert!(!Page { left: 500.0, ..PAGE }.is_valid());
        assert!(!Page { height: f64::NAN, ..PAGE }.is_valid());
        assert!(!Page { top: -5.0, ..PAGE }.is_valid());
    }
}
