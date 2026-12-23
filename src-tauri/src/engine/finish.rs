//! Writes the finished text in one walk over the chosen entries, and records where each one landed.
//! Nothing edits or searches the text afterwards, so the ranges cannot drift.
//!
//! This fills in a pattern's variables and joins the words. Capitals, indents and the other rules of
//! spec #153's section 4 are ticket #159.

use super::patterns::{is_variable, Filling, Match, NUMBER};
use super::split::{Chosen, Wording};
use super::{numbers, Kind, Origin, Range, Reading, Span, Variable};

/// Marks the text after which stays attached to: brackets and quotes, as the punctuation
/// dictionary writes them and as the book does.
const OPENING: &str = "([{<«“‘（［｛【〔〖《〈「『﹁";

pub fn finish(split: &[Chosen]) -> Reading {
    let mut text = String::new();
    let mut spans: Vec<Span> = Vec::with_capacity(split.len());
    let (mut source_at, mut output_at) = (0, 0);
    // Whether the last text written is the book's own, letter for letter.
    let mut was_verbatim = false;

    for chosen in split {
        let source = Range { start: source_at, end: source_at + utf16_len(chosen.source) };
        source_at = source.end;

        let translation = chosen.wording.translation();
        let Written { text: written, fillings } = write(&chosen.wording, chosen.source);
        let verbatim = translation.is_none() && chosen.kind != Kind::Untranslated;
        if !(was_verbatim && verbatim) && needs_space(&text, &written) {
            text.push(' ');
            output_at += 1;
        }
        was_verbatim = verbatim;
        text.push_str(&written);
        let output = Range { start: output_at, end: output_at + utf16_len(&written) };
        output_at = output.end;

        spans.push(Span {
            source,
            output: Some(output),
            kind: chosen.kind,
            translation: translation.map(str::to_string),
            origin: origin(&chosen.wording),
            variables: fillings
                .into_iter()
                .map(|(filling, place)| variable(filling, place, source.start, output.start))
                .collect(),
        });
    }
    Reading { text, spans }
}

/// What one entry writes.
struct Written<'a> {
    text: String,
    /// What fills each variable of a pattern, and the word it left in `text` with its place there;
    /// none when the translation leaves the variable out.
    fillings: Vec<(&'a Filling<'a>, Option<(Range, String)>)>,
}

fn write<'a>(wording: &'a Wording, source: &str) -> Written<'a> {
    if let Wording::Pattern(found) = wording {
        return fill(found);
    }
    let text = wording.translation().unwrap_or(source).to_string();
    Written { text, fillings: vec![] }
}

/// Writes a pattern's translation with its variables filled in. A letter the pattern does not have
/// stands as it is. A letter the translation holds twice has the place where it comes first.
fn fill<'a>(found: &'a Match) -> Written<'a> {
    let template: Vec<char> = found.pattern.entry.translation.chars().collect();
    let mut text = String::new();
    let mut fillings: Vec<_> = found.fillings.iter().map(|filling| (filling, None)).collect();
    let mut at = 0;
    while at < template.len() {
        let letter = template[at];
        at += 1;
        let filling = found.fillings.iter().find(|filling| filling.letter == letter);
        let Some(filling) = filling.filter(|_| is_variable(&template, at - 1)) else {
            text.push(letter);
            continue;
        };
        let mut word = write(&filling.wording, filling.source).text;
        if letter == NUMBER && template.get(at) == Some(&'o') {
            word = numbers::ordinal(&word).to_string();
            at += 1;
        }
        let start = utf16_len(&text);
        text.push_str(&word);
        let place = Range { start, end: start + utf16_len(&word) };
        for (_, first) in fillings.iter_mut().filter(|(filling, _)| filling.letter == letter) {
            first.get_or_insert((place, word.clone()));
        }
    }
    Written { text, fillings }
}

/// A variable as the reading has it, from its place inside the pattern.
fn variable(
    filling: &Filling,
    written: Option<(Range, String)>,
    source_at: usize,
    output_at: usize,
) -> Variable {
    let start = source_at + utf16_len(filling.before);
    // A number's translation is what was written: #o has its own word for some.
    let as_written = match (&filling.wording, &written) {
        (Wording::Number(_), Some((_, word))) => word,
        (wording, _) => wording.translation().unwrap_or(filling.source),
    };
    Variable {
        letter: filling.letter,
        source: Range { start, end: start + utf16_len(filling.source) },
        translation: as_written.to_string(),
        origin: origin(&filling.wording),
        output: written.map(|(place, _)| Range {
            start: output_at + place.start,
            end: output_at + place.end,
        }),
    }
}

fn origin(wording: &Wording) -> Option<Origin> {
    wording.entry().map(|entry| Origin {
        dictionary: entry.dictionary.clone(),
        key: entry.key.clone(),
    })
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Whether a space goes between what is written and what comes next: before a word or an opening
/// mark, unless a space, a line break or an opening mark is already there.
fn needs_space(written: &str, next: &str) -> bool {
    let (Some(last), Some(first)) = (written.chars().next_back(), next.chars().next()) else {
        return false;
    };
    let starts = first.is_alphanumeric() || OPENING.contains(first);
    starts && !last.is_whitespace() && !OPENING.contains(last)
}
