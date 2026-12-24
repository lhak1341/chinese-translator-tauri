//! The native translation engine (spec #153, ADR-121): a text in, finished Vietnamese and a list
//! of spans out. Pure: it is handed the dictionaries and the text, with no Tauri and no
//! filesystem. The Reader and the Translator each use it unless their setting is off;
//! `bun run explain` prints its result, and from a request of its own (`explain`) what lost and why.
//!
//! One request goes through three steps:
//! 1. `pieces` cuts the text into pieces that no entry can split.
//! 2. `split` covers the pieces with entries, by the scoring rule; `counts` settles its ties.
//! 3. `finish` writes the text in one walk and records where each span landed.
//!
//! `counting` makes the counts, by the same candidates, from novels it is handed (`word_counts.rs`
//! reads them and keeps the file).
//!
//! It knows patterns, names, numbers, phrases, single characters and punctuation. It reads and
//! writes NFC; `nfc` leads the source ranges back to the text as sent.

mod counting;
mod counts;
mod dictionaries;
mod explain;
mod finish;
mod nfc;
mod numbers;
mod patterns;
mod pieces;
mod split;

pub use counting::{Counter, Sought};
pub use counts::Counts;
pub use dictionaries::read_with;
use dictionaries::Dictionaries;
pub use explain::{Explanation, LostEntry, LostSplit, ReadingScore, ReadingScores, Score, Step};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use pieces::Piece;
use split::{Chosen, Notes, Wording};

/// The dictionaries, indexed once and read by every request, and the word counts.
pub struct Engine {
    dictionaries: Dictionaries,
    counts: Counts,
}

/// Which readings a request asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Readings {
    Both,
    CharacterOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Translation {
    /// `None` when only the character-only reading was asked for.
    pub full: Option<Reading>,
    pub character_only: Reading,
}

/// Finished text, and spans that cover every source character exactly once, in order.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Reading {
    pub text: String,
    pub spans: Vec<Span>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Span {
    /// Where it is in the text exactly as sent.
    pub source: Range,
    /// Where it is in the finished text; `None` when it is dropped, as an indent is.
    pub output: Option<Range>,
    pub kind: Kind,
    /// As written in the dictionary, or what the number rule wrote. One exception: `lưỡng`
    /// of `characters` is `lượng` for 两 right after a plain number. A pattern's still holds its
    /// letters (`Y của X`). `None` when the source text stands unchanged.
    pub translation: Option<String>,
    /// `None` when no dictionary entry made it.
    pub origin: Option<Origin>,
    /// Patterns only.
    pub variables: Vec<Variable>,
}

/// UTF-16 code units, as JavaScript strings count.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Range {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Pattern,
    Name,
    Phrase,
    Number,
    Character,
    Punctuation,
    /// A Chinese character with no entry.
    Untranslated,
    /// Spaces, line breaks, and Latin text or digits no entry claims.
    Plain,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Origin {
    pub dictionary: String,
    pub key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Variable {
    pub letter: char,
    pub source: Range,
    pub output: Option<Range>,
    /// As in `Span`.
    pub translation: String,
    pub origin: Option<Origin>,
    /// The entries that fill the variables of a pattern that fills this one, which are not listed
    /// as variables themselves. A pattern holds one inside another at most, so there is no more.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub within: Vec<Origin>,
}

/// What today's engine chose for a stretch of a text (the finishing check).
#[derive(Debug, Clone, Deserialize)]
pub struct Choice {
    pub source: Range,
    pub kind: Kind,
    /// As it goes into the text, a pattern's variables filled in.
    pub translation: String,
}

impl Engine {
    /// `dictionaries` maps a dictionary's id to its JSON, as the app-data files hold it. `active`
    /// lists the name dictionaries to read; names in any other are ignored. Without counts
    /// (the default), a tie goes to the longer first word.
    pub fn new(dictionaries: &Map<String, Value>, active: &[&str], counts: Counts) -> Self {
        Engine { dictionaries: Dictionaries::new(dictionaries, active), counts }
    }

    pub fn translate(&self, text: &str, readings: Readings) -> Translation {
        let sent = nfc::Sent::new(text);
        let pieces = self.cut(&sent);
        let text = &*sent.text;
        let full = (readings == Readings::Both).then(|| {
            finish(&sent, &split::best(text, &pieces, &self.dictionaries, &self.counts))
        });
        Translation { full, character_only: self.character_only(&sent, &pieces) }
    }

    /// Why the full reading of a text is as it is: both readings, as `translate` returns them, and
    /// every candidate that lost.
    pub fn explain(&self, text: &str) -> Explanation {
        let sent = nfc::Sent::new(text);
        let pieces = self.cut(&sent);
        let text = &*sent.text;
        let (dictionaries, counts) = (&self.dictionaries, &self.counts);
        let mut notes = Notes::default();
        let first = split::search(text, &pieces, dictionaries, counts, Some(&mut notes));
        let (splits, entries) =
            explain::losers(text, &sent, &pieces, dictionaries, counts, &first, notes);
        let full = finish(&sent, &split::join(text, &pieces, dictionaries, first));
        let character_only = self.character_only(&sent, &pieces);
        Explanation { translation: Translation { full: Some(full), character_only }, splits, entries }
    }

    fn cut(&self, sent: &nfc::Sent) -> Vec<Piece<'_>> {
        let mut pieces = pieces::cut(&sent.text, &self.dictionaries.punctuation);
        sent.join(&mut pieces);
        pieces
    }

    fn character_only(&self, sent: &nfc::Sent, pieces: &[Piece]) -> Reading {
        finish(sent, &split::one_by_one(&sent.text, pieces, &self.dictionaries))
    }

    /// Finishes choices this engine did not make, so that its finishing can be compared with today's
    /// by itself (`bun run finishing-check`). `text` is in NFC; the choices are in order and apart.
    pub fn finish_choices(&self, text: &str, choices: &[Choice]) -> Reading {
        let mut bytes = vec![];
        for (at, c) in text.char_indices() {
            bytes.extend(std::iter::repeat_n(at, c.len_utf16()));
        }
        bytes.push(text.len());
        let choices = choices.iter().map(|Choice { source, kind, translation }| {
            // No entry is known for it, as for a number.
            let wording = Wording::Number(translation.clone());
            (bytes[source.start]..bytes[source.end], *kind, wording)
        });
        finish::finish(&split::given(text, choices, &self.dictionaries))
    }
}

/// Writes the finished text, its source ranges in the text as sent.
fn finish(sent: &nfc::Sent, split: &[Chosen]) -> Reading {
    let mut reading = finish::finish(split);
    reading.spans.iter_mut().for_each(|span| sent.restore(span));
    reading
}
