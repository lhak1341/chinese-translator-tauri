//! The dictionaries as the engine looks them up.

use std::collections::HashMap;

use serde_json::{Map, Value};

use super::patterns::{Patterns, PATTERNS};

pub const PHRASES: &str = "phrases";
pub const CHARACTERS: &str = "characters";
pub const PUNCTUATION: &str = "punctuation";
/// The root name dictionary. The others are `properNouns-f_*` (one book's own), `properNouns-_*`
/// (general, a shared theme) and `properNouns-*` (the user's).
const NAMES: &str = "properNouns";

/// A dictionary entry: its id, its key and its translation, all as the file has them.
#[derive(Debug)]
pub struct Entry {
    pub dictionary: String,
    pub key: String,
    pub translation: String,
    /// What the entry stands for (`character`, `location`), when it says. On a pattern, `$X` is the
    /// type of what fills X.
    pub semantic_type: Option<String>,
    /// `allowAsPatternVariable`: whether a phrase or a pattern can fill a pattern's variable. A name
    /// always can.
    pub fills_variables: bool,
}

impl Entry {
    /// A text to look up that is in no dictionary.
    pub fn text(key: String) -> Self {
        Entry {
            dictionary: String::new(),
            key,
            translation: String::new(),
            semantic_type: None,
            fills_variables: false,
        }
    }
}

pub struct Dictionaries {
    /// The active name dictionaries as one: a key that several hold keeps the entry that wins.
    pub names: Trie,
    pub phrases: Trie,
    pub punctuation: Trie,
    pub patterns: Patterns,
    characters: HashMap<char, Entry>,
}

impl Dictionaries {
    pub fn new(dictionaries: &Map<String, Value>, active: &[&str]) -> Self {
        let characters = entries(dictionaries, CHARACTERS)
            .filter_map(|(entry, _)| Some((only_character(&entry.key)?, entry)))
            .collect();
        Dictionaries {
            names: names(dictionaries, active),
            phrases: trie(dictionaries, PHRASES),
            punctuation: trie(dictionaries, PUNCTUATION),
            patterns: Patterns::new(dictionaries, active),
            characters,
        }
    }

    pub fn character(&self, character: char) -> Option<&Entry> {
        self.characters.get(&character)
    }
}

/// The character a key of `characters` is. Every key there is one (ADR-087); a longer one never
/// matches.
pub fn only_character(key: &str) -> Option<char> {
    let mut characters = key.chars();
    characters.next().filter(|_| characters.next().is_none())
}

/// The active name dictionaries as one.
pub fn names(dictionaries: &Map<String, Value>, active: &[&str]) -> Trie {
    let mut names: Vec<(u8, &str)> =
        active.iter().filter_map(|id| Some((name_rank(id)?, *id))).collect();
    // Stable: dictionaries of one rank keep the order of the active list.
    names.sort_by_key(|(rank, _)| *rank);
    Trie::new(names.iter().flat_map(|(_, id)| entries(dictionaries, id)).map(without_value))
}

pub fn trie(dictionaries: &Map<String, Value>, id: &str) -> Trie {
    Trie::new(entries(dictionaries, id).map(without_value))
}

/// Whether a dictionary of this id holds names, phrases or characters: what a word count is of.
pub fn holds_words(id: &str) -> bool {
    id == PHRASES || id == CHARACTERS || name_rank(id).is_some()
}

/// Which name dictionary wins for the same text, lowest first: the book's own, general, the rest.
/// `None` for a dictionary that holds no names. Today's engine has the same order (`priorityOf` in
/// `DictionaryIdClassifier.ts`).
fn name_rank(id: &str) -> Option<u8> {
    let own_name = id.strip_prefix(NAMES)?;
    match own_name.strip_prefix('-') {
        Some(name) if name.starts_with("f_") => Some(1),
        Some(name) if name.starts_with('_') => Some(2),
        Some(_) => Some(3),
        None => own_name.is_empty().then_some(3),
    }
}

/// Every dictionary a text is read with when `active` are the active name dictionaries: what
/// `Engine::new` looks up, whether or not it exists.
pub fn read_with(active: &[&str]) -> Vec<String> {
    let names = active.iter().filter(|id| name_rank(id).is_some()).map(|id| id.to_string());
    let paired = active.iter().filter_map(|id| paired_patterns(id)).map(|(_, id)| id);
    let always = [PATTERNS, PHRASES, CHARACTERS, PUNCTUATION].map(str::to_string);
    always.into_iter().chain(names).chain(paired).collect()
}

/// The pattern dictionary paired with a name dictionary, and its rank. Only a book's own and the
/// general ones have one.
pub fn paired_patterns(id: &str) -> Option<(u8, String)> {
    let rank = name_rank(id).filter(|rank| *rank < 3)?;
    Some((rank, id.replacen(NAMES, PATTERNS, 1)))
}

fn without_value((entry, _): (Entry, &Value)) -> Entry {
    entry
}

/// The entries of one dictionary, each with its value as the file has it. A value is the
/// translation itself or an object holding it; an entry without a translation is skipped, as
/// today's engine skips it.
pub fn entries<'a>(
    dictionaries: &'a Map<String, Value>,
    id: &'a str,
) -> impl Iterator<Item = (Entry, &'a Value)> + 'a {
    let dictionary = dictionaries.get(id).and_then(Value::as_object);
    dictionary.into_iter().flatten().filter_map(move |(key, value)| {
        let translation = value.as_str().or_else(|| value.get("translation")?.as_str())?;
        if key.is_empty() || translation.is_empty() {
            return None;
        }
        let semantic_type = value.get("semanticType").and_then(Value::as_str);
        let fills_variables = value.get("allowAsPatternVariable").and_then(Value::as_bool);
        let entry = Entry {
            dictionary: id.to_string(),
            key: key.clone(),
            translation: translation.to_string(),
            semantic_type: semantic_type.filter(|t| !t.is_empty()).map(str::to_string),
            fills_variables: fills_variables.unwrap_or(false),
        };
        Some((entry, value))
    })
}

/// Keys by their characters, so a scan stops at the first character no key continues with.
pub struct Trie {
    nodes: Vec<Node>,
}

#[derive(Default)]
struct Node {
    next: HashMap<char, usize>,
    entry: Option<Entry>,
}

impl Trie {
    /// The first entry of a key stays.
    pub fn new(entries: impl Iterator<Item = Entry>) -> Self {
        let mut nodes = vec![Node::default()];
        for entry in entries {
            let mut at = 0;
            for character in entry.key.chars() {
                at = match nodes[at].next.get(&character) {
                    Some(&next) => next,
                    None => {
                        nodes.push(Node::default());
                        let next = nodes.len() - 1;
                        nodes[at].next.insert(character, next);
                        next
                    }
                };
            }
            nodes[at].entry.get_or_insert(entry);
        }
        Trie { nodes }
    }

    /// How many places it has: every one is below this.
    pub fn places(&self) -> usize {
        self.nodes.len()
    }

    pub fn entry_at(&self, place: usize) -> Option<&Entry> {
        self.nodes[place].entry.as_ref()
    }

    pub fn walk(&self) -> Walk<'_> {
        Walk { trie: self, at: 0 }
    }
}

/// One lookup in progress.
pub struct Walk<'a> {
    trie: &'a Trie,
    at: usize,
}

impl<'a> Walk<'a> {
    /// Reads `text` on from here; false when no key continues that way.
    pub fn read(&mut self, text: &str) -> bool {
        text.chars().all(|character| match self.trie.nodes[self.at].next.get(&character) {
            Some(&next) => {
                self.at = next;
                true
            }
            None => false,
        })
    }

    /// The entry whose key is exactly what was read so far.
    pub fn entry(&self) -> Option<&'a Entry> {
        self.trie.entry_at(self.at)
    }

    /// Where what was read so far ends, a number of its own for each key.
    pub fn place(&self) -> usize {
        self.at
    }
}
