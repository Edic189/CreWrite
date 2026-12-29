//! Images in a PDF.
//!
//! `genpdf` writes images as raw pixels, again each time one is shown, so a few
//! photos make a file of 100 MB. Here it gets only a stand-in for each, and when
//! the file is done the images take their places: once each, photos as JPEG.

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::io::Cursor;

use genpdf::render::Area;
use genpdf::{Position, Scale};
use image::codecs::jpeg::JpegDecoder;
use image::{DynamicImage, ImageDecoder, ImageFormat};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::error::{AppError, AppResult};

/// An image of a PDF, and its size in pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Raster {
    index: u32,
    pub width: f64,
    pub height: f64,
}

impl Raster {
    /// Draw it (or rather, its stand-in) into a box. All in mm; `bottom` is the
    /// distance of its lower edge from the top of the area.
    pub fn draw(&self, area: &Area<'_>, left: f64, bottom: f64, width: f64, height: f64) {
        // The stand-in tells by its width which image it is for.
        let stand_in = DynamicImage::new_rgb8(self.index + 1, 1);
        let dpi = 25.4; // a pixel per mm
        let scale = Scale::new(width / f64::from(self.index + 1), height);
        area.add_image(&stand_in, Position::new(left, bottom), scale, 0.0.into(), Some(dpi));
    }
}

/// The images of one PDF.
#[derive(Default)]
pub struct Rasters {
    streams: Vec<Stream>,
    /// By where in memory their data is.
    known: HashMap<usize, Option<Raster>>,
}

impl Rasters {
    /// Take in an image (PNG or JPEG), unless it was already. None if it can't be
    /// read. `data` must stay where it is for as long as this exists.
    pub fn add(&mut self, data: &[u8]) -> Option<Raster> {
        let streams = &mut self.streams;
        *self.known.entry(data.as_ptr() as usize).or_insert_with(|| {
            let (width, height, stream) = to_stream(data)?;
            streams.push(stream);
            Some(Raster {
                index: streams.len() as u32 - 1,
                width: f64::from(width),
                height: f64::from(height),
            })
        })
    }

    /// Put the images into the finished `pdf`.
    pub fn embed(self, pdf: Vec<u8>) -> AppResult<Vec<u8>> {
        if self.streams.is_empty() {
            return Ok(pdf);
        }
        let failed = |e: lopdf::Error| AppError::Export(format!("adding images failed: {e}"));
        let mut doc = Document::load_mem(&pdf).map_err(failed)?;
        drop(pdf);

        let mut streams: Vec<Option<Stream>> = self.streams.into_iter().map(Some).collect();
        let mut placed: HashMap<usize, ObjectId> = HashMap::new();
        let mut repeated: HashMap<ObjectId, ObjectId> = HashMap::new();
        for (&id, object) in &mut doc.objects {
            let Object::Stream(stream) = object else { continue };
            let Some(index) = stand_in_index(&stream.dict) else { continue };
            match placed.entry(index) {
                Entry::Occupied(first) => {
                    repeated.insert(id, *first.get());
                }
                Entry::Vacant(place) => {
                    if let Some(image) = streams.get_mut(index).and_then(Option::take) {
                        *stream = image;
                        place.insert(id);
                    }
                }
            }
        }
        for id in repeated.keys() {
            doc.objects.remove(id);
        }
        doc.traverse_objects(|object| {
            if let Object::Reference(id) = object {
                if let Some(first) = repeated.get(id) {
                    *id = *first;
                }
            }
        });

        let mut out = Vec::new();
        doc.save_to(&mut out).map_err(|e| failed(e.into()))?;
        Ok(out)
    }
}

/// Which image this one stands in for. Every image in the file is a stand-in.
fn stand_in_index(image: &Dictionary) -> Option<usize> {
    let is_image = image.get(b"Subtype").and_then(Object::as_name_str).is_ok_and(|name| name == "Image");
    let width = image.get(b"Width").and_then(Object::as_i64).ok()?;
    is_image.then(|| usize::try_from(width - 1).ok()).flatten()
}

/// The image as a PDF has it, and its width and height.
fn to_stream(data: &[u8]) -> Option<(u32, u32, Stream)> {
    let is_jpeg = image::guess_format(data).ok()? == ImageFormat::Jpeg;
    let (width, height, content) = if is_jpeg {
        let (width, height) = JpegDecoder::new(Cursor::new(data)).ok()?.dimensions();
        (width, height, data.to_vec())
    } else {
        // Without the alpha channel: the webview draws on white.
        let rgb = image::load_from_memory(data).ok()?.to_rgb8();
        (rgb.width(), rgb.height(), rgb.into_raw())
    };
    if width == 0 || height == 0 {
        return None;
    }

    let mut dict = Dictionary::new();
    dict.set("Type", "XObject");
    dict.set("Subtype", "Image");
    dict.set("Width", i64::from(width));
    dict.set("Height", i64::from(height));
    dict.set("ColorSpace", "DeviceRGB");
    dict.set("BitsPerComponent", 8);
    dict.set("Interpolate", true);
    if is_jpeg {
        dict.set("Filter", "DCTDecode");
    }
    let mut stream = Stream::new(dict, content);
    stream.compress().ok()?; // leaves a JPEG as it is
    Some((width, height, stream))
}
