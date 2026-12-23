//! The text in NFC, which the engine reads and writes, and the way back to the text as sent.
//!
//! Dictionary keys are expected in NFC, so a text that is not (U+F90A for 金, a decomposed é) would
//! miss its entries. Source ranges still count the text exactly as sent.

use std::borrow::Cow;
use std::ops;

use icu_normalizer::properties::CanonicalCombiningClassMapBorrowed;
use icu_normalizer::{ComposingNormalizerBorrowed, DecomposingNormalizerBorrowed};

use super::finish::utf16_len;
use super::pieces::Piece;
use super::{Range, Span};

pub fn nfc(text: &str) -> Cow<'_, str> {
    ComposingNormalizerBorrowed::new_nfc().normalize(text)
}

pub fn is_nfc(text: &str) -> bool {
    text.chars().all(is_common) || ComposingNormalizerBorrowed::new_nfc().is_normalized(text)
}

/// Characters nearly every line is made of, none of which NFC changes or joins to another. Asking
/// this first is several times faster than the normalizer, over a whole library.
fn is_common(c: char) -> bool {
    matches!(
        c,
        '\0'..='\u{2ff}'
            | '\u{2010}'..='\u{2027}'
            | '\u{3000}'..='\u{3029}'
            | '\u{3400}'..='\u{9fff}'
            | '\u{ff01}'..='\u{ff5e}'
    )
}

/// A text as sent, read in NFC.
pub struct Sent<'a> {
    pub text: Cow<'a, str>,
    /// Where the two differ, in order.
    changed: Vec<Changed>,
}

/// The least that can be normalized by itself: a character and what combines with it.
struct Changed {
    /// Byte offsets into the text in NFC.
    bytes: ops::Range<usize>,
    /// Where it ends in each text, in UTF-16 units.
    end: usize,
    sent_end: usize,
}

impl<'a> Sent<'a> {
    pub fn new(sent: &'a str) -> Self {
        if is_nfc(sent) {
            return Sent { text: Cow::Borrowed(sent), changed: vec![] };
        }
        let mut text = String::with_capacity(sent.len());
        let mut changed = vec![];
        let (mut end, mut sent_end) = (0, 0);
        let mut rest = sent;
        while !rest.is_empty() {
            let (unit, after) = rest.split_at(unit_len(rest));
            let written = nfc(unit);
            end += utf16_len(&written);
            sent_end += utf16_len(unit);
            let start = text.len();
            text.push_str(&written);
            if written != unit {
                changed.push(Changed { bytes: start..text.len(), end, sent_end });
            }
            rest = after;
        }
        Sent { text: Cow::Owned(text), changed }
    }

    /// Joins the pieces that split a changed stretch: no place in the text as sent is between them.
    pub fn join(&self, pieces: &mut Vec<Piece>) {
        pieces.dedup_by(|next, piece| {
            let after = self.changed.partition_point(|changed| changed.bytes.end <= next.start);
            let is_inside = self.changed.get(after).is_some_and(|c| c.bytes.start < next.start);
            if is_inside {
                piece.end = next.end;
            }
            is_inside
        });
    }

    /// Makes the source ranges of a span count the text as sent.
    pub fn restore(&self, span: &mut Span) {
        if self.changed.is_empty() {
            return;
        }
        span.source = self.as_sent(span.source);
        for variable in &mut span.variables {
            variable.source = self.as_sent(variable.source);
        }
    }

    fn as_sent(&self, range: Range) -> Range {
        let place = |at: usize| match self.changed.partition_point(|changed| changed.end <= at) {
            0 => at,
            after => self.changed[after - 1].sent_end + at - self.changed[after - 1].end,
        };
        Range { start: place(range.start), end: place(range.end) }
    }
}

/// How many bytes at the start of a text are normalized together, whatever comes after them.
fn unit_len(text: &str) -> usize {
    let joins = |(at, c): &(usize, char)| {
        let (before, with) = (&text[..*at], &text[..at + c.len_utf8()]);
        let own = &text[*at..at + c.len_utf8()];
        let first = DecomposingNormalizerBorrowed::new_nfd().normalize(own).chars().next();
        let class = CanonicalCombiningClassMapBorrowed::new();
        first.is_some_and(|first| class.get_u8(first) != 0) || nfc(with) != nfc(before) + nfc(own)
    };
    text.char_indices().skip(1).find(|next| !joins(next)).map_or(text.len(), |(at, _)| at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_common_character_is_never_changed_and_never_joins_another() {
        let class = CanonicalCombiningClassMapBorrowed::new();
        let normalizer = ComposingNormalizerBorrowed::new_nfc();
        for c in ('\0'..=char::MAX).filter(|c| is_common(*c)) {
            assert!(normalizer.is_normalized(c.encode_utf8(&mut [0; 4])), "{c:?}");
            assert_eq!(class.get_u8(c), 0, "{c:?}");
        }
        assert!(!is_nfc("e\u{301}") && !is_nfc("\u{f90a}"));
    }
}
