//! Counts how often each entry appears in a novel.
//!
//! An entry is counted only where every split with the fewest entries has it, so no choice between
//! splits is needed to count. Counting it wherever its characters stand made 出 and 现在 look
//! likelier than 出现 and 在 (#139). Patterns are not counted, and take no part in these splits: a
//! pattern's cost comes from its fixed text and what fills it. Fixed text that is an entry in some
//! dictionary has that entry's count; the rest is counted wherever it stands. Both are as in the
//! prototype the scoring was judged with (#139, #143).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{Map, Value};

use super::counts::Counts;
use super::dictionaries::{self, Entry, Trie, CHARACTERS, PHRASES, PUNCTUATION};
use super::nfc::Sent;
use super::patterns;
use super::pieces::{self, Piece, PieceKind};
use super::split::{each_match, each_number, in_name, in_phrase, is_entry_alone};

/// What every novel is counted with. Only the names differ between novels.
pub struct Counter<'a> {
    dictionaries: &'a Map<String, Value>,
    punctuation: Trie,
    phrases: Trie,
    characters: HashSet<char>,
    /// The fixed text of patterns that is no entry itself.
    pattern_text: Trie,
}

/// A stretch of text from one piece on, and what is there.
struct Stretch {
    start: usize,
    next: usize,
    /// One entry, or none for a mark or a space by itself.
    entries: usize,
    word: Word,
}

#[derive(Clone, Copy)]
enum Word {
    /// By its place in the trie.
    Name(usize),
    Phrase(usize),
    Character(char),
    Number,
    /// Nothing a count is kept for.
    Other,
}

/// The counts of one novel while it is read, by place in each trie.
struct Tally {
    names: Vec<u64>,
    phrases: Vec<u64>,
    pattern_text: Vec<u64>,
    characters: HashMap<char, u64>,
    numbers: u64,
}

impl<'a> Counter<'a> {
    pub fn new(dictionaries: &'a Map<String, Value>) -> Self {
        let words: HashSet<&String> = dictionaries
            .iter()
            .filter(|(id, _)| dictionaries::holds_words(id))
            .filter_map(|(_, dictionary)| dictionary.as_object())
            .flat_map(Map::keys)
            .collect();
        let mut pattern_text = patterns::all_fixed_text(dictionaries);
        pattern_text.retain(|text| !words.contains(text));
        let characters = dictionaries::entries(dictionaries, CHARACTERS);
        Counter {
            dictionaries,
            punctuation: dictionaries::trie(dictionaries, PUNCTUATION),
            phrases: dictionaries::trie(dictionaries, PHRASES),
            characters: characters.filter_map(|(entry, _)| dictionaries::only_character(&entry.key)).collect(),
            pattern_text: Trie::new(pattern_text.into_iter().map(Entry::text)),
        }
    }

    /// Counts one novel, read with its own active name dictionaries.
    pub fn count<'t>(&self, lines: impl IntoIterator<Item = &'t str>, active: &[&str]) -> Counts {
        let names = dictionaries::names(self.dictionaries, active);
        let mut tally = Tally {
            names: vec![0; names.places()],
            phrases: vec![0; self.phrases.places()],
            pattern_text: vec![0; self.pattern_text.places()],
            characters: HashMap::new(),
            numbers: 0,
        };
        for line in lines {
            self.count_line(line, &names, &mut tally);
        }

        let mut entries = BTreeMap::new();
        for (character, count) in tally.characters {
            entries.insert(character.to_string(), count);
        }
        for (trie, counts) in [(&names, &tally.names), (&self.phrases, &tally.phrases)] {
            for (text, count) in by_text(trie, counts) {
                *entries.entry(text).or_default() += count;
            }
        }
        Counts {
            total: entries.values().sum::<u64>() + tally.numbers,
            numbers: tally.numbers,
            entries,
            pattern_text: by_text(&self.pattern_text, &tally.pattern_text).collect(),
        }
    }

    fn count_line(&self, line: &str, names: &Trie, tally: &mut Tally) {
        // As a translation reads it.
        let sent = Sent::new(line);
        let line = &*sent.text;
        let mut pieces = pieces::cut(line, &self.punctuation);
        sent.join(&mut pieces);
        let stretches = self.stretches(line, &pieces, names);

        // The fewest entries before each piece, and from each piece on.
        let mut before = vec![usize::MAX; pieces.len() + 1];
        before[0] = 0;
        for stretch in &stretches {
            let count = before[stretch.start] + stretch.entries;
            before[stretch.next] = before[stretch.next].min(count);
        }
        let mut after = vec![usize::MAX; pieces.len() + 1];
        after[pieces.len()] = 0;
        for stretch in stretches.iter().rev() {
            let count = after[stretch.next] + stretch.entries;
            after[stretch.start] = after[stretch.start].min(count);
        }

        // Which stretches some split with the fewest entries has, and how many of them hold each piece.
        let fewest = after[0];
        let used: Vec<&Stretch> = stretches
            .iter()
            .filter(|s| before[s.start] + s.entries + after[s.next] == fewest)
            .collect();
        let mut holding = vec![0; pieces.len()];
        for stretch in &used {
            holding[stretch.start..stretch.next].iter_mut().for_each(|count| *count += 1);
        }
        for stretch in used {
            // Nothing else holds any part of it, so every such split has it.
            if holding[stretch.start..stretch.next].iter().all(|count| *count == 1) {
                tally.add(stretch.word);
            }
        }

        for at in 0..pieces.len() {
            let is_han = |kind: PieceKind| matches!(kind, PieceKind::Han(_));
            each_match(line, &pieces, at, &self.pattern_text, is_han, |walk, _| {
                tally.pattern_text[walk.place()] += 1;
            });
        }
    }

    /// Everything a split can hold, by where it starts: one for each stretch of text. A number that is
    /// also an entry counts for the entry, not for numbers together: `Counts::cost` reads both.
    fn stretches(&self, line: &str, pieces: &[Piece], names: &Trie) -> Vec<Stretch> {
        let mut stretches: Vec<Stretch> = Vec::with_capacity(pieces.len() * 2);
        for (start, piece) in pieces.iter().enumerate() {
            let first = stretches.len();
            let is_entry = is_entry_alone(piece.kind);
            let mut add = |next, word| {
                // A mark is no entry, so standing alone it takes fewer than a name that is the mark.
                let is_taken = next == start + 1 && !is_entry
                    || stretches[first..].iter().any(|other| other.next == next);
                if !is_taken {
                    stretches.push(Stretch { start, next, entries: 1, word });
                }
            };
            each_match(line, pieces, start, names, in_name, |walk, next| {
                add(next, Word::Name(walk.place()));
            });
            each_match(line, pieces, start, &self.phrases, in_phrase, |walk, next| {
                add(next, Word::Phrase(walk.place()));
            });
            each_number(line, pieces, start, |_, next| add(next, Word::Number));
            match piece.kind {
                PieceKind::Han(c) if self.characters.contains(&c) => add(start + 1, Word::Character(c)),
                _ if is_entry => add(start + 1, Word::Other),
                _ => stretches.push(Stretch { start, next: start + 1, entries: 0, word: Word::Other }),
            }
        }
        stretches
    }
}

impl Tally {
    fn add(&mut self, word: Word) {
        match word {
            Word::Name(place) => self.names[place] += 1,
            Word::Phrase(place) => self.phrases[place] += 1,
            Word::Character(character) => *self.characters.entry(character).or_default() += 1,
            Word::Number => self.numbers += 1,
            Word::Other => {}
        }
    }
}

/// The counts above zero, each with the text it is of.
fn by_text<'t>(trie: &'t Trie, counts: &'t [u64]) -> impl Iterator<Item = (String, u64)> + 't {
    let counted = counts.iter().enumerate().filter(|(_, count)| **count > 0);
    counted.filter_map(|(place, count)| Some((trie.entry_at(place)?.key.clone(), *count)))
}