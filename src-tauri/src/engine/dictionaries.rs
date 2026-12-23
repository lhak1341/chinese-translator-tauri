//! The dictionaries as the engine looks them up.

use std::collections::HashMap;

use serde_json::{Map, Value};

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
}

pub struct Dictionaries {
    /// The active name dictionaries as one: a key that several hold keeps the entry that wins.
    pub names: Trie,
    pub phrases: Trie,
    pub punctuation: Trie,
    characters: HashMap<char, Entry>,
}

impl Dictionaries {
    pub fn new(dictionaries: &Map<String, Value>, active: &[&str]) -> Self {
        let mut names: Vec<(u8, &str)> =
            active.iter().filter_map(|id| Some((name_rank(id)?, *id))).collect();
        // Stable: dictionaries of one rank keep the order of the active list.
        names.sort_by_key(|(rank, _)| *rank);
        let characters = entries(dictionaries, CHARACTERS)
            .filter_map(|entry| {
                // Every key of this dictionary is one character (ADR-087); a longer one never matches.
                let mut key = entry.key.chars();
                match (key.next(), key.next()) {
                    (Some(character), None) => Some((character, entry)),
                    _ => None,
                }
            })
            .collect();
        Dictionaries {
            names: Trie::new(names.iter().flat_map(|(_, id)| entries(dictionaries, id))),
            phrases: Trie::new(entries(dictionaries, PHRASES)),
            punctuation: Trie::new(entries(dictionaries, PUNCTUATION)),
            characters,
        }
    }

    pub fn character(&self, character: char) -> Option<&Entry> {
        self.characters.get(&character)
    }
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

/// The entries of one dictionary. A value is the translation itself or an object holding it; an
/// entry without a translation is skipped, as today's engine skips it.
fn entries<'a>(
    dictionaries: &'a Map<String, Value>,
    id: &'a str,
) -> impl Iterator<Item = Entry> + 'a {
    let dictionary = dictionaries.get(id).and_then(Value::as_object);
    dictionary.into_iter().flatten().filter_map(move |(key, value)| {
        let translation = value.as_str().or_else(|| value.get("translation")?.as_str())?;
        (!key.is_empty() && !translation.is_empty()).then(|| Entry {
            dictionary: id.to_string(),
            key: key.clone(),
            translation: translation.to_string(),
        })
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
    fn new(entries: impl Iterator<Item = Entry>) -> Self {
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
        self.trie.nodes[self.at].entry.as_ref()
    }
}
