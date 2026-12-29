//! The fonts that are installed on this computer, to choose from in the settings.

use objc2::MainThreadMarker;
use objc2_app_kit::{NSFontManager, NSFontTraitMask};

/// The names of all that have Latin letters, in the order of the alphabet. The others,
/// like those with symbols only, can't be used for a note.
pub fn families(main: MainThreadMarker) -> Vec<String> {
    let manager = NSFontManager::sharedFontManager(main);
    let mut names: Vec<String> = manager
        .availableFontFamilies()
        .iter()
        .filter(|family| {
            // Names with a dot are the system's own.
            !family.to_string().starts_with('.')
                && manager
                    .fontWithFamily_traits_weight_size(family, NSFontTraitMask(0), 5, 12.0)
                    .is_some_and(|font| {
                        let letters = font.coveredCharacterSet();
                        "aZ".encode_utf16().all(|letter| letters.characterIsMember(letter))
                    })
        })
        .map(|family| family.to_string())
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names
}
