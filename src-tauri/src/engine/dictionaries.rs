//! The dictionaries as the engine looks them up.

use std::collections::HashMap;

use serde_json::{Map, Value};

pub const PHRASES: &str = "phrases";
pub const CHARACTERS: &str = "characters";
pub const PUNCTUATION: &str = "punctuation";

/// A dictionary entry: its id, its key and its translation, all as the file has them.
#[derive(Debug)]
pub struct Entry {
    pub dictionary: &'static str,
    pub key: String,
    pub translation: String,
}

pub struct Dictionaries {
    pub phrases: Trie,
    pub punctuation: Trie,
    characters: HashMap<char, Entry>,
}

impl Dictionaries {
    pub fn new(dictionaries: &Map<String, Value>) -> Self {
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
            phrases: Trie::new(entries(dictionaries, PHRASES)),
            punctuation: Trie::new(entries(dictionaries, PUNCTUATION)),
            characters,
        }
    }

    pub fn character(&self, character: char) -> Option<&Entry> {
        self.characters.get(&character)
    }
}

/// The entries of one dictionary. A value is the translation itself or an object holding it; an
/// entry without a translation is skipped, as today's engine skips it.
fn entries<'a>(
    dictionaries: &'a Map<String, Value>,
    id: &'static str,
) -> impl Iterator<Item = Entry> + 'a {
    let dictionary = dictionaries.get(id).and_then(Value::as_object);
    dictionary.into_iter().flatten().filter_map(move |(key, value)| {
        let translation = value.as_str().or_else(|| value.get("translation")?.as_str())?;
        (!key.is_empty() && !translation.is_empty()).then(|| Entry {
            dictionary: id,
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
            nodes[at].entry = Some(entry);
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
