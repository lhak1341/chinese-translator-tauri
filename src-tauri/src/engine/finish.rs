//! Writes the finished text in one walk over the chosen entries, and records where each one landed:
//! spacing, capitals and marks, by one set of rules for both readings (spec #153, section 4).
//! Nothing edits or searches the text afterwards, so the ranges cannot drift.

use std::sync::LazyLock;

use regex::Regex;

use super::nfc::nfc;
use super::patterns::{is_variable, Filling, Match, NUMBER};
use super::split::{Chosen, Wording};
use super::{numbers, Kind, Origin, Range, Reading, Span, Variable};

/// Marks the text after which stays attached to: brackets and quotes, as the punctuation
/// dictionary writes them and as the book does. A straight quote is here too, but one that closes
/// (`closing_quotes`) is not opening.
const OPENING: &str = "([{<«“‘\"（［｛【〔〖《〈「『﹁";
/// Marks that join what is on both sides: a range or a division.
const JOINING: &str = "~～/";
/// ASCII punctuation that Latin text after it is spaced from. Any other stays on it (#1, @a). A
/// straight quote is here for the one that closes; an opening one is asked for first.
const SPACED_AFTER: &str = ",.!?:;)]}\"";
/// The word after one of these starts with a capital.
const SENTENCE_STARTERS: &str = "。．！？：.!?:";
/// After an ellipsis, one of these says that its sentence goes on.
const PAUSES: &str = "，、；,;";
/// What ends speech, for the capital of a quote after a comma.
const SPEECH_ENDS: &str = "。．！？….!?";
/// The quotes that hold speech, each with the mark that closes it.
const SPEECH_QUOTES: [(&str, &str); 6] =
    [("“", "”"), ("‘", "’"), ("「", "」"), ("『", "』"), ("﹁", "﹂"), ("\"", "\"")];

pub fn finish(split: &[Chosen]) -> Reading {
    let book_text = book_text(split);
    let closes = closing_quotes(split);
    let mut text = String::new();
    let mut spans: Vec<Span> = Vec::with_capacity(split.len());
    let (mut source_at, mut output_at) = (0, 0);
    // The last entry written, a dropped space left out.
    let mut before: Option<usize> = None;
    // Whether the next word starts a sentence.
    let mut starts_sentence = true;
    // Whether an ellipsis is what comes before it: a weaker reason, which a pause takes away.
    let mut follows_ellipsis = false;

    for (at, chosen) in split.iter().enumerate() {
        let source = Range { start: source_at, end: source_at + utf16_len(chosen.source) };
        source_at = source.end;
        // Within the book's own text a mark stands as it is, whatever the punctuation dictionary has.
        let wording = if book_text[at] { &Wording::Unchanged } else { &chosen.wording };
        let mut span = span(source, chosen.kind, wording);
        if is_space(chosen) {
            // Written when what comes next needs a space; at either end of a line nothing does.
            spans.push(span);
            continue;
        }

        let Written { text: mut written, fillings } = write(wording, chosen.source);
        // Only a space of the book can be between the two.
        let has_space = before.is_some_and(|before| before + 1 < at);
        let is_spaced = before.is_some_and(|before| {
            if book_text[before] && book_text[at] {
                has_space
            } else {
                needs_space(split, &closes, before, at, &text, &written)
            }
        });
        if is_spaced {
            text.push(' ');
            if has_space {
                // The book's own space: it belongs to its span.
                spans[at - 1].output = Some(Range { start: output_at, end: output_at + 1 });
            }
            output_at += 1;
        }

        if let Some((place, first)) = written.char_indices().find(|(_, c)| c.is_alphanumeric()) {
            let has_capital = starts_sentence || follows_ellipsis && !is_said_again(split, at);
            if has_capital && wording.translation().is_some() {
                capitalize(&mut written, place, first);
            }
            starts_sentence = false;
            follows_ellipsis = false;
        }
        if is_break(chosen) {
            starts_sentence = true;
        } else if chosen.kind == Kind::Punctuation && !book_text[at] {
            starts_sentence |= starts_a_sentence(split, at)
                || !closes[at] && is_speech_after_comma(split, at);
            follows_ellipsis = is_ellipsis(split, at)
                || follows_ellipsis && !chosen.source.contains(|c| PAUSES.contains(c));
        }

        text.push_str(&written);
        let output = Range { start: output_at, end: output_at + utf16_len(&written) };
        output_at = output.end;
        span.output = Some(output);
        span.variables = fillings
            .into_iter()
            .map(|(filling, place)| variable(filling, place, source.start, output.start))
            .collect();
        spans.push(span);
        before = Some(at);
    }
    Reading { text, spans }
}

/// The span of an entry, before it is written and without its variables.
fn span(source: Range, kind: Kind, wording: &Wording) -> Span {
    Span {
        source,
        output: None,
        kind,
        translation: wording.translation().map(str::to_string),
        origin: origin(wording),
        variables: vec![],
    }
}

/// The span of an entry that is not in the finished text: one that lost (`explain`).
pub fn unwritten(source: Range, kind: Kind, wording: &Wording) -> Span {
    let mut span = span(source, kind, wording);
    if let Wording::Pattern(found) = wording {
        let unwritten = |filling| variable(filling, None, source.start, 0);
        span.variables = found.fillings.iter().map(unwritten).collect();
    }
    span
}

/// Which entries are the book's own text, to stand as it has them: letters and digits no entry
/// claims (Latin, mostly), and the ASCII marks and spaces between two of them (3.1cm). A curly
/// apostrophe inside a word is one of those marks (don’t).
fn book_text(split: &[Chosen]) -> Vec<bool> {
    let mut is_book_text = vec![false; split.len()];
    let mut last_word = None;
    for (at, chosen) in split.iter().enumerate() {
        if is_word(chosen) {
            is_book_text[last_word.unwrap_or(at)..=at].fill(true);
            last_word = Some(at);
        } else if !(is_space(chosen) || is_ascii_mark(chosen) || is_apostrophe(split, at)) {
            last_word = None;
        }
    }
    is_book_text
}

/// Which entries are straight quotes that close: every second one on a line. A line that leaves one
/// open has no effect on the next.
fn closing_quotes(split: &[Chosen]) -> Vec<bool> {
    let mut is_open = false;
    let mut closes = vec![false; split.len()];
    for (at, chosen) in split.iter().enumerate() {
        if is_break(chosen) {
            is_open = false;
        } else if chosen.source == "\"" {
            closes[at] = is_open;
            is_open = !is_open;
        }
    }
    closes
}

/// Latin text or digits that no entry claims.
fn is_word(chosen: &Chosen) -> bool {
    chosen.kind == Kind::Plain && chosen.source.starts_with(char::is_alphanumeric)
}

fn is_ascii_mark(chosen: &Chosen) -> bool {
    chosen.kind == Kind::Punctuation && chosen.source.is_ascii()
}

fn is_apostrophe(split: &[Chosen], at: usize) -> bool {
    let is_word_at = |at: usize| split.get(at).is_some_and(is_word);
    split[at].source == "’" && at > 0 && is_word_at(at - 1) && is_word_at(at + 1)
}

fn is_break(chosen: &Chosen) -> bool {
    chosen.kind == Kind::Plain && chosen.source.starts_with(['\n', '\r'])
}

fn is_space(chosen: &Chosen) -> bool {
    chosen.kind == Kind::Plain && !is_break(chosen) && chosen.source.starts_with(char::is_whitespace)
}

/// Whether this is a mark that is no punctuation (★, 😀, $): it stands in a sentence as a word does.
/// A percent sign is part of its number, so it is one too.
fn is_symbol(chosen: &Chosen) -> bool {
    if is_percent(chosen) {
        return true;
    }
    static PUNCTUATION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\p{P}").expect("a class is a valid pattern"));
    chosen.kind == Kind::Punctuation && !PUNCTUATION.is_match(chosen.source)
}

fn is_percent(chosen: &Chosen) -> bool {
    matches!(chosen.source, "%" | "％")
}

/// Whether this mark belongs to the Latin text or number right after it (#1, $5), by itself or with
/// other such marks between them (&#8226).
fn is_sign(split: &[Chosen], at: usize) -> bool {
    let is_attaching = |chosen: &&Chosen| {
        is_symbol(chosen)
            || is_ascii_mark(chosen) && !chosen.source.contains(|c| SPACED_AFTER.contains(c))
    };
    let marks = split[at..].iter().take_while(is_attaching).count();
    marks > 0 && split.get(at + marks).is_some_and(is_word)
}

/// Whether a space goes between what is written, up to the entry `before`, and the entry at `at`:
/// before a word or an opening mark, and before a symbol or a sign where punctuation or a space of
/// the book precedes it.
fn needs_space(
    split: &[Chosen],
    closes: &[bool],
    before: usize,
    at: usize,
    text: &str,
    next: &str,
) -> bool {
    let (Some(last), Some(first)) = (text.chars().next_back(), next.chars().next()) else {
        return false;
    };
    let joins = |c: char| JOINING.contains(c);
    let follows_opening = OPENING.contains(last) && !closes[before];
    if closes[at] || last.is_whitespace() || follows_opening || joins(last) {
        return false;
    }
    let is_mark = |at: usize| split[at].kind == Kind::Punctuation;
    let has_space = before + 1 < at;
    // What an entry writes for Chinese text is a word, whatever it starts with.
    let is_entry = !is_mark(at) && split[at].wording.translation().is_some();
    if !first.is_alphanumeric() && !is_entry {
        // Between two marks of one sign there is no space, nor before a percent sign.
        let follows_punctuation = is_mark(before)
            && !is_symbol(&split[before])
            && !is_sign(split, before)
            && !is_percent(&split[at]);
        return OPENING.contains(first)
            || (follows_punctuation || has_space && !joins(first))
                && (is_symbol(&split[at]) || is_sign(split, at));
    }
    // 〇〇 is 00.
    let is_one_number = last.is_ascii_digit()
        && first.is_ascii_digit()
        && (is_mark(before) || is_mark(at));
    has_space || closes[before] || !(is_one_number || is_sign(split, before))
}

/// Writes the first letter or digit, at `place`, as a capital. A letter whose capital is two (ß)
/// stays, so that no place inside the word moves.
fn capitalize(word: &mut String, place: usize, first: char) {
    let mut upper = first.to_uppercase();
    if let (Some(upper), None) = (upper.next(), upper.next()) {
        word.replace_range(place..place + first.len_utf8(), upper.encode_utf8(&mut [0; 4]));
    }
}

/// Whether the word after this mark starts a sentence, whatever comes between them. An ellipsis is
/// not such a mark (`finish`), and takes nothing away from one before it (。……).
fn starts_a_sentence(split: &[Chosen], at: usize) -> bool {
    !is_ellipsis(split, at) && split[at].source.contains(|c| SENTENCE_STARTERS.contains(c))
}

/// Whether this mark is an ellipsis, or part of one: dots side by side are.
fn is_ellipsis(split: &[Chosen], at: usize) -> bool {
    let is_dot = |at: usize| split.get(at).is_some_and(|other| other.source == ".");
    split[at].source.contains('…')
        || split[at].source == "..."
        || is_dot(at) && (at > 0 && is_dot(at - 1) || is_dot(at + 1))
}

/// Whether the entries right before an ellipsis are said again from the word at `at` on, in it or in
/// more than one (我……我们, 他说……他说): a stammer. Only the ellipsis may be between them. Spaces do
/// not count, as when an entry is matched.
fn is_said_again(split: &[Chosen], at: usize) -> bool {
    let is_text = |chosen: &&Chosen| chosen.kind != Kind::Punctuation && !is_break(chosen);
    let bare = |chosen: &Chosen| chosen.source.replace(char::is_whitespace, "");
    let is_between = |at: &usize| {
        is_space(&split[*at]) || split[*at].kind == Kind::Punctuation && is_ellipsis(split, *at)
    };
    let end = (0..at).rev().find(|at| !is_between(at)).map_or(0, |last| last + 1);
    let next: String = split[at..].iter().take_while(is_text).map(bare).collect();
    let mut said = String::new();
    split[..end].iter().rev().take_while(is_text).any(|chosen| {
        said.insert_str(0, &bare(chosen));
        next.starts_with(&said)
    })
}

/// Whether this mark opens speech after a comma: a quote that ends as a sentence does. A quoted term
/// does not, and a quote the line leaves open is not known to.
fn is_speech_after_comma(split: &[Chosen], at: usize) -> bool {
    let is_quote = |(open, _): &&(&str, &str)| *open == split[at].source;
    let Some((open, close)) = SPEECH_QUOTES.iter().find(is_quote) else {
        return false;
    };
    let previous = split[..at].iter().rev().find(|chosen| !is_space(chosen));
    if !previous.is_some_and(|chosen| matches!(chosen.source, "，" | ",")) {
        return false;
    }
    let mut inside = 0;
    for (end, chosen) in split.iter().enumerate().skip(at + 1) {
        if is_break(chosen) {
            return false;
        }
        if chosen.source == *close {
            if inside == 0 {
                return ends_as_speech(&split[at + 1..end]);
            }
            inside -= 1;
        } else if chosen.source == *open {
            inside += 1;
        }
    }
    false
}

/// Whether a quote's text ends with `。！？…`, a quote inside it that closes there left out.
fn ends_as_speech(quote: &[Chosen]) -> bool {
    let is_closing = |chosen: &Chosen| SPEECH_QUOTES.iter().any(|(_, close)| chosen.source == *close);
    let last = quote.iter().rev().find(|chosen| !is_space(chosen) && !is_closing(chosen));
    last.is_some_and(|last| {
        last.kind == Kind::Punctuation && last.source.ends_with(|c| SPEECH_ENDS.contains(c))
    })
}

/// What one entry writes: its translation exactly as written, in NFC.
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
    let text = nfc(wording.translation().unwrap_or(source)).into_owned();
    Written { text, fillings: vec![] }
}

/// Writes a pattern's translation with its variables filled in. A letter the pattern does not have
/// stands as it is. A letter the translation holds twice has the place where it comes first.
fn fill<'a>(found: &'a Match) -> Written<'a> {
    let template: Vec<char> = nfc(&found.pattern.entry.translation).chars().collect();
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
        within: match &filling.wording {
            Wording::Pattern(found) => {
                found.fillings.iter().filter_map(|inner| origin(&inner.wording)).collect()
            }
            _ => vec![],
        },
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

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}
