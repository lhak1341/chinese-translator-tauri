//! The native engine's index in the running app (spec #153, section 5): built whole from the saved
//! dictionary files, replaced when the frontend says they or the active list changed, and read by
//! every translation. The Dictionary Store owns the dictionaries; this holds only the index.
//!
//! The frontend asks for a rebuild inside a turn of the store's queue (`EngineIndexSync.ts`), so the
//! files never hold half of an edit while they are read.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rayon::prelude::*;
use serde::Serialize;
use serde_json::Map;
use tauri::{AppHandle, State};

use crate::dictionary_commands::{
    get_app_data_dir, read_dictionary_uncached, validate_dictionary_id,
};
use crate::engine::{read_with, Engine, Readings, Translation};
use crate::book_commands::default_library_path;
use crate::word_counts::{Library, WordCounts};

#[derive(Default)]
pub struct EngineIndex {
    /// Replaced whole, never changed in place, so a translation that has it keeps it.
    current: Mutex<Option<Arc<Indexed>>>,
    /// The version of the rebuild that started last.
    started: AtomicU64,
    pub counts: WordCounts,
    /// Held while the files are read and what they give is put in place. The store's queue orders
    /// these jobs already, but a page that reloads starts a new queue beside a job still running.
    turn: Mutex<()>,
}

struct Indexed {
    version: u64,
    engine: Engine,
}

/// What a rebuild did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rebuilt {
    /// Higher than every rebuild's that started before it, for as long as the app runs.
    pub index_version: u64,
    /// Dictionaries whose file exists but cannot be read. The index does without them, as the
    /// Dictionary Store does.
    pub unread: Vec<String>,
    /// Why the new entries have no word counts, when they could not be counted: they are to be sent
    /// again.
    pub count_error: Option<String>,
}

/// A translation and the index it was made with, so that one made before an edit can be dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Translated {
    pub index_version: u64,
    #[serde(flatten)]
    pub translation: Translation,
}

impl EngineIndex {
    /// Reads the dictionaries of `active` (name dictionaries) from the files and replaces the index.
    /// When none can be read the old index stays. A rebuild that ends after a later one is dropped.
    pub fn rebuild(&self, app_dir: &Path, active: &[String]) -> Result<Rebuilt, String> {
        let index_version = self.started.fetch_add(1, Ordering::Relaxed) + 1;
        let active: Vec<&str> = active.iter().map(String::as_str).collect();
        let ids = read_with(&active);
        // SECURITY: an id becomes a file name.
        ids.iter().try_for_each(|id| validate_dictionary_id(id))?;

        let folder = app_dir.join("dictionaries");
        let read: Vec<_> = ids
            .par_iter()
            .map(|id| read_dictionary_uncached(&folder.join(format!("{id}.json")), id))
            .collect();
        let (mut dictionaries, mut unread) = (Map::new(), vec![]);
        for (id, read) in ids.into_iter().zip(read) {
            match read {
                Ok(dictionary) => {
                    dictionaries.insert(id, dictionary);
                }
                Err(_) => unread.push(id),
            }
        }
        if dictionaries.is_empty() {
            return Err("No dictionary could be read for the engine".to_string());
        }

        let engine = Engine::new(&dictionaries, &active, self.counts.current(app_dir));
        let mut current = self.lock();
        if current.as_ref().is_none_or(|index| index.version < index_version) {
            *current = Some(Arc::new(Indexed { version: index_version, engine }));
        }
        Ok(Rebuilt { index_version, unread, count_error: None })
    }

    pub fn translate(&self, text: &str, readings: Readings) -> Result<Translated, String> {
        let index = self.lock().clone().ok_or("The engine has no dictionaries yet")?;
        let translation = index.engine.translate(text, readings);
        Ok(Translated { index_version: index.version, translation })
    }

    /// Held only to take or replace the index. A panic cannot leave it half-written, so a poisoned
    /// lock is no corruption to report.
    fn lock(&self) -> MutexGuard<'_, Option<Arc<Indexed>>> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Runs `work` on a blocking thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The engine stopped unexpectedly".to_string())?
}

/// Rebuilds the index from the files. `active` lists the active name dictionaries, `added` the keys
/// new in any dictionary since the last rebuild, which are counted first.
#[tauri::command]
pub async fn rebuild_engine_index(
    app: AppHandle,
    index: State<'_, Arc<EngineIndex>>,
    active: Vec<String>,
    added: Vec<String>,
) -> Result<Rebuilt, String> {
    let app_dir = get_app_data_dir(&app)?;
    let default_folder = default_library_path(&app)?;
    let index = Arc::clone(&index);
    blocking(move || {
        let _turn = index.turn.lock().unwrap_or_else(PoisonError::into_inner);
        // An entry without its count still translates, so the rebuild goes on.
        let counted = Library::read(&app_dir, &default_folder)
            .and_then(|library| index.counts.count_added(&app_dir, library, &added));
        Ok(Rebuilt { count_error: counted.err(), ..index.rebuild(&app_dir, &active)? })
    })
    .await
}

/// Starts the word recount of this launch, if dictionaries or novels changed since the last one.
/// Answers once the files are read; the count goes on by itself, for the next launch.
#[tauri::command]
pub async fn recount_words_at_launch(
    app: AppHandle,
    index: State<'_, Arc<EngineIndex>>,
) -> Result<(), String> {
    let app_dir = get_app_data_dir(&app)?;
    let default_folder = default_library_path(&app)?;
    let index = Arc::clone(&index);
    blocking(move || {
        let turn = index.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let library = Library::read(&app_dir, &default_folder)?;
        let recount = index.counts.prepare_launch_recount(&app_dir, library)?;
        drop(turn);
        if let Some(recount) = recount {
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = index.counts.finish_launch_recount(&app_dir, recount) {
                    eprintln!("The word recount failed: {error}");
                }
            });
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn translate_with_index(
    index: State<'_, Arc<EngineIndex>>,
    text: String,
    readings: Readings,
) -> Result<Translated, String> {
    let index = Arc::clone(&index);
    blocking(move || index.translate(&text, readings)).await
}
