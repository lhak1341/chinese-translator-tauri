//! The native engine's index in the running app (spec #153, section 5): built whole from the saved
//! dictionary files, replaced when the frontend says they or the active list changed, and read by
//! every translation. The Dictionary Store owns the dictionaries.
//!
//! The frontend asks for a rebuild inside a turn of the store's queue (`EngineIndexSync.ts`), so the
//! files never hold half of an edit while they are read.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rayon::prelude::*;
use serde::Serialize;
use serde_json::Map;
use tauri::{AppHandle, State};

use crate::dictionary_commands::{
    get_app_data_dir, read_dictionary_file, validate_dictionary_id,
};
use crate::engine::{read_with, Engine, Readings, Translation};
use crate::book_commands::default_library_path;
use crate::word_counts::{Library, WordCounts};

#[derive(Default)]
pub struct EngineIndex {
    /// Replaced whole, never changed in place, so a translation that has it keeps it.
    current: Mutex<Option<Arc<Indexed>>>,
    counts: WordCounts,
    /// Held while the files are read and what they give is put in place. The store's queue orders
    /// these jobs already, but a page that reloads starts a new queue beside a job still running.
    turn: Mutex<()>,
}

pub struct Indexed {
    version: u64,
    pub engine: Engine,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rebuilt {
    /// Higher than that of every index before it, for as long as the app runs.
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
    /// Counts the entries of `added` (keys new in any dictionary since the last rebuild), then builds
    /// the index again from the files, with the name dictionaries of `active`. When no dictionary can
    /// be read the old index stays. `default_library` is where the novels are when the config names no
    /// folder.
    pub fn rebuild(
        &self,
        app_dir: &Path,
        default_library: &Path,
        active: &[String],
        added: &[String],
    ) -> Result<Rebuilt, String> {
        let _turn = self.take_turn();
        // An entry without its count still translates, so the rebuild goes on.
        let count_error = self.count_added(app_dir, default_library, added).err();
        let (index_version, unread) = self.replace(app_dir, active)?;
        Ok(Rebuilt { index_version, unread, count_error })
    }

    /// Reads what the word recount of this launch needs, and returns the count itself, to be run on
    /// any thread: it stores its result for the next launch. It does not hold the turn, so a rebuild
    /// need not wait for it. `None` when nothing changed since the last count, or after the first call.
    pub fn recount_at_launch(
        self: &Arc<Self>,
        app_dir: &Path,
        default_library: &Path,
    ) -> Result<Option<impl FnOnce() -> Result<(), String> + Send + 'static>, String> {
        let _turn = self.take_turn();
        let library = Library::read(app_dir, default_library)?;
        let recount = self.counts.prepare_launch_recount(app_dir, library)?;
        let (index, app_dir) = (Arc::clone(self), app_dir.to_path_buf());
        Ok(recount.map(|recount| move || index.counts.finish_launch_recount(&app_dir, recount)))
    }

    /// It guards no data of its own, so a poisoned lock is usable.
    fn take_turn(&self) -> MutexGuard<'_, ()> {
        self.turn.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn count_added(
        &self,
        app_dir: &Path,
        default_library: &Path,
        added: &[String],
    ) -> Result<(), String> {
        // Nothing to count, so a library that cannot be read is no failure.
        if added.is_empty() {
            return Ok(());
        }
        self.counts.count_added(app_dir, Library::read(app_dir, default_library)?, added)
    }

    /// Puts an index of the saved files in place. Its version, and the dictionaries it is without.
    fn replace(&self, app_dir: &Path, active: &[String]) -> Result<(u64, Vec<String>), String> {
        let active: Vec<&str> = active.iter().map(String::as_str).collect();
        let ids = read_with(&active);
        // SECURITY: an id becomes a file name.
        ids.iter().try_for_each(|id| validate_dictionary_id(id))?;

        let folder = app_dir.join("dictionaries");
        let read: Vec<_> = ids
            .par_iter()
            .map(|id| read_dictionary_file(&folder.join(format!("{id}.json")), id))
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
        let version = current.as_ref().map_or(0, |index| index.version) + 1;
        *current = Some(Arc::new(Indexed { version, engine }));
        Ok((version, unread))
    }

    /// The index as it is now, for work that has to read one index from start to end.
    pub fn current(&self) -> Result<Arc<Indexed>, String> {
        self.lock().clone().ok_or_else(|| "The engine has no dictionaries yet".to_string())
    }

    pub fn translate(&self, text: &str, readings: Readings) -> Result<Translated, String> {
        let index = self.current()?;
        let translation = index.engine.translate(text, readings);
        Ok(Translated { index_version: index.version, translation })
    }

    /// Held only to take or replace the index. A panic cannot leave it half-written, so a poisoned
    /// lock is no corruption to report.
    fn lock(&self) -> MutexGuard<'_, Option<Arc<Indexed>>> {
        self.current.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "The engine stopped unexpectedly".to_string())?
}

/// `active` lists the active name dictionaries; for `added` see `EngineIndex::rebuild`.
#[tauri::command]
pub async fn rebuild_engine_index(
    app: AppHandle,
    index: State<'_, Arc<EngineIndex>>,
    active: Vec<String>,
    added: Vec<String>,
) -> Result<Rebuilt, String> {
    let app_dir = get_app_data_dir(&app)?;
    let default_library = default_library_path(&app)?;
    let index = Arc::clone(&index);
    blocking(move || index.rebuild(&app_dir, &default_library, &active, &added)).await
}

/// Starts the word recount of this launch, if dictionaries or novels changed since the last one.
/// Answers once the files are read; the count goes on by itself, for the next launch.
#[tauri::command]
pub async fn recount_words_at_launch(
    app: AppHandle,
    index: State<'_, Arc<EngineIndex>>,
) -> Result<(), String> {
    let app_dir = get_app_data_dir(&app)?;
    let default_library = default_library_path(&app)?;
    let index = Arc::clone(&index);
    blocking(move || {
        if let Some(recount) = index.recount_at_launch(&app_dir, &default_library)? {
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = recount() {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Duration;

    /// Neither job writes here, and both end at once when nothing holds them: the folder is not there.
    #[test]
    fn a_rebuild_and_a_launch_recount_wait_for_their_turn() {
        let index = Arc::new(EngineIndex::default());
        let folder = std::env::temp_dir().join("engine-index-no-such-folder");
        let turn = index.take_turn();
        let rebuild = thread::spawn({
            let (index, folder) = (Arc::clone(&index), folder.clone());
            move || index.rebuild(&folder, &folder, &[], &[]).is_ok()
        });
        let recount = thread::spawn({
            let index = Arc::clone(&index);
            move || index.recount_at_launch(&folder, &folder).is_ok()
        });
        thread::sleep(Duration::from_millis(300));
        assert!(!rebuild.is_finished(), "the rebuild did not wait");
        assert!(!recount.is_finished(), "the recount did not wait");
        drop(turn);
        rebuild.join().unwrap();
        recount.join().unwrap();
    }
}
