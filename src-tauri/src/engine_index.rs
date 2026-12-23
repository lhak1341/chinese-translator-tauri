//! The native engine's index in the running app (spec #153, section 5): built whole from the saved
//! dictionary files, replaced when the frontend says they or the active list changed, and read by
//! every translation. The Dictionary Store owns the dictionaries; this holds only the index.
//!
//! The frontend asks for a rebuild inside a turn of the store's queue (`EngineIndexSync.ts`), so the
//! files never hold half of an edit while they are read.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use rayon::prelude::*;
use serde::Serialize;
use serde_json::Map;
use tauri::{AppHandle, State};

use crate::dictionary_commands::{
    get_app_data_dir, read_dictionary_uncached, validate_dictionary_id,
};
use crate::engine::{read_with, Counts, Engine, Readings, Translation};
use crate::word_counts;

#[derive(Default)]
pub struct EngineIndex {
    /// Replaced whole, never changed in place, so a translation that has it keeps it.
    current: Mutex<Option<Arc<Indexed>>>,
    /// The version of the rebuild that started last.
    started: AtomicU64,
    /// Read once: counts made while the app runs are for the next launch (spec #153, section 2).
    counts: OnceLock<Counts>,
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

        let counts = self.counts.get_or_init(|| word_counts::load(app_dir).unwrap_or_default());
        let engine = Engine::new(&dictionaries, &active, counts.clone());
        let mut current = self.lock();
        if current.as_ref().is_none_or(|index| index.version < index_version) {
            *current = Some(Arc::new(Indexed { version: index_version, engine }));
        }
        Ok(Rebuilt { index_version, unread })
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

/// Rebuilds the index from the files. `active` lists the active name dictionaries.
#[tauri::command]
pub async fn rebuild_engine_index(
    app: AppHandle,
    index: State<'_, Arc<EngineIndex>>,
    active: Vec<String>,
) -> Result<Rebuilt, String> {
    let app_dir = get_app_data_dir(&app)?;
    let index = Arc::clone(&index);
    blocking(move || index.rebuild(&app_dir, &active)).await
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
