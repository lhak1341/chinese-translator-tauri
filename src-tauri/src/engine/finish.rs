//! Writes the finished text in one walk over the chosen entries, and records where each one landed.
//! Nothing edits or searches the text afterwards, so the ranges cannot drift.
//!
//! This only joins the words. Capitals, indents and the other rules of spec #153's section 4 are
//! ticket #159.

use super::split::Chosen;
use super::{Kind, Origin, Range, Reading, Span};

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
        let written = translation.unwrap_or(chosen.source);
        let verbatim = translation.is_none() && chosen.kind != Kind::Untranslated;
        if !(was_verbatim && verbatim) && needs_space(&text, written) {
            text.push(' ');
            output_at += 1;
        }
        was_verbatim = verbatim;
        text.push_str(written);
        let output = Range { start: output_at, end: output_at + utf16_len(written) };
        output_at = output.end;

        spans.push(Span {
            source,
            output: Some(output),
            kind: chosen.kind,
            translation: translation.map(str::to_string),
            origin: chosen.wording.entry().map(|entry| Origin {
                dictionary: entry.dictionary.clone(),
                key: entry.key.clone(),
            }),
            variables: vec![],
        });
    }
    Reading { text, spans }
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
