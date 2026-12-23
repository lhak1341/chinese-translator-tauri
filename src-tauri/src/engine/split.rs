//! Chooses the entries that cover a text (ADR-121).

use std::cmp::Ordering;
use std::mem::take;
use std::ops::Range;

use super::counts::Counts;
use super::dictionaries::{Dictionaries, Entry, Trie, Walk};
use super::explain::{Score, Step};
use super::numbers;
use super::patterns::{self, LostReading, Match};
use super::pieces::{cut, Piece, PieceKind};
use super::Kind;

/// A stretch of the source and what was chosen for it. A split is a list of these that, joined,
/// is the text.
#[derive(Debug)]
pub struct Chosen<'a> {
    pub source: &'a str,
    pub kind: Kind,
    pub wording: Wording<'a>,
}

/// Where the translation of a stretch comes from.
#[derive(Debug, Clone)]
pub enum Wording<'a> {
    Entry(&'a Entry),
    /// A pattern's, with its variables filled in.
    Pattern(Match<'a>),
    /// The number rule's: no dictionary entry holds it.
    Number(String),
    /// `TAEL`, in place of what this entry of 两 has (`alone_after`).
    Tael(&'a Entry),
    /// The source text stands as it is.
    Unchanged,
}

impl<'a> Wording<'a> {
    /// As the dictionary has it, the tael aside: a pattern's still holds its letters. `None` when the source text
    /// stands as it is.
    pub fn translation(&self) -> Option<&str> {
        match self {
            Wording::Entry(Entry { translation, .. }) => Some(translation),
            Wording::Pattern(found) => Some(&found.pattern.entry.translation),
            Wording::Number(number) => Some(number),
            Wording::Tael(_) => Some(TAEL),
            Wording::Unchanged => None,
        }
    }

    pub fn entry(&self) -> Option<&'a Entry> {
        match self {
            Wording::Entry(entry) | Wording::Tael(entry) => Some(entry),
            Wording::Pattern(found) => Some(&found.pattern.entry),
            Wording::Number(_) | Wording::Unchanged => None,
        }
    }
}

/// 两 as the unit of weight, and what `characters` has to give it for the rule to hold. Today's engine
/// has the same two (`NumberLiangFix.ts`).
const TAEL: &str = "lượng";
const TAEL_ENTRY: &str = "lưỡng";

/// An entry that could cover the text from some piece on.
#[derive(Debug, Clone)]
pub struct Candidate<'a> {
    pub kind: Kind,
    pub wording: Wording<'a>,
    /// The piece after its last.
    pub next: usize,
}

/// The character-only reading: every piece by itself.
pub fn one_by_one<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
) -> Vec<Chosen<'a>> {
    pieces.iter().map(|piece| alone(text, piece, dictionaries)).collect()
}

/// Two scores this close are equal: the rest is rounding.
const TIE: f64 = 1e-6;

/// What the entries of a split add up to.
#[derive(Debug, Clone, Copy, Default)]
pub struct Total {
    entries: usize,
    /// From the word counts.
    cost: f64,
    /// The sum of the places the entries start at, in pieces (a Chinese character is one).
    starts: usize,
}

impl Total {
    /// This split with one more entry in front.
    fn with(self, start: usize, cost: f64) -> Total {
        Total { entries: self.entries + 1, cost: self.cost + cost, starts: self.starts + start }
    }

    /// Which split of the same text wins, the lesser: fewer entries, then the lower cost less the
    /// starts. Later starts mean longer words first, so that is the lean of 1 to the longer first word.
    pub fn compare(&self, other: &Total) -> Ordering {
        self.entries.cmp(&other.entries).then(self.compare_words(other))
    }

    fn compare_words(&self, other: &Total) -> Ordering {
        let lean = self.starts as f64 - other.starts as f64;
        let score = self.cost - other.cost - lean;
        if score.abs() < TIE {
            Ordering::Equal
        } else {
            score.total_cmp(&0.0)
        }
    }

    /// The step that decides between two splits of the same text.
    pub fn decided_by(&self, other: &Total) -> Step {
        if self.entries != other.entries {
            Step::FewerEntries
        } else if self.compare_words(other).is_ne() {
            Step::WordCounts
        } else {
            Step::LongerFirstEntry
        }
    }

    /// What `compare` reads, with the starts counted from the piece the split starts at. Between two
    /// splits with as many entries that changes nothing.
    pub fn score_from(&self, at: usize) -> Score {
        let starts = self.starts - at * self.entries;
        Score { entries: self.entries, words: self.cost - starts as f64 }
    }
}

/// Every candidate the search weighed, for an explanation. A translation notes nothing.
#[derive(Default)]
pub struct Notes<'a> {
    /// By the piece they start at, shorter ones first, those of the same text in the order that
    /// decides.
    pub candidates: Vec<Vec<Candidate<'a>>>,
    /// The readings of patterns that another of the same text beat.
    pub readings: Vec<LostReading<'a>>,
}

/// The total of a split with one more entry: from one piece to before another, or, without a wording,
/// a piece by itself, which counts only when it is an entry.
pub fn add(
    text: &str,
    pieces: &[Piece],
    counts: &Counts,
    at: usize,
    next: usize,
    wording: Option<&Wording>,
    total: Total,
) -> Total {
    if wording.is_none() && !is_entry_alone(pieces[at].kind) {
        return total;
    }
    let source = &text[pieces[at].start..pieces[next - 1].end];
    total.with(at, counts.cost(wording.unwrap_or(&Wording::Unchanged), source))
}

/// The full reading: the split with the fewest entries, then by word counts with a lean to the
/// longer first word, then the longer first entry.
pub fn best<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
    counts: &Counts,
) -> Vec<Chosen<'a>> {
    join(text, pieces, dictionaries, search(text, pieces, dictionaries, counts, None))
}

/// The candidate that starts the best split of the text from each piece on, `None` where the piece
/// stands alone. What it weighed goes to `notes`.
pub fn search<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
    counts: &Counts,
    mut notes: Option<&mut Notes<'a>>,
) -> Vec<Option<Candidate<'a>>> {
    if let Some(notes) = &mut notes {
        notes.candidates = vec![vec![]; pieces.len()];
    }
    let readings = notes.as_mut().map(|notes| &mut notes.readings);
    let mut patterns = patterns::find(text, pieces, dictionaries, readings);
    let add = |at, next, wording: Option<&Wording>, total| add(text, pieces, counts, at, next, wording, total);
    // From the end: the best split of the text from each piece on, and the candidate that starts it,
    // none where the piece stands alone. Choosing the longer first entry of a tie at every piece
    // makes the whole split the one whose first difference is the longer entry.
    let mut totals = vec![Total::default(); pieces.len() + 1];
    let mut first: Vec<Option<Candidate>> = vec![None; pieces.len()];
    for at in (0..pieces.len()).rev() {
        let mut candidates = candidates_at(text, pieces, at, dictionaries, take(&mut patterns[at]));
        if let Some(notes) = &mut notes {
            notes.candidates[at] = candidates.clone();
        }
        candidates.dedup_by_key(|candidate| candidate.next);
        let mut least = add(at, at + 1, None, totals[at + 1]);
        for candidate in candidates {
            let next = candidate.next;
            let total = add(at, next, Some(&candidate.wording), totals[next]);
            // They come shorter first, so a tie goes to the longer, and to a candidate over the piece
            // alone: for the same text its count is the same.
            if total.compare(&least).is_le() {
                least = total;
                first[at] = Some(candidate);
            }
        }
        totals[at] = least;
    }
    first
}

/// The split that starts with the first of these and goes on with the one where each ends.
pub fn join<'a>(
    text: &'a str,
    pieces: &[Piece<'a>],
    dictionaries: &'a Dictionaries,
    mut first: Vec<Option<Candidate<'a>>>,
) -> Vec<Chosen<'a>> {
    let mut split = vec![];
    let mut at = 0;
    while at < pieces.len() {
        if let Some(Candidate { kind, wording, next }) = first[at].take() {
            let source = &text[pieces[at].start..pieces[next - 1].end];
            split.push(Chosen { source, kind, wording });
            at = next;
        } else {
            let before = split.last().map(|chosen: &Chosen| &chosen.wording);
            split.push(alone_after(before, text, &pieces[at], dictionaries));
            at += 1;
        }
    }
    split
}

/// Whether a piece that nothing holds counts as an entry: any letter or digit, not a mark or space.
pub fn is_entry_alone(kind: PieceKind) -> bool {
    matches!(kind, PieceKind::Han(_) | PieceKind::Ascii | PieceKind::Foreign)
}

/// Whether a phrase can hold this piece. A mark or a line break cuts the text for it.
pub fn in_phrase(kind: PieceKind) -> bool {
    matches!(kind, PieceKind::Han(_) | PieceKind::Ascii | PieceKind::Slash(_))
}

/// Whether a name can hold this piece: marks too (ADR-112).
pub fn in_name(kind: PieceKind) -> bool {
    in_phrase(kind) || matches!(kind, PieceKind::Mark(_) | PieceKind::Foreign)
}

/// The candidates that start at a piece, shorter ones first. For the same text the first wins: a
/// pattern without variables, a name, a pattern with variables, a number, a phrase.
fn candidates_at<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    dictionaries: &'a Dictionaries,
    patterns: Vec<Candidate<'a>>,
) -> Vec<Candidate<'a>> {
    let entry = |kind| {
        move |(entry, next)| Candidate { kind, wording: Wording::Entry(entry), next }
    };
    let (fixed, filled): (Vec<_>, Vec<_>) = 
        patterns.into_iter().partition(|found| patterns::is_fixed(&found.wording));
    let mut found = vec![];
    found.extend(fixed);
    found.extend(names_at(text, pieces, at, dictionaries).into_iter().map(entry(Kind::Name)));
    found.extend(filled);
    found.extend(numbers_at(text, pieces, at));
    found.extend(phrases_at(text, pieces, at, dictionaries).into_iter().map(entry(Kind::Phrase)));
    found.sort_by_key(|candidate| candidate.next); // Stable, so the order above decides.
    found
}

/// Every phrase that starts at a piece, with the piece after its last.
pub fn phrases_at<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    dictionaries: &'a Dictionaries,
) -> Vec<(&'a Entry, usize)> {
    matches_at(text, pieces, at, &dictionaries.phrases, in_phrase)
}

/// Every name that starts at a piece, with the piece after its last.
pub fn names_at<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    dictionaries: &'a Dictionaries,
) -> Vec<(&'a Entry, usize)> {
    matches_at(text, pieces, at, &dictionaries.names, in_name)
}

/// Every entry of a dictionary that starts at a piece. A match reads through spaces, and stops at a
/// piece its kind of entry cannot hold.
fn matches_at<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    entries: &'a Trie,
    can_hold: fn(PieceKind) -> bool,
) -> Vec<(&'a Entry, usize)> {
    let mut found = vec![];
    each_match(text, pieces, at, entries, can_hold, |walk, next| {
        found.extend(walk.entry().map(|entry| (entry, next)));
    });
    found
}

/// Hands every match of `matches_at` to `found`, with the piece after its last.
pub fn each_match<'a>(
    text: &str,
    pieces: &[Piece],
    at: usize,
    entries: &'a Trie,
    can_hold: fn(PieceKind) -> bool,
    mut found: impl FnMut(&Walk<'a>, usize),
) {
    let mut walk = entries.walk();
    for (next, piece) in pieces.iter().enumerate().skip(at) {
        if matches!(piece.kind, PieceKind::Space) && next > at {
            continue;
        }
        if !can_hold(piece.kind) || !walk.read(&text[piece.start..piece.end]) {
            break;
        }
        if walk.entry().is_some() {
            found(&walk, next + 1);
        }
    }
}

fn numbers_at<'a>(text: &str, pieces: &[Piece], at: usize) -> Vec<Candidate<'a>> {
    let mut found = vec![];
    each_number(text, pieces, at, |number, next| {
        found.push(Candidate { kind: Kind::Number, wording: Wording::Number(number), next });
    });
    found
}

/// Hands every number that starts at a piece to `found`, with the piece after its last. Only Han
/// numerals side by side make one.
pub fn each_number(
    text: &str,
    pieces: &[Piece],
    at: usize,
    mut found: impl FnMut(String, usize),
) {
    for (next, piece) in pieces.iter().enumerate().skip(at).take(numbers::LONGEST) {
        if !matches!(piece.kind, PieceKind::Han(character) if numbers::is_numeral(character)) {
            break;
        }
        if let Some(number) = numbers::convert(&text[pieces[at].start..piece.end]) {
            found(number, next + 1);
        }
    }
}

/// Choices made elsewhere, in order and apart, with the source range of each in bytes. The text that
/// no choice covers stands piece by piece, as in the character-only reading.
pub fn given<'a>(
    text: &'a str,
    choices: impl Iterator<Item = (Range<usize>, Kind, Wording<'a>)>,
    dictionaries: &'a Dictionaries,
) -> Vec<Chosen<'a>> {
    let one_by_one = |text: &'a str| {
        let pieces = cut(text, &dictionaries.punctuation);
        one_by_one(text, &pieces, dictionaries)
    };
    let mut split = vec![];
    let mut at = 0;
    for (source, kind, wording) in choices {
        split.extend(one_by_one(&text[at..source.start]));
        at = source.end;
        split.push(Chosen { source: &text[source], kind, wording });
    }
    split.extend(one_by_one(&text[at..]));
    split
}

/// A piece that no candidate holds, in a full reading: right after a plain number, 两 is the tael
/// (五百二十两 is 520 lượng). Which split wins does not depend on it.
pub fn alone_after<'a>(
    before: Option<&Wording>,
    text: &'a str,
    piece: &Piece<'a>,
    dictionaries: &'a Dictionaries,
) -> Chosen<'a> {
    let mut chosen = alone(text, piece, dictionaries);
    let follows_number =
        matches!(before, Some(Wording::Number(number)) if numbers::is_plain(number));
    match chosen.wording {
        Wording::Entry(entry)
            if follows_number && chosen.source == "两" && entry.translation == TAEL_ENTRY =>
        {
            chosen.wording = Wording::Tael(entry);
        }
        _ => {}
    }
    chosen
}

/// A piece that no candidate holds, by itself.
pub fn alone<'a>(text: &'a str, piece: &Piece<'a>, dictionaries: &'a Dictionaries) -> Chosen<'a> {
    let (kind, entry) = match piece.kind {
        PieceKind::Han(character) => match dictionaries.character(character) {
            Some(entry) => (Kind::Character, Some(entry)),
            None => (Kind::Untranslated, None),
        },
        PieceKind::Mark(entry) | PieceKind::Slash(entry) => (Kind::Punctuation, entry),
        PieceKind::Ascii | PieceKind::Space | PieceKind::Break | PieceKind::Foreign => {
            (Kind::Plain, None)
        }
    };
    let wording = entry.map_or(Wording::Unchanged, Wording::Entry);
    Chosen { source: &text[piece.start..piece.end], kind, wording }
}
