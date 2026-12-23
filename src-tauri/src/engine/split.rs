//! Chooses the entries that cover a text (ADR-121).

use super::dictionaries::{Dictionaries, Entry};
use super::pieces::{Piece, PieceKind};
use super::Kind;

/// A stretch of the source and the entry chosen for it. A split is a list of these that, joined,
/// is the text.
#[derive(Debug)]
pub struct Chosen<'a> {
    pub source: &'a str,
    pub kind: Kind,
    /// `None`: the source text stands as it is.
    pub entry: Option<&'a Entry>,
}

/// The character-only reading: every piece by itself.
pub fn one_by_one<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
) -> Vec<Chosen<'a>> {
    pieces.iter().map(|piece| alone(text, piece, dictionaries)).collect()
}

/// The full reading: the split with the fewest entries, then the longer first entry.
pub fn fewest_entries<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
) -> Vec<Chosen<'a>> {
    // From the end: how few entries cover the text from each piece on, and the phrase that starts
    // that split with the piece after its last. Choosing the longer first entry at every piece
    // makes the whole split the one whose first difference is the longer entry.
    let mut fewest = vec![0; pieces.len() + 1];
    let mut phrase: Vec<Option<(&Entry, usize)>> = vec![None; pieces.len()];
    for at in (0..pieces.len()).rev() {
        fewest[at] = fewest[at + 1] + usize::from(can_join(pieces[at].kind));
        for (entry, next) in phrases_at(text, pieces, at, dictionaries) {
            // Longer phrases come later, and a phrase of one character beats the character: on a
            // tie the later candidate wins.
            let count = 1 + fewest[next];
            if count <= fewest[at] {
                fewest[at] = count;
                phrase[at] = Some((entry, next));
            }
        }
    }

    let mut split = vec![];
    let mut at = 0;
    while at < pieces.len() {
        if let Some((entry, next)) = phrase[at] {
            let source = &text[pieces[at].start..pieces[next - 1].end];
            split.push(Chosen { source, kind: Kind::Phrase, entry: Some(entry) });
            at = next;
        } else {
            split.push(alone(text, &pieces[at], dictionaries));
            at += 1;
        }
    }
    split
}

/// Whether an entry can hold this piece. One that nothing holds counts as an entry itself.
fn can_join(kind: PieceKind) -> bool {
    matches!(kind, PieceKind::Han(_) | PieceKind::Ascii)
}

/// Every phrase that starts at a piece, shortest first, with the piece after its last. A phrase
/// reads through spaces, and stops at a line break or a mark.
fn phrases_at<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    dictionaries: &'a Dictionaries,
) -> Vec<(&'a Entry, usize)> {
    let mut found = vec![];
    let mut walk = dictionaries.phrases.walk();
    for (next, piece) in pieces.iter().enumerate().skip(at) {
        if matches!(piece.kind, PieceKind::Space) && next > at {
            continue;
        }
        if !can_join(piece.kind) || !walk.read(&text[piece.start..piece.end]) {
            break;
        }
        if let Some(entry) = walk.entry() {
            found.push((entry, next + 1));
        }
    }
    found
}

/// A piece that no phrase holds.
fn alone<'a>(text: &'a str, piece: &Piece<'a>, dictionaries: &'a Dictionaries) -> Chosen<'a> {
    let (kind, entry) = match piece.kind {
        PieceKind::Han(character) => match dictionaries.character(character) {
            Some(entry) => (Kind::Character, Some(entry)),
            None => (Kind::Untranslated, None),
        },
        PieceKind::Mark(entry) => (Kind::Punctuation, entry),
        PieceKind::Ascii | PieceKind::Space | PieceKind::Break | PieceKind::Foreign => {
            (Kind::Plain, None)
        }
    };
    Chosen { source: &text[piece.start..piece.end], kind, entry }
}
