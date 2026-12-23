//! The native translation engine (spec #153, ADR-121): a text in, finished Vietnamese and a list
//! of spans out. Pure: it is handed the dictionaries and the text, with no Tauri and no
//! filesystem. No screen uses it yet; `bun run explain` prints its result.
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
mod finish;
mod nfc;
mod numbers;
mod patterns;
mod pieces;
mod split;

pub use counting::Counter;
pub use counts::Counts;
use dictionaries::Dictionaries;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use split::{Chosen, Wording};

/// The dictionaries, indexed once and read by every request, and the word counts.
pub struct Engine {
    dictionaries: Dictionaries,
    counts: Counts,
}

/// Which readings a request asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
    /// As written in the dictionary, or what the number rule wrote. A pattern's still holds its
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
    /// As in `Span`. When a pattern fills the variable, its own variables are not listed.
    pub translation: String,
    pub origin: Option<Origin>,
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
        let text = &*sent.text;
        let mut pieces = pieces::cut(text, &self.dictionaries.punctuation);
        sent.join(&mut pieces);
        let finish = |split: Vec<Chosen>| {
            let mut reading = finish::finish(&split);
            sent.restore(&mut reading);
            reading
        };
        let full = (readings == Readings::Both)
            .then(|| finish(split::best(text, &pieces, &self.dictionaries, &self.counts)));
        let character_only = finish(split::one_by_one(text, &pieces, &self.dictionaries));
        Translation { full, character_only }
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
