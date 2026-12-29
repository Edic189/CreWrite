//! Putting two versions of a note together, when both came from the same earlier one.
//!
//! Lines that only one of them changed are taken from it. Where both changed the same
//! lines, nothing is decided here: the user gets to see both.

use git2::{DiffOptions, Patch};
use serde::{Deserialize, Serialize};

use super::git_err;
use crate::error::AppResult;

/// A part of a note in which the two versions agree, or one of them has the only change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Piece {
    Settled { text: String },
    /// Both changed it, each in its own way.
    Clash { ours: String, theirs: String },
}

/// What to do with a clash.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pick {
    Ours,
    Theirs,
    /// One after the other.
    Both,
}

/// Lines `from..to` of the earlier version that became `new_from..new_to`.
#[derive(Debug, Clone, Copy)]
struct Hunk {
    from: usize,
    to: usize,
    new_from: usize,
    new_to: usize,
}

/// Put `ours` and `theirs` together. Without an earlier version (`base`) what only one of
/// them has is kept.
pub fn merge(base: Option<&str>, ours: &str, theirs: &str) -> AppResult<Vec<Piece>> {
    let pieces = match base {
        Some(base) => three_way(base, ours, theirs)?,
        None => two_way(ours, theirs)?,
    };
    Ok(pieces)
}

/// The text with every clash decided, or `None` if there aren't as many `picks`.
pub fn settle(pieces: &[Piece], picks: &[Pick]) -> Option<String> {
    let mut picks = picks.iter();
    let mut text = String::new();
    for piece in pieces {
        match piece {
            Piece::Settled { text: settled } => add(&mut text, settled),
            Piece::Clash { ours, theirs } => match picks.next()? {
                Pick::Ours => add(&mut text, ours),
                Pick::Theirs => add(&mut text, theirs),
                Pick::Both => {
                    add(&mut text, ours);
                    add(&mut text, theirs);
                }
            },
        }
    }
    picks.next().is_none().then_some(text)
}

/// The last line of a file can be without its end, and may not be the last one any more.
fn add(text: &mut String, more: &str) {
    if !text.is_empty() && !text.ends_with('\n') && !more.is_empty() {
        text.push('\n');
    }
    text.push_str(more);
}

fn three_way(base: &str, ours: &str, theirs: &str) -> AppResult<Vec<Piece>> {
    let (base_lines, our_lines, their_lines) = (lines(base), lines(ours), lines(theirs));
    let (our_hunks, their_hunks) = (hunks(base, ours)?, hunks(base, theirs)?);
    let mut pieces = Vec::new();
    let (mut i, mut j, mut at) = (0, 0, 0);
    while i < our_hunks.len() || j < their_hunks.len() {
        // The next change, and all that overlap or touch it, of both.
        let (first_i, first_j) = (i, j);
        let from = [our_hunks.get(i), their_hunks.get(j)].into_iter().flatten().map(|h| h.from).min().unwrap_or(at);
        let mut to = from;
        loop {
            if let Some(hunk) = our_hunks.get(i).filter(|h| h.from <= to) {
                to = to.max(hunk.to);
                i += 1;
            } else if let Some(hunk) = their_hunks.get(j).filter(|h| h.from <= to) {
                to = to.max(hunk.to);
                j += 1;
            } else {
                break;
            }
        }
        settled(&mut pieces, &base_lines[at..from]);
        let our_part = part(&our_lines, &our_hunks, first_i..i, from, to);
        let their_part = part(&their_lines, &their_hunks, first_j..j, from, to);
        if first_j == j || our_part == their_part {
            settled(&mut pieces, our_part);
        } else if first_i == i {
            settled(&mut pieces, their_part);
        } else {
            pieces.push(Piece::Clash { ours: our_part.concat(), theirs: their_part.concat() });
        }
        at = to;
    }
    settled(&mut pieces, &base_lines[at..]);
    Ok(pieces)
}

fn two_way(ours: &str, theirs: &str) -> AppResult<Vec<Piece>> {
    let (our_lines, their_lines) = (lines(ours), lines(theirs));
    let mut pieces = Vec::new();
    let mut at = 0;
    for hunk in hunks(ours, theirs)? {
        settled(&mut pieces, &our_lines[at..hunk.from]);
        let (our_part, their_part) = (&our_lines[hunk.from..hunk.to], &their_lines[hunk.new_from..hunk.new_to]);
        if our_part.is_empty() || their_part.is_empty() {
            settled(&mut pieces, our_part);
            settled(&mut pieces, their_part);
        } else {
            pieces.push(Piece::Clash { ours: our_part.concat(), theirs: their_part.concat() });
        }
        at = hunk.to;
    }
    settled(&mut pieces, &our_lines[at..]);
    Ok(pieces)
}

fn settled(pieces: &mut Vec<Piece>, lines: &[&str]) {
    if lines.is_empty() {
        return;
    }
    if let Some(Piece::Settled { text }) = pieces.last_mut() {
        add(text, &lines.concat());
    } else {
        pieces.push(Piece::Settled { text: lines.concat() });
    }
}

/// What lines `from..to` of the earlier version are now, where `changes` are the hunks in it.
fn part<'a, 'b>(
    lines: &'b [&'a str],
    hunks: &[Hunk],
    changes: std::ops::Range<usize>,
    from: usize,
    to: usize,
) -> &'b [&'a str] {
    // By how much the lines before a hunk have moved, and those after it.
    let before = |i: usize| match i.checked_sub(1).map(|i| hunks[i]) {
        Some(hunk) => hunk.new_to as isize - hunk.to as isize,
        None => 0,
    };
    let start = from as isize + before(changes.start);
    let end = to as isize + before(changes.end);
    &lines[start as usize..end as usize]
}

/// With the ends of the lines.
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

fn hunks(old: &str, new: &str) -> AppResult<Vec<Hunk>> {
    let mut options = DiffOptions::new();
    options.context_lines(0).interhunk_lines(0).force_text(true);
    let patch = Patch::from_buffers(old.as_bytes(), None, new.as_bytes(), None, Some(&mut options)).map_err(git_err)?;
    // Where a side has no lines, Git gives the line before, and otherwise counts from 1.
    let range = |start: u32, count: u32| {
        let start = if count == 0 { start } else { start - 1 } as usize;
        (start, start + count as usize)
    };
    (0..patch.num_hunks())
        .map(|i| {
            let (hunk, _) = patch.hunk(i).map_err(git_err)?;
            let (from, to) = range(hunk.old_start(), hunk.old_lines());
            let (new_from, new_to) = range(hunk.new_start(), hunk.new_lines());
            Ok(Hunk { from, to, new_from, new_to })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settled(text: &str) -> Piece {
        Piece::Settled { text: text.into() }
    }
    fn clash(ours: &str, theirs: &str) -> Piece {
        Piece::Clash { ours: ours.into(), theirs: theirs.into() }
    }

    #[test]
    fn changes_in_different_places_go_together() {
        let base = "# Popis\n\nmlijeko\nkruh\njaja\n\nKraj\n";
        let ours = "# Popis za subotu\n\nmlijeko\nkruh\njaja\n\nKraj\n";
        let theirs = "# Popis\n\nmlijeko\nkruh\njaja\nsir\n\nKraj\nI još nešto";
        let merged = merge(Some(base), ours, theirs).unwrap();
        assert_eq!(merged, [settled("# Popis za subotu\n\nmlijeko\nkruh\njaja\nsir\n\nKraj\nI još nešto")]);
        // It doesn't matter which one is ours, and the same change in both is one.
        assert_eq!(merge(Some(base), theirs, ours).unwrap(), merged);
        assert_eq!(merge(Some(base), ours, ours).unwrap(), [settled(ours)]);
        assert_eq!(merge(Some(base), base, theirs).unwrap(), [settled(theirs)]);
        assert_eq!(merge(Some(base), "", base).unwrap(), []);
    }

    #[test]
    fn the_same_place_is_left_to_the_user() {
        let base = "prvi\ndrugi\ntreći\nčetvrti\n";
        let pieces = merge(Some(base), "prvi\nnaš\ntreći\nčetvrti\n", "prvi\nnjihov\ntreći\n4.\n").unwrap();
        assert_eq!(pieces, [settled("prvi\n"), clash("naš\n", "njihov\n"), settled("treći\n4.\n")]);
        let text = |pick| settle(&pieces, &[pick]).unwrap();
        assert_eq!(text(Pick::Ours), "prvi\nnaš\ntreći\n4.\n");
        assert_eq!(text(Pick::Theirs), "prvi\nnjihov\ntreći\n4.\n");
        assert_eq!(text(Pick::Both), "prvi\nnaš\nnjihov\ntreći\n4.\n");
        assert_eq!(settle(&pieces, &[]), None);
        assert_eq!(settle(&pieces, &[Pick::Ours, Pick::Ours]), None);

        // Both wrote on at the end, where the last line had no end.
        let pieces = merge(Some("a"), "a\nnaš", "a\nnjihov").unwrap();
        assert_eq!(settle(&pieces, &[Pick::Both]).unwrap(), "a\nnaš\na\nnjihov");
        // One deleted what the other changed.
        assert_eq!(merge(Some("a\nb\nc\n"), "a\nc\n", "a\nB\nc\n").unwrap(), [settled("a\n"), clash("", "B\n"), settled("c\n")]);
    }

    #[test]
    fn two_new_notes_with_one_name_keep_what_each_has() {
        let pieces = merge(None, "# Danas\n- kava\n", "# Danas\n- kava\n- šetnja\n").unwrap();
        assert_eq!(pieces, [settled("# Danas\n- kava\n- šetnja\n")]);
        let pieces = merge(None, "# Danas\n- kava\n", "# Danas\n- čaj\n").unwrap();
        assert_eq!(pieces, [settled("# Danas\n"), clash("- kava\n", "- čaj\n")]);
        assert_eq!(merge(None, "", "x\n").unwrap(), [settled("x\n")]);
    }

    /// Whatever is changed: no line that one of them added is lost, one side alone changes
    /// nothing, and both ways round give the same clashes.
    #[test]
    fn nothing_that_was_written_is_lost() {
        let mut seed = 7u32;
        let mut random = move |below: usize| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) as usize % below
        };
        for round in 0..3000 {
            let base: Vec<String> = (0..random(9)).map(|_| format!("{}\n", random(4))).collect();
            let mut version = |name: &str| {
                let mut lines = base.clone();
                for n in 0..random(4) {
                    let at = random(lines.len() + 1);
                    match random(3) {
                        0 if at < lines.len() => drop(lines.remove(at)),
                        1 if at < lines.len() => lines[at] = format!("{name}{n}\n"),
                        _ => lines.insert(at, format!("{name}{n}\n")),
                    }
                }
                let mut text = lines.concat();
                if random(5) == 0 {
                    text.pop();
                }
                text
            };
            let (ours, theirs, base) = (version("o"), version("t"), base.concat());
            let pieces = merge(Some(&base), &ours, &theirs).unwrap();
            let clashes = pieces.iter().filter(|piece| matches!(piece, Piece::Clash { .. })).count();
            let both = settle(&pieces, &vec![Pick::Both; clashes]).unwrap();
            for line in ours.lines().chain(theirs.lines()).filter(|line| line.starts_with(['o', 't'])) {
                assert!(both.lines().any(|kept| kept == line), "{round}: {line} of {base:?} {ours:?} {theirs:?} in {both:?}");
            }
            let other = merge(Some(&base), &theirs, &ours).unwrap();
            assert_eq!(other.len(), pieces.len(), "{round}: {base:?} {ours:?} {theirs:?}");
            assert_eq!(merge(Some(&base), &ours, &base).unwrap().iter().map(|p| match p { Piece::Settled { text } => text.as_str(), _ => "!" }).collect::<String>(), ours);

            let union = merge(None, &ours, &theirs).unwrap();
            let clashes = union.iter().filter(|piece| matches!(piece, Piece::Clash { .. })).count();
            let both = settle(&union, &vec![Pick::Both; clashes]).unwrap();
            for line in ours.lines().chain(theirs.lines()) {
                assert!(both.lines().any(|kept| kept == line), "{round}: {line} in {both:?}");
            }
        }
    }
}
