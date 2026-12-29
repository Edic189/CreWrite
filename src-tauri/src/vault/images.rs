//! The image files that notes show: finding them, and adding new ones.
//!
//! Notes refer to an image by its path from the note's folder or from the vault,
//! or (as Obsidian writes it) by its name alone, wherever in the vault it is.

use std::io::Write;
use std::path::Path;

use percent_encoding::percent_decode_str;

use super::{compose, resolve_in_vault, tree};
use crate::error::{AppError, AppResult};
use crate::index::Resolver;

/// Where images added to notes are saved.
const FOLDER: &str = "attachments";
/// File systems allow names of 255 bytes, which is 63 characters at worst.
const MAX_NAME: usize = 60;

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
    // It may have been added since.
    find_known(root, known, note, src)
        .or_else(|| find_known(root, &read_all(root)?, note, src))
}

/// Where the images in the vault are now.
pub fn read_all(root: &Path) -> Option<Resolver> {
    let paths = tree::collect_images(root).ok()?;
    Some(Resolver::new(paths.iter().map(String::as_str)))
}

/// As [`find`], but by name it finds only images in `known`.
pub fn find_known(root: &Path, known: &Resolver, note: &str, src: &str) -> Option<String> {
    if is_web_address(src) {
        return None;
    }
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
    None
}

/// Save a new image of the given media type to the vault, as `name` or similar.
/// Returns its file name, which no other image in the vault has: notes can show it
/// by the name alone. An image that is already there isn't saved again.
pub fn save(root: &Path, name: &str, kind: &str, data: &[u8]) -> AppResult<String> {
    let of_type = TYPES.iter().find(|(_, known)| *known == kind).map(|(extension, _)| *extension);
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) if media_type(Path::new(name)).is_some() => (stem, extension),
        _ => match of_type {
            Some(extension) => (name, extension),
            None => return Err(AppError::InvalidPath(format!("'{name}' is not an image that notes can show"))),
        },
    };
    let stem = file_stem(stem);

    let folder = resolve_in_vault(root, FOLDER)?;
    std::fs::create_dir_all(&folder).map_err(|e| AppError::io(&folder, e))?;
    let known = read_all(root).unwrap_or_default();
    let mut n = 0;
    loop {
        let name = match n {
            0 => format!("{stem}.{extension}"),
            n => format!("{stem} {n}.{extension}"),
        };
        n += 1;
        if let Some(path) = known.resolve(&name) {
            if std::fs::read(root.join(path)).is_ok_and(|there| there == data) {
                return Ok(path.rsplit('/').next().unwrap_or(path).to_string());
            }
            continue;
        }
        let path = folder.join(&name);
        match std::fs::File::create_new(&path) {
            Ok(mut file) => {
                return match file.write_all(data) {
                    Ok(()) => Ok(name),
                    Err(e) => {
                        let _ = std::fs::remove_file(&path); // half an image
                        Err(AppError::io(&path, e))
                    }
                };
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(AppError::io(&path, e)),
        }
    }
}

/// `name` without what a file name or a link can't have.
fn file_stem(name: &str) -> String {
    let name: String = compose(name)
        .chars()
        .map(|c| if c.is_control() || r#"/\:*?"<>|#^[]"#.contains(c) { '-' } else { c })
        .take(MAX_NAME)
        .collect();
    // A file with a dot in front is hidden.
    match name.trim_matches(|c: char| c == '.' || c.is_whitespace()) {
        "" => "image".to_string(),
        name => name.to_string(),
    }
}

/// Whether `src` starts like `https:` or `//`. A single letter is a Windows drive.
fn is_web_address(src: &str) -> bool {
    let is_scheme = |scheme: &str| {
        scheme.len() > 1
            && scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme.bytes().all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b))
    };
    src.starts_with("//") || src.split_once(':').is_some_and(|(scheme, _)| is_scheme(scheme))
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
    fn saves_images_under_names_that_lead_to_them() {
        let root = std::env::temp_dir().join(format!("crewrite-save-image-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::write(root.join("a/b/mačka.jpg"), "old").unwrap();
        std::fs::write(root.join("attachments.md"), "").unwrap();
        let save = |name: &str, data: &str| save(&root, name, "image/png", data.as_bytes()).unwrap();

        for (name, saved) in [
            ("shot", "shot.png"),
            ("shot.JPG", "shot.JPG"),
            ("mac\u{30c}ka.jpg", "mačka 1.jpg"), // the name is in use, in another folder
            ("MAČKA.jpg", "MAČKA 2.jpg"),
            ("../C#: [a]|^.png", "-C-- -a---.png"),
            (".skriveno.png", "skriveno.png"),
            ("v1.2", "v1.2.png"),
            ("...", "image.png"),
            ("", "image 1.png"),
            ("100%.png", "100%.png"),
        ] {
            assert_eq!(save(name, name), saved);
            assert_eq!(std::fs::read_to_string(root.join("attachments").join(saved)).unwrap(), name);
            let path = find(&root, &Resolver::default(), "a/b/note.md", &saved.replace('%', "%25"));
            assert_eq!(path, Some(format!("attachments/{saved}")));
        }
        // The same image again.
        assert_eq!(save("shot.png", "shot"), "shot.png");
        assert_eq!(save("mačka.jpg", "old"), "mačka.jpg");
        assert_eq!(std::fs::read_dir(root.join("attachments")).unwrap().count(), 10);

        let long = save(&"š".repeat(300), "x");
        assert!(root.join("attachments").join(&long).is_file() && long.len() < 255);
        assert!(super::save(&root, "a.pdf", "application/pdf", b"x").is_err());
        assert_eq!(super::save(&root, "a", "image/jpeg", b"x").unwrap(), "a.jpg");
        std::fs::remove_dir_all(&root).unwrap();
    }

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
            for src in ["c.png", "", "/", "..", "x.txt", "../x.txt", "../../secret.png", "link.png",
                "https://x.hr/a.png", "//x.hr/a.png", "data:a.png"]
            {
                assert_eq!(find(src), None, "{src}");
            }
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}
