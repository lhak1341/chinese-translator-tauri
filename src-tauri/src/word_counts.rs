//! The word counts the native engine settles ties with (spec #153, ADR-121): counted over the user's
//! novels, and kept in one derived file in the app's data folder.
//!
//! The file is a cache, never data: deleting it only means the next run counts again. It holds
//! numbers and text from the dictionaries, never a novel's own text; nothing here logs either.
//! `engine::Counter` says what is counted. Everything takes folders, so tests run without Tauri.

use std::collections::BTreeSet;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::book_commands::{modified_ms, read_book_bytes, resolve_book_path};
use crate::book_loader::{fnv1a64, index_lines, load_text};
use crate::dictionary_commands::{read_dictionary_file, sanitize_io_error, write_atomic, AppFile};
use crate::engine::{Counter, Counts};

pub const FILE_NAME: &str = "word-counts.json";

/// More new entries than this are counted by counting everything again.
pub const LARGE: usize = 1000;

/// Few enough to leave the launch its processors.
const LAUNCH_THREADS: usize = 3;

/// Bump when the same dictionaries and novels are to give other counts, so the next launch recounts.
const COUNTING_VERSION: u32 = 2;

/// A novel to count, as its book record knows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Novel {
    pub file_name: String,
    /// The encoding it was opened with; `None` when it never was, so it is detected.
    pub encoding_label: Option<String>,
    /// The name dictionaries it is read with.
    pub active: Vec<String>,
}

impl Novel {
    fn names(&self) -> Vec<&str> {
        self.active.iter().map(String::as_str).collect()
    }
}

/// The name dictionaries a book is read with: the ones of its set that are no book's own, then its
/// bound one. The record comes straight from the file, so what the app repairs on loading is left
/// out here too. `src/test/fixtures/book-active-names.json` holds this to the app's own rule
/// (`validateBookRecord`, then `activeProperNounsOfBook`).
fn active_names(record: &Value) -> Vec<String> {
    let is_name = |id: &str| id == "properNouns" || id.starts_with("properNouns-");
    let is_own = |id: &str| id.starts_with("properNouns-f_");
    let mut active: Vec<String> = Vec::new();
    match record["dictionarySet"]["activeProperNouns"].as_array() {
        Some(ids) => {
            for id in ids.iter().filter_map(Value::as_str) {
                if is_name(id) && !is_own(id) && !active.iter().any(|known| known == id) {
                    active.push(id.to_string());
                }
            }
        }
        None => active.push("properNouns".to_string()),
    }
    let bound = record["binding"]["fictionDictionary"].as_str().filter(|id| is_own(id));
    active.extend(bound.map(str::to_string));
    active
}

/// The novels of `books.json`, each with the dictionaries it is read with.
pub fn novels(records: &Map<String, Value>) -> Vec<Novel> {
    let text = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_string);
    let novel = |record: &Value| {
        Some(Novel {
            file_name: text(&record["lastKnownPath"])?,
            encoding_label: text(&record["encodingLabel"]),
            active: active_names(record),
        })
    };
    records.values().filter_map(novel).collect()
}

/// The novels to count, and the folder they are in.
#[derive(Debug, Clone)]
pub struct Library {
    pub folder: PathBuf,
    pub novels: Vec<Novel>,
}

impl Library {
    /// As the app's own files have it: the folder of `config.json`, else `default_folder`, and the
    /// books of `books.json`.
    pub fn read(app_dir: &Path, default_folder: &Path) -> Result<Self, String> {
        let config = read_json(app_dir, AppFile::Config)?;
        let chosen = config.get("libraryPath").and_then(Value::as_str);
        let chosen = chosen.filter(|path| !path.trim().is_empty());
        Ok(Library {
            folder: chosen.map_or_else(|| default_folder.to_path_buf(), PathBuf::from),
            novels: novels(&read_json(app_dir, AppFile::Books)?),
        })
    }
}

/// One of the app's own files; empty when there is none.
pub(crate) fn read_json(app_dir: &Path, file: AppFile) -> Result<Map<String, Value>, String> {
    let name = file.filename();
    match fs::read(app_dir.join(name)) {
        Ok(json) => serde_json::from_slice(&json).map_err(|_| format!("Invalid JSON in {name}")),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(sanitize_io_error(e, name)),
    }
}

/// The file.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    /// `fingerprint` of what the last full count read; `None` in a file from before it was kept.
    counted_from: Option<u64>,
    #[serde(flatten)]
    counts: Counts,
}

impl Stored {
    fn load(app_dir: &Path) -> Option<Self> {
        let stored: Stored =
            serde_json::from_slice(&fs::read(app_dir.join(FILE_NAME)).ok()?).ok()?;
        (stored.counts.total > 0).then_some(stored)
    }

    fn save(&self, app_dir: &Path) -> Result<(), String> {
        let bytes = serde_json::to_vec(self)
            .map_err(|_| "Failed to serialize the word counts".to_string())?;
        write_atomic(&app_dir.join(FILE_NAME), &bytes, "word counts file")
    }
}

/// The stored counts; `None` when the file is missing, damaged or empty.
pub fn load(app_dir: &Path) -> Option<Counts> {
    Some(Stored::load(app_dir)?.counts)
}

/// Counts every novel and stores the result. A novel that cannot be read is left out. `None` when
/// none can be, or none holds an entry: the stored counts stay as they are.
pub fn recount(app_dir: &Path, library: &Library) -> Result<Option<Counts>, String> {
    let full = FullCount::prepare(app_dir, library.clone())?;
    let Some(counts) = full.count() else {
        return Ok(None);
    };
    let stored = Stored { counted_from: Some(full.fingerprint), counts };
    stored.save(app_dir)?;
    Ok(Some(stored.counts))
}

/// A count of everything, its dictionaries read.
struct FullCount {
    dictionaries: Map<String, Value>,
    library: Library,
    fingerprint: u64,
}

impl FullCount {
    fn prepare(app_dir: &Path, library: Library) -> Result<Self, String> {
        let dictionaries = read_dictionaries(&app_dir.join("dictionaries"))?;
        let fingerprint = fingerprint(&dictionaries, &library);
        Ok(FullCount { dictionaries, library, fingerprint })
    }

    fn count(&self) -> Option<Counts> {
        let counter = Counter::new(&self.dictionaries);
        let novels: Vec<&Novel> = self.library.novels.iter().collect();
        count_novels(&self.library.folder, &novels, |lines, active| counter.count(lines, active))
            .filter(|counts| counts.total > 0)
    }
}

/// What a full count depends on, as one number: the keys of the dictionaries, not what they
/// translate to, and each novel's file and names.
fn fingerprint(dictionaries: &Map<String, Value>, library: &Library) -> u64 {
    let mut read = format!("{COUNTING_VERSION}\0");
    for (id, dictionary) in dictionaries {
        read += &format!("\0{id}\0");
        for key in dictionary.as_object().into_iter().flat_map(Map::keys) {
            read += key;
            read.push('\0');
        }
    }
    let mut novels: Vec<String> = library.novels.iter().map(|novel| {
        let file = resolve_book_path(&library.folder, &novel.file_name).ok();
        let metadata = file.and_then(|path| fs::metadata(path).ok());
        let state = metadata.map(|metadata| (metadata.len(), modified_ms(&metadata)));
        let names: BTreeSet<&String> = novel.active.iter().collect();
        format!("{:?}", (&novel.file_name, &novel.encoding_label, names, state))
    }).collect();
    novels.sort();
    read += &novels.join("\0");
    fnv1a64(read.as_bytes())
}

/// The counts the running app translates with. New entries reach them and the file at once; a
/// recount at launch reaches only the file, so no text changes but by the user's own edits.
///
/// `EngineIndex` runs `count_added` and `prepare_launch_recount` one after the other, since both read
/// the dictionary files.
#[derive(Default)]
pub struct WordCounts {
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// Read from the file once. Empty when there is no file yet.
    current: Option<Counts>,
    launched: bool,
    /// While the launch recount runs: what was counted since it read the dictionaries. `None` also
    /// when a newer full count made it useless.
    since_launch_recount: Option<Vec<(BTreeSet<String>, Counts)>>,
}

impl Kept {
    fn current(&mut self, app_dir: &Path) -> &mut Counts {
        self.current.get_or_insert_with(|| load(app_dir).unwrap_or_default())
    }
}

/// The recount at launch, ready to run on any thread.
pub struct LaunchRecount(FullCount);

impl WordCounts {
    pub fn current(&self, app_dir: &Path) -> Counts {
        self.lock().current(app_dir).clone()
    }

    /// Counts the entries with these keys, new in any dictionary, over the whole library: the counts
    /// a full count would give them. More than `LARGE` are a full count.
    pub fn count_added(
        &self,
        app_dir: &Path,
        library: Library,
        added: &[String],
    ) -> Result<(), String> {
        if added.is_empty() {
            return Ok(());
        }
        // Before the file changes.
        self.lock().current(app_dir);
        if added.len() > LARGE {
            return self.count_all(app_dir, &library);
        }
        let dictionaries = read_dictionaries(&app_dir.join("dictionaries"))?;
        let counter = Counter::new(&dictionaries);
        let sought = counter.sought(added);
        let novels: Vec<&Novel> =
            library.novels.iter().filter(|n| counter.may_count(&sought, &n.names())).collect();
        let counted = count_novels(&library.folder, &novels, |lines, active| {
            counter.count_only(&sought, lines, active)
        });
        let counted = match counted {
            Some(counted) => counted,
            None if novels.is_empty() => Counts::default(),
            // None can be read, which says nothing about the entries.
            None => return Ok(()),
        };

        let mut kept = self.lock();
        let current = kept.current(app_dir);
        // Beside no other counts, one would make its entry win every tie.
        if current.total > 0 {
            current.replace(&sought.texts, &counted);
        }
        let stored = Stored::load(app_dir).map(|mut stored| {
            stored.counts.replace(&sought.texts, &counted);
            stored.save(app_dir)
        });
        if let Some(since) = &mut kept.since_launch_recount {
            since.push((sought.texts, counted));
        }
        stored.unwrap_or(Ok(()))
    }

    fn count_all(&self, app_dir: &Path, library: &Library) -> Result<(), String> {
        self.lock().since_launch_recount = None;
        if let Some(counts) = recount(app_dir, library)? {
            self.lock().current = Some(counts);
        }
        Ok(())
    }

    /// Reads what a full count needs, once per run of the app. `None` when the stored counts were
    /// made from the same dictionaries and novels.
    pub fn prepare_launch_recount(
        &self,
        app_dir: &Path,
        library: Library,
    ) -> Result<Option<LaunchRecount>, String> {
        {
            let mut kept = self.lock();
            // Before the file changes.
            kept.current(app_dir);
            if std::mem::replace(&mut kept.launched, true) {
                return Ok(None);
            }
        }
        let full = FullCount::prepare(app_dir, library)?;
        if Stored::load(app_dir).is_some_and(|s| s.counted_from == Some(full.fingerprint)) {
            return Ok(None);
        }
        self.lock().since_launch_recount = Some(vec![]);
        Ok(Some(LaunchRecount(full)))
    }

    /// Counts everything on a few threads, and stores it for the next launch.
    pub fn finish_launch_recount(
        &self,
        app_dir: &Path,
        LaunchRecount(full): LaunchRecount,
    ) -> Result<(), String> {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(LAUNCH_THREADS).build();
        let pool = pool.map_err(|_| "Failed to start the word count".to_string())?;
        let counted = pool.install(|| full.count());
        let mut kept = self.lock();
        let (Some(since), Some(mut counts)) = (kept.since_launch_recount.take(), counted) else {
            return Ok(());
        };
        for (texts, counted) in &since {
            counts.replace(texts, counted);
        }
        // Still under the lock: an entry counted now must find this file, not the one before it.
        Stored { counted_from: Some(full.fingerprint), counts }.save(app_dir)
    }

    /// Every change under it is whole before the next can panic, so a poisoned lock is usable.
    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The sum of what `count` finds in each novel, given its lines and its names. `None` when none can
/// be read.
fn count_novels(
    folder: &Path,
    novels: &[&Novel],
    count: impl Fn(Vec<&str>, &[&str]) -> Counts + Sync,
) -> Option<Counts> {
    novels
        .par_iter()
        .with_max_len(1) // Novels differ in size by a hundred times.
        .filter_map(|novel| {
            let bytes = read_book_bytes(&resolve_book_path(folder, &novel.file_name).ok()?).ok()?;
            let text = load_text(&bytes, novel.encoding_label.as_deref())?;
            let lines = index_lines(&text).into_iter().map(|(start, end)| &text[start..end]);
            Some(count(lines.collect(), &novel.names()))
        })
        .reduce_with(|mut all, one| {
            all.add(one);
            all
        })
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
        dictionaries.insert(id.to_string(), read_dictionary_file(&path, id)?);
    }
    Ok(dictionaries)
}
