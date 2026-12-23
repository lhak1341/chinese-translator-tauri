//! The word counts the native engine settles ties with (spec #153, ADR-121): counted over the user's
//! novels, and kept in one derived file in the app's data folder.
//!
//! The file is a cache, never data: deleting it only means the next run counts again. It holds
//! numbers and text from the dictionaries, never a novel's own text; nothing here logs either.
//! `engine::Counter` says what is counted. Everything takes folders, so tests run without Tauri.

use std::fs;
use std::path::Path;

use rayon::prelude::*;
use serde_json::{Map, Value};

use crate::book_commands::{read_book_bytes, resolve_book_path};
use crate::book_loader::{load_book, LoadOutcome};
use crate::dictionary_commands::{read_dictionary_uncached, sanitize_io_error, write_atomic};
use crate::engine::{Counter, Counts};

pub const FILE_NAME: &str = "word-counts.json";

/// A novel to count, as its book record knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Novel {
    pub file_name: String,
    /// The encoding it was opened with; `None` when it never was, so it is detected.
    pub encoding_label: Option<String>,
    /// The name dictionaries it is read with.
    pub active: Vec<String>,
}

/// The novels of `books.json`, each with the dictionaries it is read with: the ones of its set that
/// are no book's own, then its bound one (`activeProperNounsForBinding` in `BindingActivation.ts`).
pub fn novels(records: &Map<String, Value>) -> Vec<Novel> {
    let text = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_string);
    let novel = |record: &Value| {
        let set = record["dictionarySet"]["activeProperNouns"].as_array();
        let mut active: Vec<String> = match set {
            Some(ids) => ids.iter().filter_map(text).collect(),
            None => vec!["properNouns".to_string()],
        };
        active.retain(|id| !id.starts_with("properNouns-f_"));
        active.extend(text(&record["binding"]["fictionDictionary"]));
        Some(Novel {
            file_name: text(&record["lastKnownPath"])?,
            encoding_label: text(&record["encodingLabel"]),
            active,
        })
    };
    records.values().filter_map(novel).collect()
}

/// The counts to translate with: the stored ones, or new ones when the file is missing or damaged.
/// Without a novel to count there are none.
pub fn load_or_count(app_dir: &Path, library: &Path, novels: &[Novel]) -> Result<Counts, String> {
    if let Some(stored) = load(app_dir) {
        return Ok(stored);
    }
    Ok(recount(app_dir, library, novels)?.unwrap_or_default())
}

/// The stored counts; `None` when the file is missing, damaged or empty.
pub fn load(app_dir: &Path) -> Option<Counts> {
    let counts: Counts = serde_json::from_slice(&fs::read(app_dir.join(FILE_NAME)).ok()?).ok()?;
    (counts.total > 0).then_some(counts)
}

/// Counts every novel and stores the result. A novel that cannot be read is left out. `None` when
/// none can be, or none holds an entry: the stored counts stay as they are.
pub fn recount(
    app_dir: &Path,
    library: &Path,
    novels: &[Novel],
) -> Result<Option<Counts>, String> {
    let dictionaries = read_dictionaries(&app_dir.join("dictionaries"))?;
    let counter = Counter::new(&dictionaries);
    let counted = novels
        .par_iter()
        .with_max_len(1) // Novels differ in size by a hundred times.
        .filter_map(|novel| count_novel(&counter, library, novel))
        .reduce_with(|mut all, one| {
            all.add(one);
            all
        })
        .filter(|counts| counts.total > 0);
    if let Some(counts) = &counted {
        let bytes = serde_json::to_vec(counts)
            .map_err(|_| "Failed to serialize the word counts".to_string())?;
        write_atomic(&app_dir.join(FILE_NAME), &bytes, "word counts file")?;
    }
    Ok(counted)
}

fn count_novel(counter: &Counter, library: &Path, novel: &Novel) -> Option<Counts> {
    let bytes = read_book_bytes(&resolve_book_path(library, &novel.file_name).ok()?).ok()?;
    let LoadOutcome::Loaded(content) = load_book(&bytes, novel.encoding_label.as_deref()).ok()?
    else {
        return None;
    };
    let active: Vec<&str> = novel.active.iter().map(String::as_str).collect();
    Some(counter.count(content.line_slices(), &active))
}

/// Every dictionary in the folder, by id. One that cannot be read stops the count: without its
/// entries every split would be counted wrong, and the stored counts are better than that.
fn read_dictionaries(folder: &Path) -> Result<Map<String, Value>, String> {
    let failed = |e| sanitize_io_error(e, "the dictionaries folder");
    let mut dictionaries = Map::new();
    for file in fs::read_dir(folder).map_err(failed)? {
        let path = file.map_err(failed)?.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        // *.trie.json is a cache an older version left behind.
        let Some(id) = name.strip_suffix(".json").filter(|id| !id.ends_with(".trie")) else {
            continue;
        };
        dictionaries.insert(id.to_string(), read_dictionary_uncached(&path, id)?);
    }
    Ok(dictionaries)
}
