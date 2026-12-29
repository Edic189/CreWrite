//! Finding the image files that notes show.
//!
//! Notes refer to an image by its path from the note's folder or from the vault,
//! or (as Obsidian writes it) by its name alone, wherever in the vault it is.

use std::path::Path;

use percent_encoding::percent_decode_str;

use super::{resolve_in_vault, tree};
use crate::index::Resolver;

/// The images a webview can show, with their media types.
const TYPES: [(&str, &str); 9] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
    ("svg", "image/svg+xml"),
    ("avif", "image/avif"),
    ("bmp", "image/bmp"),
    ("heic", "image/heic"),
];

/// The media type of an image file, going by its extension. None for others.
pub fn media_type(path: &Path) -> Option<&'static str> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    TYPES.iter().find(|(known, _)| *known == extension).map(|(_, media_type)| *media_type)
}

/// The vault path of the image that the note at `note` shows with `src`, which may
/// be percent-encoded. `known` is where images were when the vault was last read.
pub fn find(root: &Path, known: &Resolver, note: &str, src: &str) -> Option<String> {
    let decoded = percent_decode_str(src).decode_utf8().unwrap_or_default();
    let folder = note.rsplit_once('/').map_or("", |(folder, _)| folder);

    for src in [&*decoded, src] {
        let src = src.replace('\\', "/");
        let from_note = if src.starts_with('/') { None } else { join(folder, &src) };
        let direct = [from_note, join("", &src)].into_iter().flatten().find(|path| exists(root, path));
        if direct.is_some() {
            return direct;
        }
        let name = src.rsplit('/').next().unwrap_or(&src);
        let known = [src.as_str(), name].into_iter().find_map(|name| known.resolve(name));
        if let Some(path) = known.filter(|path| exists(root, path)) {
            return Some(path.to_string());
        }
    }

    // It may have been added since.
    let paths = tree::collect_images(root).ok()?;
    let now = Resolver::new(paths.iter().map(String::as_str));
    let name = decoded.rsplit(['/', '\\']).next()?;
    now.resolve(name).map(str::to_string)
}

/// Whether `path` is an image in the vault (and not a link to one outside it).
fn exists(root: &Path, path: &str) -> bool {
    media_type(Path::new(path)).is_some()
        && resolve_in_vault(root, path).is_ok_and(|absolute| absolute.is_file())
}

/// `path` as seen from `folder`, or None if it leads out of the vault.
fn join(folder: &str, path: &str) -> Option<String> {
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()?),
            part => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_images_the_ways_notes_name_them() {
        let base = std::env::temp_dir().join(format!("crewrite-images-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("vault");
        for path in ["a.png", "Dnevnik/slike/šuma 1.JPG", "prilozi/b.png", "prilozi/100%.png", "x.txt"] {
            let path = root.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "x").unwrap();
        }
        std::fs::write(base.join("secret.png"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(base.join("secret.png"), root.join("link.png")).unwrap();

        let images = tree::collect_images(&root).unwrap();
        assert_eq!(images, ["Dnevnik/slike/šuma 1.JPG", "a.png", "prilozi/100%.png", "prilozi/b.png"]);
        let known = Resolver::new(images.iter().map(String::as_str));
        let nothing = Resolver::default();
        for known in [&known, &nothing] {
            let find = |src: &str| find(&root, known, "Dnevnik/danas.md", src);
            let forest = Some("Dnevnik/slike/šuma 1.JPG".to_string());
            assert_eq!(find("slike/šuma 1.JPG"), forest);
            assert_eq!(find("./slike/%C5%A1uma%201.JPG"), forest);
            assert_eq!(find("s\u{30c}uma 1.jpg").map(|path| path.to_lowercase()), forest.as_ref().map(|p| p.to_lowercase()));
            assert_eq!(find("../a.png").as_deref(), Some("a.png"));
            assert_eq!(find("/a.png").as_deref(), Some("a.png"));
            assert_eq!(find("prilozi/b.png").as_deref(), Some("prilozi/b.png"));
            assert_eq!(find("b.png").as_deref(), Some("prilozi/b.png"));
            assert_eq!(find("100%.png").as_deref(), Some("prilozi/100%.png"));
            // Not there, not an image, or not in the vault.
            for src in ["c.png", "", "/", "..", "x.txt", "../x.txt", "../../secret.png", "link.png"] {
                assert_eq!(find(src), None, "{src}");
            }
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}
