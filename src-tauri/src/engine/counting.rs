//! Counts how often each entry appears in a novel.
//!
//! An entry is counted only where every split with the fewest entries has it, so no choice between
//! splits is needed to count. Counting it wherever its characters stand made 出 and 现在 look
//! likelier than 出现 and 在 (#139). Patterns are not counted, and take no part in these splits: a
//! pattern's cost comes from its fixed text and what fills it. Fixed text that is an entry in some
//! dictionary has that entry's count; the rest is counted wherever it stands. Both are as in the
//! prototype the scoring was judged with (#139, #143).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value};

use super::counts::Counts;
use super::dictionaries::{self, Entry, Trie, CHARACTERS, PHRASES, PUNCTUATION};
use super::nfc::{is_nfc, Sent};
use super::patterns;
use super::pieces::{self, Piece, PieceKind};
use super::split::{each_match, each_standing, is_entry_alone, Standing};

/// What every novel is counted with. Only the names differ between novels.
pub struct Counter<'a> {
    dictionaries: &'a Map<String, Value>,
    /// Every entry a count is kept for, whichever dictionary holds it.
    words: HashSet<&'a String>,
    punctuation: Trie,
    phrases: Trie,
    characters: HashSet<char>,
    /// The fixed text of patterns that is no entry itself.
    pattern_text: Trie,
}

/// The texts whose counts new entries change, and a way to pass over the lines that hold none.
pub struct Sought {
    pub texts: BTreeSet<String>,
    found: Trie,
    /// Whether a text can start with a character, by its last 16 bits: nearly every one stops here.
    starts: Vec<bool>,
}

impl Sought {
    /// Whether the line can hold one of the texts. A word reads through the spaces in it, and a line
    /// that is not in NFC may hold one only once it is.
    fn may_be_in(&self, line: &str) -> bool {
        let starts = |(at, c): (usize, char)| {
            self.starts[c as usize & 0xffff] && self.starts_with_one(&line[at..])
        };
        line.char_indices().any(starts) || !is_nfc(line)
    }

    fn starts_with_one(&self, line: &str) -> bool {
        let mut walk = self.found.walk();
        for (at, c) in line.char_indices() {
            if at > 0 && c.is_whitespace() {
                continue;
            }
            if !walk.read(&line[at..at + c.len_utf8()]) {
                return false;
            }
            if walk.entry().is_some() {
                return true;
            }
        }
        false
    }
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
        let mut pattern_text = patterns::fixed_text_of(dictionaries, |_| true);
        pattern_text.retain(|text| !words.contains(text));
        let characters = dictionaries::entries(dictionaries, CHARACTERS);
        Counter {
            dictionaries,
            words,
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

    /// The texts whose counts change when entries with these keys are added: the keys themselves,
    /// and the fixed text of those that are patterns.
    pub fn sought(&self, added: &[String]) -> Sought {
        let added: HashSet<&str> = added.iter().map(String::as_str).collect();
        let mut texts = patterns::fixed_text_of(self.dictionaries, |key| added.contains(key));
        texts.retain(|text| !self.words.contains(text));
        texts.extend(added.into_iter().map(str::to_string).filter(|key| self.words.contains(key)));
        let mut starts = vec![false; 0x10000];
        for first in texts.iter().filter_map(|text| text.chars().next()) {
            starts[first as usize & 0xffff] = true;
        }
        Sought { found: Trie::new(texts.iter().cloned().map(Entry::text)), starts, texts }
    }

    /// Whether a novel read with these names can add to the count of any text sought.
    pub fn may_count(&self, sought: &Sought, active: &[&str]) -> bool {
        let holds = |id: &str, text: &String| {
            self.dictionaries.get(id).and_then(Value::as_object).is_some_and(|d| d.contains_key(text))
        };
        sought.texts.iter().any(|text| {
            !self.words.contains(text)
                || [PHRASES, CHARACTERS].iter().chain(active).any(|id| holds(id, text))
        })
    }

    /// Counts the texts sought in one novel, each as `count` would: a line's splits depend on
    /// nothing outside it, so only the lines that can hold one are read.
    pub fn count_only<'t>(
        &self,
        sought: &Sought,
        lines: impl IntoIterator<Item = &'t str>,
        active: &[&str],
    ) -> Counts {
        let lines: Vec<&str> = lines.into_iter().filter(|line| sought.may_be_in(line)).collect();
        if lines.is_empty() {
            return Counts::default();
        }
        let mut counts = self.count(lines, active);
        counts.entries.retain(|text, _| sought.texts.contains(text));
        counts.pattern_text.retain(|text, _| sought.texts.contains(text));
        Counts { total: counts.entries.values().sum(), numbers: 0, ..counts }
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
            each_match(line, &pieces, at, &self.pattern_text, is_han, |_, place, _| {
                tally.pattern_text[place] += 1;
            });
        }
    }

    /// Everything a split can hold but patterns, by where it starts: one for each stretch of text, the
    /// first `each_standing` hands over. So a number that is also an entry counts for the entry, not for
    /// numbers together: `Counts::cost` reads both.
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
            each_standing(line, pieces, start, names, &self.phrases, |standing, next| {
                let word = match standing {
                    Standing::Name(_, place) => Word::Name(place),
                    Standing::Phrase(_, place) => Word::Phrase(place),
                    Standing::Number(_) => Word::Number,
                };
                add(next, word);
            });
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