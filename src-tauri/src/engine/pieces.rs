//! Cuts a text into the pieces an entry is made of.

use super::dictionaries::{Dictionaries, Entry};

/// The smallest stretch of text an entry can start or end at. Together the pieces are the text.
#[derive(Debug, Clone, Copy)]
pub struct Piece<'a> {
    pub kind: PieceKind<'a>,
    /// Byte offsets into the text.
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy)]
pub enum PieceKind<'a> {
    Han(char),
    /// A run of ASCII letters or a run of ASCII digits. Entries may hold one, never part of one.
    Ascii,
    /// A run of spaces. A phrase reads through it.
    Space,
    /// One line break; `\r\n` is one.
    Break,
    /// Punctuation or a symbol, with the entry for it. Only a name reads through one.
    Mark(Option<&'a Entry>),
    /// A slash between two ASCII digits (`24/7`), with the entry for it: a mark that does not cut
    /// the text (ADR-112).
    Slash(Option<&'a Entry>),
    /// A letter or digit that is neither Han nor ASCII (`é`, `α`), one at a time.
    Foreign,
}

/// Han as the engine reads it: the unified and compatibility ideographs, supplementary planes
/// included. Wider than the Candidate finder's `is_han`, which reads three-byte characters only.
fn is_han(c: char) -> bool {
    matches!(
        c,
        '\u{4e00}'..='\u{9fff}'
            | '\u{3400}'..='\u{4dbf}'
            | '\u{f900}'..='\u{faff}'
            | '\u{20000}'..='\u{3ffff}'
    )
}

fn is_break(c: char) -> bool {
    c == '\n' || c == '\r'
}

fn is_space(c: char) -> bool {
    c.is_whitespace() && !is_break(c)
}

pub fn cut<'a>(text: &str, dictionaries: &'a Dictionaries) -> Vec<Piece<'a>> {
    let mut pieces = vec![];
    let mut start = 0;
    while let Some(first) = text[start..].chars().next() {
        let rest = &text[start..];
        let run = |belongs: fn(char) -> bool| {
            rest.find(|c| !belongs(c)).unwrap_or(rest.len())
        };
        let one = first.len_utf8();
        let (kind, length) = if is_han(first) {
            (PieceKind::Han(first), one)
        } else if first.is_ascii_alphabetic() {
            (PieceKind::Ascii, run(|c| c.is_ascii_alphabetic()))
        } else if first.is_ascii_digit() {
            (PieceKind::Ascii, run(|c| c.is_ascii_digit()))
        } else if is_break(first) {
            (PieceKind::Break, if rest.starts_with("\r\n") { 2 } else { 1 })
        } else if is_space(first) {
            (PieceKind::Space, run(is_space))
        } else if is_digit_slash(text, start) {
            (PieceKind::Slash(longest_mark("/", dictionaries)), one)
        } else if let Some(entry) = longest_mark(rest, dictionaries) {
            (PieceKind::Mark(Some(entry)), entry.key.len())
        } else if first.is_alphanumeric() {
            (PieceKind::Foreign, one)
        } else {
            (PieceKind::Mark(None), one)
        };
        pieces.push(Piece { kind, start, end: start + length });
        start += length;
    }
    pieces
}

fn is_digit_slash(text: &str, at: usize) -> bool {
    let digit = |byte: Option<&u8>| byte.is_some_and(u8::is_ascii_digit);
    let bytes = text.as_bytes();
    bytes[at] == b'/' && at > 0 && digit(bytes.get(at - 1)) && digit(bytes.get(at + 1))
}

/// The longest punctuation key the text starts with.
fn longest_mark<'a>(text: &str, dictionaries: &'a Dictionaries) -> Option<&'a Entry> {
    let mut walk = dictionaries.punctuation.walk();
    let mut longest = None;
    for (at, c) in text.char_indices() {
        if !walk.read(&text[at..at + c.len_utf8()]) {
            break;
        }
        longest = walk.entry().or(longest);
    }
    longest
}
