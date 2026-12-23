//! The native translation engine (spec #153, ADR-121): a text in, finished Vietnamese and a list
//! of spans out. Pure: it is handed the dictionaries and the text, with no Tauri and no
//! filesystem. No screen uses it yet; `bun run explain` prints its result.
//!
//! One request goes through three steps:
//! 1. `pieces` cuts the text into pieces that no entry can split.
//! 2. `split` covers the pieces with entries, by the scoring rule.
//! 3. `finish` writes the text in one walk and records where each span landed.
//!
//! It knows patterns, names, numbers, phrases, single characters and punctuation. The full rule for
//! choosing between readings of a pattern (#157), word counts (#158) and the full finishing rules
//! (#159) have their own tickets.

mod dictionaries;
mod finish;
mod numbers;
mod patterns;
mod pieces;
mod split;

use dictionaries::Dictionaries;
use serde::Serialize;
use serde_json::{Map, Value};

/// The dictionaries, indexed once and read by every request.
pub struct Engine {
    dictionaries: Dictionaries,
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
    /// Where it is in the finished text; `None` when the translation drops it.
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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Range {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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

impl Engine {
    /// `dictionaries` maps a dictionary's id to its JSON, as the app-data files hold it. `active`
    /// lists the name dictionaries to read; names in any other are ignored.
    pub fn new(dictionaries: &Map<String, Value>, active: &[&str]) -> Self {
        Engine { dictionaries: Dictionaries::new(dictionaries, active) }
    }

    pub fn translate(&self, text: &str, readings: Readings) -> Translation {
        let pieces = pieces::cut(text, &self.dictionaries);
        let full = (readings == Readings::Both)
            .then(|| finish::finish(&split::fewest_entries(text, &pieces, &self.dictionaries)));
        let character_only =
            finish::finish(&split::one_by_one(text, &pieces, &self.dictionaries));
        Translation { full, character_only }
    }
}
