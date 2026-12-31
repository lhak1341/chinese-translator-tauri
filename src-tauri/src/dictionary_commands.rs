use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::Manager;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};
use rayon::prelude::*;

pub(crate) const MAX_JSON_SIZE_BYTES: usize = 10 * 1024 * 1024;
const MAX_DICTIONARY_ENTRIES: usize = 50_000;
const MAX_DICTIONARY_ID_LENGTH: usize = 100;

/// SECURITY: an id becomes a file name, so whatever could leave the folder is refused. Not an
/// allowlist: a stricter rule would stop listing files already on disk (ADR-060).
pub(crate) fn validate_dictionary_id(dictionary_id: &str) -> Result<(), String> {
    if dictionary_id.is_empty() {
        return Err("Invalid dictionary ID: cannot be empty".to_string());
    }

    if dictionary_id.chars().count() > MAX_DICTIONARY_ID_LENGTH {
        return Err(format!(
            "Invalid dictionary ID: maximum length is {} characters",
            MAX_DICTIONARY_ID_LENGTH
        ));
    }

    if dictionary_id.contains("..") || dictionary_id.contains('/') || dictionary_id.contains('\\') {
        return Err("Invalid dictionary ID: path separators not allowed".to_string());
    }

    // `is_control` covers the null byte too.
    if dictionary_id.chars().any(|c| c.is_control()) {
        return Err("Invalid dictionary ID: control characters not allowed".to_string());
    }

    Ok(())
}

/// SECURITY: judged from the metadata, so an oversized file is never read into memory.
fn validate_file_size(path: &PathBuf, max_size: usize) -> Result<(), String> {
    let metadata = fs::metadata(path).map_err(|e| {
        sanitize_io_error(e, "file")
    })?;

    if metadata.len() > max_size as u64 {
        return Err(format!(
            "File too large: {} MB (max: {} MB)",
            metadata.len() / 1024 / 1024,
            max_size / 1024 / 1024
        ));
    }
    Ok(())
}

/// SECURITY: refuses a deeply nested value, since dropping one recurses. serde_json already stops
/// parsing at 128 levels; this limit is lower. Breadth-first, so the check itself does not recurse.
fn check_json_depth(value: &serde_json::Value, max_depth: usize) -> Result<(), String> {
    use std::collections::VecDeque;
    let mut queue: VecDeque<(&serde_json::Value, usize)> = VecDeque::new();
    queue.push_back((value, 0));
    while let Some((val, depth)) = queue.pop_front() {
        if depth > max_depth {
            return Err(format!(
                "JSON nesting too deep (max: {} levels)",
                max_depth
            ));
        }
        match val {
            serde_json::Value::Array(arr) => {
                for item in arr {
                    queue.push_back((item, depth + 1));
                }
            }
            serde_json::Value::Object(obj) => {
                for (_, v) in obj {
                    queue.push_back((v, depth + 1));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

/// SECURITY: what the frontend may hear of an I/O error. One of any other kind goes to the log in full.
pub(crate) fn sanitize_io_error(error: std::io::Error, context: &str) -> String {
    match error.kind() {
        std::io::ErrorKind::NotFound => format!("{} not found", context),
        std::io::ErrorKind::PermissionDenied => format!("Permission denied accessing {}", context),
        std::io::ErrorKind::AlreadyExists => format!("{} already exists", context),
        _ => {
            eprintln!("Error accessing {}: {:?}", context, error);
            format!("Failed to access {}", context)
        }
    }
}

fn already_exists_message(dictionary_id: &str, label: &str) -> String {
    format!("{} dictionary '{}' already exists", label, dictionary_id)
}

/// The message to report when a file to be created already exists, so it is never overwritten.
/// A rename asks `FileMove::target_is_free` instead, since a file is not in its own way.
fn collision_message(new_path: &Path, new_dictionary_id: &str, label: &str) -> Option<String> {
    new_path.exists().then(|| already_exists_message(new_dictionary_id, label))
}

#[derive(Serialize, Deserialize)]
pub struct DictionaryResponse {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dictionaries: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    /// Set by `load_app_file` when the file was unreadable and was renamed aside: the new file
    /// name, for the one-time warning (`utils/appFile.ts`).
    #[serde(skip_serializing_if = "Option::is_none")]
    quarantined: Option<String>,
}

impl DictionaryResponse {
    fn ok() -> Self {
        Self { success: true, data: None, error: None, dictionaries: None, message: None, quarantined: None }
    }

    fn ok_with_data(data: serde_json::Value) -> Self {
        Self { success: true, data: Some(data), error: None, dictionaries: None, message: None, quarantined: None }
    }

    fn ok_with_dicts(dictionaries: Vec<String>) -> Self {
        Self { success: true, data: None, error: None, dictionaries: Some(dictionaries), message: None, quarantined: None }
    }

    pub(crate) fn ok_with_message(message: impl Into<String>) -> Self {
        Self { success: true, data: None, error: None, dictionaries: None, message: Some(message.into()), quarantined: None }
    }

    fn err(error: impl Into<String>) -> Self {
        Self { success: false, data: None, error: Some(error.into()), dictionaries: None, message: None, quarantined: None }
    }
}

fn get_dictionary_path(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|_| "Failed to locate application data directory".to_string())?;
    Ok(app_data_dir.join("dictionaries"))
}

fn get_or_create_dictionary_dir(app_handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = get_dictionary_path(app_handle)?;
    fs::create_dir_all(&path).map_err(|e| sanitize_io_error(e, "dictionary directory"))?;
    Ok(path)
}

#[tauri::command]
pub async fn open_dictionary_folder(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;

    use tauri_plugin_opener::OpenerExt;
    app_handle.opener()
        .open_path(dictionary_path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|_| "Failed to open dictionary folder".to_string())?;

    Ok(DictionaryResponse::ok())
}

/// SECURITY: a name that fails `validate_dictionary_id` is dropped, not reported. `.trie.json` files
/// are caches an older version left behind (ADR-075).
fn list_dictionaries_with_prefix(dictionary_path: &PathBuf, prefix: &str) -> Result<Vec<String>, String> {
    let entries = fs::read_dir(dictionary_path)
        .map_err(|e| sanitize_io_error(e, "dictionary directory"))?;

    let dicts: Vec<String> = entries
        .filter_map(|entry| {
            entry.ok().and_then(|e| {
                let file_name = e.file_name();
                let file_str = file_name.to_str()?;
                if file_str.starts_with(prefix) && file_str.ends_with(".json") && !file_str.ends_with(".trie.json") {
                    let base_name = file_str.strip_suffix(".json")?;
                    validate_dictionary_id(base_name).ok()?;
                    Some(base_name.to_string())
                } else {
                    None
                }
            })
        })
        .collect();

    Ok(dicts)
}

fn list_proper_nouns_dictionaries_impl(dictionary_path: &PathBuf) -> Result<Vec<String>, String> {
    list_dictionaries_with_prefix(dictionary_path, "properNouns")
}

fn list_fiction_pattern_dictionaries_impl(dictionary_path: &PathBuf) -> Result<Vec<String>, String> {
    list_dictionaries_with_prefix(dictionary_path, "patterns-")
}

#[tauri::command]
pub async fn list_proper_nouns_dictionaries(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    let dicts = list_proper_nouns_dictionaries_impl(&dictionary_path)?;
    Ok(DictionaryResponse::ok_with_dicts(dicts))
}

#[tauri::command]
pub async fn list_fiction_pattern_dictionaries(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    let dicts = list_fiction_pattern_dictionaries_impl(&dictionary_path)?;
    Ok(DictionaryResponse::ok_with_dicts(dicts))
}

#[tauri::command]
pub async fn create_structural_patterns_dictionary(
    app_handle: tauri::AppHandle,
    dictionary_id: String,
) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    create_structural_patterns_dictionary_impl(&dictionary_path, &dictionary_id)
}

fn create_structural_patterns_dictionary_impl(
    dictionary_path: &Path,
    dictionary_id: &str,
) -> Result<DictionaryResponse, String> {
    validate_dictionary_id(dictionary_id)?;

    if !dictionary_id.starts_with("patterns-") {
        return Ok(DictionaryResponse::err("Dictionary ID must start with 'patterns-'"));
    }

    let file_path = dictionary_path.join(format!("{}.json", dictionary_id));

    if file_path.exists() {
        return Ok(DictionaryResponse::err("Dictionary already exists"));
    }

    let empty_dict = serde_json::json!({});
    save_json_file(&file_path, &empty_dict)?;

    Ok(DictionaryResponse::ok())
}

/// Touches no config: activating the new dictionary is the frontend's, under its config lock
/// (`BookBindingStore.createDictionary`, ADR-060).
fn create_proper_noun_file(dictionary_path: &Path, dictionary_id: &str) -> Result<(), String> {
    let file_path = dictionary_path.join(format!("{}.json", dictionary_id));

    if file_path.exists() {
        return Err("Dictionary already exists".to_string());
    }

    let empty_dict = serde_json::json!({});
    save_json_file(&file_path, &empty_dict)?;
    Ok(())
}

#[tauri::command]
pub async fn create_proper_nouns_dictionary(
    app_handle: tauri::AppHandle,
    dictionary_id: String,
) -> Result<DictionaryResponse, String> {
    validate_dictionary_id(&dictionary_id)?;

    if !dictionary_id.starts_with("properNouns") {
        return Ok(DictionaryResponse::err(
            "Dictionary ID must start with 'properNouns'",
        ));
    }

    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;

    if let Err(err) = create_proper_noun_file(&dictionary_path, &dictionary_id) {
        return Ok(DictionaryResponse::err(err));
    }

    Ok(DictionaryResponse::ok())
}

/// Fiction (`properNouns-f_X`, ADR-027) and generic (`properNouns-_X`, ADR-048). Held with the
/// frontend's `hasPairedPatterns` to one fixture (ADR-060).
fn has_paired_patterns(proper_noun_id: &str) -> bool {
    proper_noun_id.starts_with("properNouns-f_") || proper_noun_id.starts_with("properNouns-_")
}

/// `properNouns-f_X` → `patterns-f_X`. Expects a `properNouns-` id. Held with the frontend's
/// `toPatternsId` to one fixture (ADR-060).
fn to_patterns_id(proper_noun_id: &str) -> String {
    format!("patterns-{}", proper_noun_id.strip_prefix("properNouns-").unwrap_or(""))
}

/// Creates a proper-nouns dictionary and its patterns dictionary (ADR-027, ADR-048). When the
/// patterns half fails, the proper-nouns half is deleted again; if it cannot be, the error names it.
#[tauri::command]
pub async fn create_fiction_dictionary_pair(
    app_handle: tauri::AppHandle,
    proper_noun_id: String,
) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    create_fiction_dictionary_pair_impl(
        &dictionary_path,
        &proper_noun_id,
        |path| save_json_file(path, &serde_json::json!({})).map(|_| ()),
        |path| fs::remove_file(path),
    )
}

/// The two file operations that decide the rollback are arguments, so a test can make them fail.
fn create_fiction_dictionary_pair_impl(
    dictionary_path: &Path,
    proper_noun_id: &str,
    create_patterns: impl FnOnce(&Path) -> Result<(), String>,
    remove: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<DictionaryResponse, String> {
    validate_dictionary_id(proper_noun_id)?;

    if !has_paired_patterns(proper_noun_id) {
        return Ok(DictionaryResponse::err(
            "Dictionary ID must be a fiction or generic proper-nouns dictionary ('properNouns-f_*' or 'properNouns-_*')",
        ));
    }

    let patterns_id = to_patterns_id(proper_noun_id);
    validate_dictionary_id(&patterns_id)?;

    // Refused before anything is created: a leftover patterns file must not be overwritten with `{}`.
    let patterns_file_path = dictionary_path.join(format!("{}.json", patterns_id));
    if let Some(msg) = collision_message(&patterns_file_path, &patterns_id, "Patterns") {
        return Ok(DictionaryResponse::err(msg));
    }

    if let Err(err) = create_proper_noun_file(dictionary_path, proper_noun_id) {
        return Ok(DictionaryResponse::err(err));
    }

    if let Err(err) = create_patterns(&patterns_file_path) {
        let names_file = format!("{proper_noun_id}.json");
        let outcome = match remove(&dictionary_path.join(&names_file)) {
            Ok(()) => "Rolled back.".to_string(),
            Err(_) => format!("{names_file} could not be removed and is still there."),
        };
        return Ok(DictionaryResponse::err(format!(
            "Failed to create paired patterns dictionary: {err}. {outcome}"
        )));
    }

    Ok(DictionaryResponse::ok())
}

#[tauri::command]
pub async fn save_dictionary(
    app_handle: tauri::AppHandle,
    dictionary_id: String,
    data: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    validate_dictionary_id(&dictionary_id)?;

    validate_dictionary_payload(&data)?;

    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    let file_path = dictionary_path.join(format!("{}.json", dictionary_id));

    let json_string = serde_json::to_string_pretty(&data)
        .map_err(|_| "Failed to serialize dictionary data".to_string())?;

    if json_string.len() > MAX_JSON_SIZE_BYTES {
        return Err(format!(
            "Dictionary too large: {} MB (max: {} MB)",
            json_string.len() / 1024 / 1024,
            MAX_JSON_SIZE_BYTES / 1024 / 1024
        ));
    }

    write_atomic(&file_path, json_string.as_bytes(), "dictionary file")?;

    // No echo of the saved dictionary: the frontend reads only `success` and `error`, and a large
    // one would cross IPC a second time on every edit.
    Ok(DictionaryResponse::ok())
}

/// SECURITY: the checks for dictionary JSON from outside.
pub(crate) fn validate_dictionary_payload(data: &serde_json::Value) -> Result<(), String> {
    let obj = data
        .as_object()
        .ok_or_else(|| "Dictionary data must be a JSON object".to_string())?;
    if obj.len() > MAX_DICTIONARY_ENTRIES {
        return Err(format!(
            "Dictionary too large: {} entries (max: {})",
            obj.len(),
            MAX_DICTIONARY_ENTRIES
        ));
    }
    check_json_depth(data, 50)
}

/// Writes a temp file beside `path` and renames it over, so a crash mid-write leaves the old file.
///
/// `context` names what is being written ("dictionary file", "books.json"); it is the noun in
/// every error the caller reports, so a failed config save does not claim a dictionary failed.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8], context: &str) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid {} path", context))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("Invalid {} name", context))?;
    // The pid alone is shared by every writer in this process; the counter keeps two concurrent
    // writes to one path from sharing a temp file.
    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = parent.join(format!("{}.tmp.{}.{}", file_name, std::process::id(), seq));

    #[allow(clippy::disallowed_methods)] // the one direct write: a temp file, then renamed
    let written = write_then_rename(&tmp_path, path, |tmp| fs::write(tmp, bytes));
    written.map_err(|e| sanitize_io_error(e, context))
}

/// Leaves no temp file when either step fails: a full disk fails the write after creating it.
fn write_then_rename(
    tmp_path: &Path,
    path: &Path,
    write: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let result = write(tmp_path).and_then(|()| fs::rename(tmp_path, path));
    if result.is_err() {
        let _ = fs::remove_file(tmp_path);
    }
    result
}

/// Why a dictionary file could not be read. A missing file is not one of these (see
/// `read_dictionary_file`).
#[derive(Debug)]
enum LoadFailure {
    /// Over the size limit, or its metadata could not be read. The message is already sanitized.
    Rejected(String),
    InvalidJson,
    /// `validate_dictionary_payload` refused the parsed content.
    Invalid(String),
    /// The read itself failed (permission, I/O, not UTF-8). The message is already sanitized.
    Io(String),
}

impl LoadFailure {
    fn message(self, dictionary_id: &str) -> String {
        match self {
            Self::Rejected(message) | Self::Io(message) => message,
            Self::InvalidJson => format!("Invalid JSON in dictionary '{}'", dictionary_id),
            Self::Invalid(error) => format!("Dictionary '{}': {}", dictionary_id, error),
        }
    }
}

/// Loads a dictionary's entries, always from the disk. There is no cache in front of it: Cmd-R means
/// "read the files again", and an earlier copy, once edited in the app, would be saved over a change
/// made outside it (#177).
///
/// A file that does not exist is an empty dictionary, not an unread one: nothing seeds the
/// dictionary directory, so a fresh install or a reset has no `phrases.json` until the first
/// Add creates it. Only a file that exists and cannot be read is a failure; the TS side
/// refuses to save over those (GLOSSARY.md "Unread dictionary", ADR-053).
pub(crate) fn read_dictionary_file(
    path: &PathBuf,
    dictionary_id: &str,
) -> Result<serde_json::Value, String> {
    let data = read_guarded(path).map_err(|failure| failure.message(dictionary_id))?;
    Ok(data.unwrap_or_else(|| serde_json::json!({})))
}

/// `None` when there is no such file.
fn read_guarded(path: &PathBuf) -> Result<Option<serde_json::Value>, LoadFailure> {
    // Checked before the size guard, whose metadata call would turn a missing file into a failure.
    if let Err(e) = fs::metadata(path) {
        if e.kind() == std::io::ErrorKind::NotFound {
            return Ok(None);
        }
    }

    validate_file_size(path, MAX_JSON_SIZE_BYTES).map_err(LoadFailure::Rejected)?;

    let contents = match fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(LoadFailure::Io(sanitize_io_error(e, "dictionary file"))),
    };
    let data: serde_json::Value =
        serde_json::from_str(&contents).map_err(|_| LoadFailure::InvalidJson)?;

    // SECURITY: a file can be changed outside the app, so what `save_dictionary` refuses is refused
    // here too.
    validate_dictionary_payload(&data).map_err(LoadFailure::Invalid)?;
    Ok(Some(data))
}

pub(crate) fn get_app_data_dir(app_handle: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app_handle
        .path()
        .app_data_dir()
        .map_err(|_| "Failed to locate application data directory".to_string())
}

/// What an error calls the file: its name alone, since a path must not reach the frontend.
fn file_label(path: &Path) -> &str {
    path.file_name().and_then(|name| name.to_str()).unwrap_or("file")
}

/// Load one of the app's JSON files, or `default` when it does not exist.
///
/// A file whose *content* is unreadable — over the size limit, not UTF-8, or not JSON — is
/// quarantined: renamed to `<stem>.corrupt-<ms>.json` beside it, and `default` returned with
/// `quarantined` naming it. The data survives for recovery, and the app's next save lands on
/// a fresh file instead of over it. A failed *read* (permission, I/O) is an `Err` and moves
/// nothing, since a retry may succeed; the TS loaders then refuse to save until a load works
/// (`utils/appFile.ts`).
fn load_json_file_with_default(
    path: &PathBuf,
    default: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    match fs::metadata(path) {
        Ok(metadata) if metadata.len() > MAX_JSON_SIZE_BYTES as u64 => {
            return quarantine_json_file(path, default);
        }
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(DictionaryResponse::ok_with_data(default));
        }
        Err(e) => return Err(sanitize_io_error(e, file_label(path))),
    }
    match fs::read_to_string(path) {
        Ok(contents) => match serde_json::from_str::<serde_json::Value>(&contents) {
            Ok(data) => Ok(DictionaryResponse::ok_with_data(data)),
            Err(_) => quarantine_json_file(path, default),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Ok(DictionaryResponse::ok_with_data(default))
        }
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => quarantine_json_file(path, default),
        Err(e) => Err(sanitize_io_error(e, file_label(path))),
    }
}

/// See `load_json_file_with_default`. If the rename itself fails, the load fails, so the caller still
/// refuses to save over the file.
fn quarantine_json_file(
    path: &PathBuf,
    default: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let name = format!("{}.corrupt-{}.json", stem, millis);
    let target = path.with_file_name(&name);
    fs::rename(path, &target).map_err(|e| sanitize_io_error(e, file_label(path)))?;
    eprintln!("Quarantined unreadable {} as {}", path.display(), name);
    let mut response = DictionaryResponse::ok_with_data(default);
    response.quarantined = Some(name);
    Ok(response)
}

fn save_json_file(
    path: &Path,
    data: &serde_json::Value,
) -> Result<DictionaryResponse, String> {
    check_json_depth(data, 50)?;
    let label = file_label(path);
    let json_string = serde_json::to_string_pretty(data).map_err(|_| format!("Failed to serialize {label}"))?;
    if json_string.len() > MAX_JSON_SIZE_BYTES {
        return Err(format!(
            "{label} is too large: {} MB (max: {} MB)",
            json_string.len() / 1024 / 1024,
            MAX_JSON_SIZE_BYTES / 1024 / 1024
        ));
    }
    write_atomic(path, json_string.as_bytes(), label)?;
    Ok(DictionaryResponse::ok())
}

/// Generates `AppFile` from one row per file. Rust cannot list an enum's variants, and a list kept
/// by hand can miss one without failing; here a file that is not in `ALL` cannot be written.
macro_rules! app_files {
    ($($(#[$doc:meta])* $kind:ident: $filename:literal, $empty:tt;)+) => {
        /// The app's own JSON files (GLOSSARY.md "App file"): the one list of them in Rust. Loading,
        /// saving and backups (`backups.rs`) all take the files from here, so a new row is backed
        /// up without a second edit. Never serialized across IPC: each file keeps its own pair of
        /// commands below.
        ///
        /// Rust owns each file's *shape* only. What an absent or set-aside file holds is the
        /// kind's empty value; the app's defaults (fonts, the active dictionary list…) live in the
        /// TS module that wraps the file (`appearanceConfig.ts`, `appConfig.ts`), which parses the
        /// empty value into them.
        #[derive(Clone, Copy)]
        pub(crate) enum AppFile {
            $($(#[$doc])* $kind,)+
        }

        impl AppFile {
            pub(crate) const ALL: &'static [AppFile] = &[$(AppFile::$kind),+];

            pub(crate) fn filename(self) -> &'static str {
                match self {
                    $(AppFile::$kind => $filename,)+
                }
            }

            /// What an absent or quarantined file reads as: the kind's shape, no content.
            fn empty_value(self) -> serde_json::Value {
                match self {
                    $(AppFile::$kind => serde_json::json!($empty),)+
                }
            }
        }
    };
}

app_files! {
    Config: "config.json", {};
    TransformRules: "transform-rules.json", [];
    Appearance: "appearance.json", {};
    /// Reader book records, keyed by fingerprint (`BookRecord` in `src/types/ReaderTypes.ts`).
    Books: "books.json", {};
    /// The Worklist's intentional-duplicate marks (GLOSSARY.md "Intentional duplicate"):
    /// `{ "marks": [{ family, source, dictionaryIds }] }` (`IntentionalMarks.ts`).
    IntentionalMarks: "intentional-duplicates.json", {};
}

fn load_app_file(app_handle: &tauri::AppHandle, kind: AppFile) -> Result<DictionaryResponse, String> {
    let path = get_app_data_dir(app_handle)?.join(kind.filename());
    load_json_file_with_default(&path, kind.empty_value())
}

fn save_app_file(
    app_handle: &tauri::AppHandle,
    kind: AppFile,
    data: &serde_json::Value,
) -> Result<DictionaryResponse, String> {
    let path = get_app_data_dir(app_handle)?.join(kind.filename());
    save_json_file(&path, data)
}

#[tauri::command]
pub async fn load_configuration(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    load_app_file(&app_handle, AppFile::Config)
}

#[tauri::command]
pub async fn save_configuration(
    app_handle: tauri::AppHandle,
    config: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    save_app_file(&app_handle, AppFile::Config, &config)
}

#[tauri::command]
pub async fn load_transform_rules(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    load_app_file(&app_handle, AppFile::TransformRules)
}

#[tauri::command]
pub async fn save_transform_rules(
    app_handle: tauri::AppHandle,
    rules: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    save_app_file(&app_handle, AppFile::TransformRules, &rules)
}

#[tauri::command]
pub async fn load_appearance_settings(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    load_app_file(&app_handle, AppFile::Appearance)
}

#[tauri::command]
pub async fn save_appearance_settings(
    app_handle: tauri::AppHandle,
    appearance_settings: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    save_app_file(&app_handle, AppFile::Appearance, &appearance_settings)
}

#[tauri::command]
pub async fn load_book_records(app_handle: tauri::AppHandle) -> Result<DictionaryResponse, String> {
    load_app_file(&app_handle, AppFile::Books)
}

#[tauri::command]
pub async fn save_book_records(
    app_handle: tauri::AppHandle,
    records: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    save_app_file(&app_handle, AppFile::Books, &records)
}

#[tauri::command]
pub async fn load_intentional_marks(
    app_handle: tauri::AppHandle,
) -> Result<DictionaryResponse, String> {
    load_app_file(&app_handle, AppFile::IntentionalMarks)
}

#[tauri::command]
pub async fn save_intentional_marks(
    app_handle: tauri::AppHandle,
    marks: serde_json::Value,
) -> Result<DictionaryResponse, String> {
    save_app_file(&app_handle, AppFile::IntentionalMarks, &marks)
}

#[tauri::command]
pub async fn export_dictionaries(
    app_handle: tauri::AppHandle,
) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_dictionary_path(&app_handle)?;

    use tauri_plugin_dialog::DialogExt;
    let file_path = app_handle.dialog()
        .file()
        .set_title("Export Dictionaries")
        .set_file_name("dictionaries.zip")
        .add_filter("ZIP Archive", &["zip"])
        .blocking_save_file();

    let file_path = match file_path {
        Some(path) => path.as_path().ok_or("Invalid file path")?.to_path_buf(),
        None => return Ok(DictionaryResponse::err("Export cancelled")),
    };

    export_dictionaries_impl(&dictionary_path, &file_path)
}

/// A file it cannot copy is left out and named: `success` with `error` set. The ZIP is built in
/// memory and written in one step, so a failed export leaves the file it would have replaced.
fn export_dictionaries_impl(
    dictionary_path: &PathBuf,
    output_zip_path: &Path,
) -> Result<DictionaryResponse, String> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(dictionary_path).map_err(|e| sanitize_io_error(e, "dictionary directory"))? {
        let path = entry.map_err(|e| sanitize_io_error(e, "dictionary directory"))?.path();
        if path.extension().and_then(|s| s.to_str()) == Some("json") && !path.is_dir() {
            paths.push(path);
        }
    }
    paths.sort();

    let read: Vec<_> = paths.par_iter().map(|path| read_for_export(path)).collect();
    let mut copied = Vec::new();
    let mut left_out = Vec::new();
    for file in read {
        match file {
            Ok(file) => copied.push(file),
            Err(reason) => left_out.push(reason),
        }
    }
    let left_out = left_out.join(", ");
    if copied.is_empty() && !left_out.is_empty() {
        return Ok(DictionaryResponse::err(format!("no dictionary could be copied: {}", left_out)));
    }

    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (file_name, contents) in &copied {
        zip.start_file(file_name, options)
            .map_err(|_| format!("Failed to add '{}' to ZIP", file_name))?;
        zip.write_all(contents.as_bytes())
            .map_err(|_| format!("Failed to write '{}' to ZIP", file_name))?;
    }
    let bytes = zip.finish().map_err(|_| "Failed to finalize ZIP archive".to_string())?.into_inner();
    write_atomic(output_zip_path, &bytes, "export file")?;

    if left_out.is_empty() {
        return Ok(DictionaryResponse::ok_with_message(format!("Exported {} dictionaries successfully", copied.len())));
    }
    let mut response = DictionaryResponse::ok_with_message(format!(
        "Exported {} dictionaries. Left out: {}.",
        copied.len(),
        left_out
    ));
    response.error = Some(left_out);
    Ok(response)
}

/// A dictionary file's name and text, or its name with why it cannot be copied.
fn read_for_export(path: &Path) -> Result<(String, String), String> {
    let file_name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    // SECURITY: a file made outside the app can have a backslash in its name, which other tools may
    // read as a path when they unpack the ZIP.
    let base_name = file_name.strip_suffix(".json").unwrap_or(&file_name);
    if path.to_str().is_none() || validate_dictionary_id(base_name).is_err() {
        return Err(format!("{} (its name can't be used)", file_name));
    }
    // SECURITY: the size first, so a file grown outside the app is never read into memory whole.
    if fs::metadata(path).is_ok_and(|data| data.len() > MAX_JSON_SIZE_BYTES as u64) {
        return Err(format!("{} (it is over {} MB)", file_name, MAX_JSON_SIZE_BYTES / 1024 / 1024));
    }
    match fs::read_to_string(path) {
        Ok(contents) => Ok((file_name, contents)),
        Err(_) => Err(format!("{} (it couldn't be read)", file_name)),
    }
}

#[tauri::command]
pub async fn import_dictionaries(
    app_handle: tauri::AppHandle,
) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;

    use tauri_plugin_dialog::DialogExt;
    let pick_file = || {
        app_handle.dialog()
            .file()
            .set_title("Import Dictionaries")
            .add_filter("ZIP Archive", &["zip"])
            .blocking_pick_file()
    };

    import_for_live_page(
        &dictionary_path,
        crate::webview_diagnostics::terminations,
        || match pick_file() {
            Some(path) => Ok(Some(path.as_path().ok_or("Invalid file path")?.to_path_buf())),
            None => Ok(None),
        },
        || crate::backups::before_import(&app_handle),
    )
}

/// Imports the file `pick_file` returns, unless the page that asked died meanwhile. The dialog
/// outlives its page, and the page loaded in its place has already read the old files: its next edit
/// would save them over the import (ADR-055 addendum, 2026-12-31).
fn import_for_live_page<Turn>(
    dictionary_path: &Path,
    page_terminations: impl Fn() -> u32,
    pick_file: impl FnOnce() -> Result<Option<PathBuf>, String>,
    before_import: impl FnOnce() -> Result<Turn, String>,
) -> Result<DictionaryResponse, String> {
    let terminations_at_start = page_terminations();

    let Some(file_path) = pick_file()? else {
        return Ok(DictionaryResponse::err("Import cancelled"));
    };

    // An import can stop halfway, so a copy of today comes first, and no import without it (ADR-122).
    let _turn = match before_import() {
        Ok(turn) => turn,
        Err(error) => return Ok(DictionaryResponse::err(error)),
    };

    if page_terminations() != terminations_at_start {
        return Ok(DictionaryResponse::err(
            "Nothing was imported, since the window reloaded meanwhile. Import again.",
        ));
    }

    import_dictionaries_impl(dictionary_path, &file_path)
}

fn import_dictionaries_impl(
    dictionary_path: &Path,
    zip_file_path: &Path,
) -> Result<DictionaryResponse, String> {
    let zip_file = fs::File::open(zip_file_path).map_err(|e| sanitize_io_error(e, "import file"))?;
    let mut archive = ZipArchive::new(zip_file)
        .map_err(|_| "Failed to read ZIP archive: invalid or corrupted format".to_string())?;

    let mut file_count = 0;
    let mut errors = Vec::new();

    for i in 0..archive.len() {
        // Not `?`, which would abort the import and leave the files already written unreported.
        let file = match archive.by_index(i) {
            Ok(f) => f,
            Err(_) => {
                errors.push(format!("entry {}: failed to read ZIP entry", i));
                continue;
            }
        };
        let filename = match file.name() {
            Ok(name) => name.into_owned(),
            Err(_) => {
                errors.push(format!("entry {}: unreadable file name", i));
                continue;
            }
        };

        // `.trie.json` files are caches an older version left behind (ADR-075).
        if !filename.ends_with(".json") || filename.ends_with(".trie.json") {
            continue;
        }

        // SECURITY: an entry named "../../evil.json" would be written outside the folder.
        let base_name = filename.strip_suffix(".json").unwrap(); // safe: ends_with checked above
        if let Err(e) = validate_dictionary_id(base_name) {
            errors.push(format!("{}: {}", filename, e));
            continue;
        }

        // SECURITY: `size()` is what the archive reports, so a crafted one can understate it. This is
        // only a quick check; the `.take()` below is the limit that holds.
        if file.size() > MAX_JSON_SIZE_BYTES as u64 {
            errors.push(format!(
                "{}: file too large ({} MB, max: {} MB)",
                filename,
                file.size() / 1024 / 1024,
                MAX_JSON_SIZE_BYTES as u64 / 1024 / 1024
            ));
            continue;
        }

        let mut contents = String::new();
        if let Err(e) = file.take(MAX_JSON_SIZE_BYTES as u64 + 1).read_to_string(&mut contents) {
            errors.push(format!("{}: {}", filename, sanitize_io_error(e, "ZIP entry content")));
            continue;
        }
        if contents.len() > MAX_JSON_SIZE_BYTES {
            errors.push(format!(
                "{}: decompressed content exceeds size limit ({} MB max)",
                filename,
                MAX_JSON_SIZE_BYTES / 1024 / 1024
            ));
            continue;
        }

        match serde_json::from_str::<serde_json::Value>(&contents) {
            Ok(data) => {
                if let Err(e) = validate_dictionary_payload(&data) {
                    errors.push(format!("{}: {}", filename, e));
                    continue;
                }
                // The text as imported, not re-serialized, so the file keeps its own format.
                let output_path = dictionary_path.join(format!("{}.json", base_name));
                if let Err(e) =
                    write_atomic(&output_path, contents.as_bytes(), "dictionary file")
                {
                    errors.push(format!("{}: write error: {}", filename, e));
                    continue;
                }
                file_count += 1;
            }
            Err(_) => {
                // The serde_json error can quote the entry's content, so it stays out of the message.
                errors.push(format!("{}: invalid JSON format", filename));
            }
        }
    }

    let message = if errors.is_empty() {
        format!("Imported {} dictionaries successfully", file_count)
    } else {
        format!("Imported {} dictionaries, {} errors: {}", file_count, errors.len(), errors.join(", "))
    };

    Ok(DictionaryResponse {
        success: file_count > 0,
        data: None,
        error: if errors.is_empty() { None } else { Some(errors.join(", ")) },
        dictionaries: None,
        message: Some(message),
        quarantined: None,
    })
}

#[derive(Serialize, Deserialize)]
pub struct BatchDictionaryResult {
    dictionary_id: String,
    success: bool,
    data: Option<serde_json::Value>,
    error: Option<String>,
}

impl BatchDictionaryResult {
    fn ok(id: &str, data: serde_json::Value) -> Self {
        Self { dictionary_id: id.to_string(), success: true, data: Some(data), error: None }
    }

    fn err(id: &str, error: impl Into<String>) -> Self {
        Self { dictionary_id: id.to_string(), success: false, data: None, error: Some(error.into()) }
    }
}

#[derive(Serialize, Deserialize)]
pub struct BatchDictionaryResponse {
    results: Vec<BatchDictionaryResult>,
    total: usize,
    successful: usize,
    failed: usize,
}

#[tauri::command]
pub async fn load_dictionaries_parallel(
    app_handle: tauri::AppHandle,
    dictionary_ids: Vec<String>,
) -> Result<BatchDictionaryResponse, String> {
    let dictionary_path = get_dictionary_path(&app_handle)?;

    Ok(load_dictionaries_parallel_impl(&dictionary_path, &dictionary_ids))
}

fn load_dictionaries_parallel_impl(
    dictionary_path: &Path,
    dictionary_ids: &[String],
) -> BatchDictionaryResponse {
    let results: Vec<BatchDictionaryResult> = dictionary_ids
        .par_iter()
        .map(|dictionary_id| {
            if let Err(e) = validate_dictionary_id(dictionary_id) {
                return BatchDictionaryResult::err(dictionary_id, e);
            }

            let file_path = dictionary_path.join(format!("{}.json", dictionary_id));
            match read_dictionary_file(&file_path, dictionary_id) {
                Ok(data) => BatchDictionaryResult::ok(dictionary_id, data),
                Err(message) => BatchDictionaryResult::err(dictionary_id, message),
            }
        })
        .collect();

    let successful = results.iter().filter(|r| r.success).count();
    let failed = results.len() - successful;

    BatchDictionaryResponse {
        total: results.len(),
        successful,
        failed,
        results,
    }
}

/// The keys that hold a dictionary id are held to `dictionary_id_rules.json` (ADR-060).
fn substitute_dictionary_reference(config: &mut serde_json::Value, old: &str, new: &str) {
    if let Some(active) = config.get_mut("activeProperNouns") {
        if let Some(active_array) = active.as_array_mut() {
            for item in active_array.iter_mut() {
                if item.as_str() == Some(old) {
                    *item = serde_json::Value::String(new.to_string());
                }
            }
        }
    }
    if let Some(last_selected) = config.get_mut("lastSelectedDictionary") {
        if last_selected.as_str() == Some(old) {
            *last_selected = serde_json::Value::String(new.to_string());
        }
    }
    if let Some(default_quick_add) = config.get_mut("defaultQuickAddDictionary") {
        if default_quick_add.as_str() == Some(old) {
            *default_quick_add = serde_json::Value::String(new.to_string());
        }
    }
}

#[tauri::command]
pub async fn rename_proper_nouns_dictionary(
    app_handle: tauri::AppHandle,
    old_dictionary_id: String,
    new_dictionary_id: String,
) -> Result<DictionaryResponse, String> {
    let dictionary_path = get_or_create_dictionary_dir(&app_handle)?;
    let config_path = get_app_data_dir(&app_handle)?.join(AppFile::Config.filename());

    rename_proper_nouns_dictionary_impl(
        &dictionary_path,
        &config_path,
        &old_dictionary_id,
        &new_dictionary_id,
    )
}

struct FileMove {
    from: PathBuf,
    to: PathBuf,
    new_id: String,
}

impl FileMove {
    /// `fs::rename` overwrites its target without a word, so a target must be free. The file being
    /// moved is not in its own way: on a disk that ignores case, `f_TamTan` "exists" while
    /// `f_tamtan` does, and both paths resolve to one file.
    fn target_is_free(&self) -> bool {
        !self.to.exists()
            || matches!(
                (fs::canonicalize(&self.from), fs::canonicalize(&self.to)),
                (Ok(from), Ok(to)) if from == to
            )
    }
}

/// Makes every move and then saves the config, or none of it: after a failure the files already
/// moved are put back, and the error names any that could not be. The config comes last, so it
/// never has to be put back.
fn carry_out(
    moves: &[FileMove],
    rename: impl Fn(&Path, &Path) -> std::io::Result<()>,
    save_config: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let mut done = 0;
    let result = moves
        .iter()
        .try_for_each(|file| {
            rename(&file.from, &file.to).map_err(|e| sanitize_io_error(e, "dictionary file"))?;
            done += 1;
            Ok(())
        })
        .and_then(|()| save_config());
    let Err(error) = result else {
        return Ok(());
    };
    let stuck: Vec<&str> = moves[..done]
        .iter()
        .filter(|file| rename(&file.to, &file.from).is_err())
        .map(|file| file.new_id.as_str())
        .collect();
    Err(if stuck.is_empty() {
        format!("{error}. Nothing was renamed.")
    } else {
        format!(
            "{error}. These files could not be put back and keep their new names: {}. \
             config.json still uses the old name.",
            stuck.join(", ")
        )
    })
}

/// Renames the file, the paired `patterns-f_*` / `patterns-_*` file and every reference in
/// `config.json`. Everything is worked out and checked before a file moves, then `carry_out` does all
/// of it or none.
fn rename_proper_nouns_dictionary_impl(
    dictionary_path: &Path,
    config_path: &Path,
    old_dictionary_id: &str,
    new_dictionary_id: &str,
) -> Result<DictionaryResponse, String> {
    validate_dictionary_id(old_dictionary_id)?;
    validate_dictionary_id(new_dictionary_id)?;

    if old_dictionary_id == "properNouns" {
        return Ok(DictionaryResponse::err("Cannot rename the default 'properNouns' dictionary"));
    }

    if !old_dictionary_id.starts_with("properNouns-") || !new_dictionary_id.starts_with("properNouns-") {
        return Ok(DictionaryResponse::err("Both dictionary IDs must start with 'properNouns-'"));
    }

    let file_move = |old_id: &str, new_id: &str| FileMove {
        from: dictionary_path.join(format!("{old_id}.json")),
        to: dictionary_path.join(format!("{new_id}.json")),
        new_id: new_id.to_string(),
    };
    let names = file_move(old_dictionary_id, new_dictionary_id);
    if !names.from.exists() {
        return Ok(DictionaryResponse::err(format!("Dictionary '{}' not found", old_dictionary_id)));
    }
    if !names.target_is_free() {
        return Ok(DictionaryResponse::err(format!("Dictionary '{}' already exists", new_dictionary_id)));
    }
    let mut moves = vec![names];

    // The paired patterns file follows. Its target is checked even when there is no file to move:
    // a leftover one under the new name would become this dictionary's patterns without a word.
    if has_paired_patterns(old_dictionary_id) {
        let new_patterns_id = to_patterns_id(new_dictionary_id);
        let patterns = file_move(&to_patterns_id(old_dictionary_id), &new_patterns_id);
        if !patterns.target_is_free() {
            return Ok(DictionaryResponse::err(already_exists_message(&new_patterns_id, "Patterns")));
        }
        if patterns.from.exists() {
            moves.push(patterns);
        }
    }

    // Skipping the swap for an unreadable config would leave it naming the old id, with nothing to say
    // so. A missing config proceeds: nothing references the dictionary.
    let config_unreadable = || {
        DictionaryResponse::err("Rename refused: config.json could not be read. Fix or remove it, then retry.")
    };
    let prepared_config: Option<serde_json::Value> = match fs::read_to_string(config_path) {
        Ok(contents) => match serde_json::from_str::<serde_json::Value>(&contents) {
            Ok(mut config) => {
                substitute_dictionary_reference(&mut config, old_dictionary_id, new_dictionary_id);
                Some(config)
            }
            Err(_) => return Ok(config_unreadable()),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Ok(config_unreadable()),
    };

    carry_out(&moves, |from, to| fs::rename(from, to), || match &prepared_config {
        Some(config) => save_json_file(config_path, config).map(|_| ()),
        None => Ok(()),
    })?;

    Ok(DictionaryResponse::ok_with_message(format!("Renamed '{}' to '{}'", old_dictionary_id, new_dictionary_id)))
}

#[cfg(test)]
// Tests write their fixtures straight to a temp dir; a torn fixture fails the test, not a user.
#[allow(clippy::disallowed_methods)]
mod tests {
    use super::*;

    #[test]
    fn test_response_ok_has_success_true_and_all_none() {
        let r = DictionaryResponse::ok();
        assert!(r.success);
        assert!(r.data.is_none());
        assert!(r.error.is_none());
        assert!(r.dictionaries.is_none());
        assert!(r.message.is_none());
    }

    #[test]
    fn test_response_ok_with_data_sets_data_field() {
        let data = serde_json::json!({"key": "val"});
        let r = DictionaryResponse::ok_with_data(data.clone());
        assert!(r.success);
        assert_eq!(r.data, Some(data));
        assert!(r.error.is_none());
    }

    #[test]
    fn test_response_ok_with_dicts_sets_dictionaries_field() {
        let dicts = vec!["properNouns-A".to_string(), "properNouns-B".to_string()];
        let r = DictionaryResponse::ok_with_dicts(dicts.clone());
        assert!(r.success);
        assert_eq!(r.dictionaries, Some(dicts));
        assert!(r.data.is_none());
    }

    #[test]
    fn test_response_ok_with_message_sets_message_field() {
        let r = DictionaryResponse::ok_with_message("Exported 5 dictionaries");
        assert!(r.success);
        assert_eq!(r.message.as_deref(), Some("Exported 5 dictionaries"));
        assert!(r.error.is_none());
    }

    #[test]
    fn test_response_err_has_success_false_and_error_string() {
        let r = DictionaryResponse::err("Dictionary not found");
        assert!(!r.success);
        assert_eq!(r.error.as_deref(), Some("Dictionary not found"));
        assert!(r.data.is_none());
        assert!(r.message.is_none());
    }

    #[test]
    fn test_validate_dictionary_payload_accepts_small_flat_object() {
        let data = serde_json::json!({"你好": "xin chào"});
        assert!(validate_dictionary_payload(&data).is_ok());
    }

    #[test]
    fn test_validate_dictionary_payload_rejects_non_object() {
        let data = serde_json::json!(["not", "an", "object"]);
        let err = validate_dictionary_payload(&data).unwrap_err();
        assert!(err.contains("must be a JSON object"));
    }

    #[test]
    fn test_validate_dictionary_payload_rejects_too_many_entries() {
        let mut obj = serde_json::Map::new();
        for i in 0..(MAX_DICTIONARY_ENTRIES + 1) {
            obj.insert(format!("key{}", i), serde_json::json!("v"));
        }
        let data = serde_json::Value::Object(obj);
        let err = validate_dictionary_payload(&data).unwrap_err();
        assert!(err.contains("too large"));
    }

    #[test]
    fn test_validate_dictionary_payload_rejects_excessive_nesting() {
        let mut value = serde_json::json!("leaf");
        for _ in 0..60 {
            value = serde_json::json!({ "n": value });
        }
        let data = serde_json::json!({ "entry": value });
        let err = validate_dictionary_payload(&data).unwrap_err();
        assert!(err.contains("nesting too deep"));
    }

    fn temp_test_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dictionary_commands_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("failed to create temp test dir");
        dir
    }

    #[test]
    fn test_a_write_that_fails_halfway_leaves_no_temp_file_and_keeps_the_old_one() {
        let dir = temp_test_dir("write_fails_halfway");
        let (tmp, path) = (dir.join("a.json.tmp.1.0"), dir.join("a.json"));
        fs::write(&path, "old").unwrap();

        let result = write_then_rename(&tmp, &path, |tmp| {
            fs::write(tmp, "ne")?;
            Err(std::io::Error::other("disk full"))
        });

        assert!(result.is_err());
        assert!(!tmp.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), "old");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_app_file_filenames_are_the_ones_on_disk() {
        let filenames: Vec<&str> = AppFile::ALL.iter().map(|file| file.filename()).collect();
        assert_eq!(
            filenames,
            [
                "config.json",
                "transform-rules.json",
                "appearance.json",
                "books.json",
                "intentional-duplicates.json"
            ]
        );
    }

    #[test]
    fn test_app_file_empty_values_carry_a_shape_and_no_content() {
        assert_eq!(AppFile::TransformRules.empty_value(), serde_json::json!([]));
        for kind in [
            AppFile::Config,
            AppFile::Appearance,
            AppFile::Books,
            AppFile::IntentionalMarks,
        ] {
            assert_eq!(kind.empty_value(), serde_json::json!({}), "{}", kind.filename());
        }
    }

    #[test]
    fn test_a_failed_save_names_its_file() {
        let dir = temp_test_dir("app_file_save_failure_context");
        let missing_parent = dir.join("no-such-dir").join("appearance.json");

        let err = save_json_file(&missing_parent, &serde_json::json!({}))
            .err()
            .expect("saving into a missing directory must fail");

        assert_eq!(err, "appearance.json not found");
        assert_eq!(
            create_proper_noun_file(&dir.join("no-such-dir"), "properNouns-f_Test"),
            Err("properNouns-f_Test.json not found".to_string())
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_a_failed_read_names_its_file_and_moves_nothing() {
        let dir = temp_test_dir("app_file_read_failure");
        // Reading a folder as a file fails with an I/O error, not a missing or damaged file.
        let path = dir.join("books.json");
        fs::create_dir(&path).unwrap();

        let err = load_json_file_with_default(&path, serde_json::json!({}))
            .err()
            .expect("a failed read must be an error");

        assert_eq!(err, "Failed to access books.json");
        assert!(path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_pair_makes_both_files() {
        let dir = temp_test_dir("create_pair");

        let response = create_fiction_dictionary_pair_impl(
            &dir,
            "properNouns-f_Test",
            |path| save_json_file(path, &serde_json::json!({})).map(|_| ()),
            |_| panic!("nothing to roll back"),
        )
        .unwrap();

        assert!(response.success);
        assert_eq!(fs::read_to_string(dir.join("properNouns-f_Test.json")).unwrap(), "{}");
        assert_eq!(fs::read_to_string(dir.join("patterns-f_Test.json")).unwrap(), "{}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_pair_deletes_the_names_file_when_the_patterns_file_fails() {
        let dir = temp_test_dir("create_pair_rollback");

        let response = create_fiction_dictionary_pair_impl(
            &dir,
            "properNouns-f_Test",
            |_| Err("disk full".to_string()),
            |path| fs::remove_file(path),
        )
        .unwrap();

        assert_eq!(
            response.error.as_deref(),
            Some("Failed to create paired patterns dictionary: disk full. Rolled back.")
        );
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_pair_names_the_file_a_failed_rollback_leaves() {
        let dir = temp_test_dir("create_pair_failed_rollback");

        let response = create_fiction_dictionary_pair_impl(
            &dir,
            "properNouns-f_Test",
            |_| Err("disk full".to_string()),
            |_| Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied)),
        )
        .unwrap();

        assert_eq!(
            response.error.as_deref(),
            Some(
                "Failed to create paired patterns dictionary: disk full. \
                 properNouns-f_Test.json could not be removed and is still there."
            )
        );
        assert!(dir.join("properNouns-f_Test.json").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_app_file_load_save_round_trip_for_every_kind() {
        for kind in AppFile::ALL {
            let dir = temp_test_dir(&format!("app_file_round_trip_{}", kind.filename()));
            let path = dir.join(kind.filename());

            let loaded = load_json_file_with_default(&path, kind.empty_value()).unwrap();
            assert_eq!(loaded.data, Some(kind.empty_value()));

            let payload = serde_json::json!({ "marker": kind.filename() });
            save_json_file(&path, &payload).unwrap();
            let reloaded = load_json_file_with_default(&path, kind.empty_value()).unwrap();
            assert_eq!(reloaded.data, Some(payload));

            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn test_app_file_with_invalid_json_is_set_aside_and_defaults_are_returned() {
        for kind in AppFile::ALL {
            let dir = temp_test_dir(&format!("app_file_quarantine_{}", kind.filename()));
            let path = dir.join(kind.filename());
            fs::write(&path, "{ not json").unwrap();

            let loaded = load_json_file_with_default(&path, kind.empty_value()).unwrap();

            assert_eq!(loaded.data, Some(kind.empty_value()));
            let name = loaded.quarantined.expect("the response names the set-aside file");
            // Moved, not deleted: the unreadable bytes survive beside the path.
            assert!(!path.exists());
            assert_eq!(fs::read_to_string(dir.join(&name)).unwrap(), "{ not json");
            assert!(name.starts_with(path.file_stem().unwrap().to_str().unwrap()));
            assert!(name.contains(".corrupt-"));

            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn test_app_file_that_is_not_utf8_is_set_aside() {
        let dir = temp_test_dir("app_file_quarantine_utf8");
        let path = dir.join("books.json");
        fs::write(&path, [0xff, 0xfe, 0x00]).unwrap();

        let loaded = load_json_file_with_default(&path, serde_json::json!({})).unwrap();

        assert!(loaded.quarantined.is_some());
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_app_file_over_the_size_limit_is_set_aside() {
        let dir = temp_test_dir("app_file_quarantine_size");
        let path = dir.join("books.json");
        let file = fs::File::create(&path).unwrap();
        file.set_len(MAX_JSON_SIZE_BYTES as u64 + 1).unwrap();

        let loaded = load_json_file_with_default(&path, serde_json::json!({})).unwrap();

        assert!(loaded.quarantined.is_some());
        assert!(!path.exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_app_file_that_loads_is_never_marked_quarantined() {
        let dir = temp_test_dir("app_file_quarantine_none");
        let path = dir.join("books.json");
        fs::write(&path, "{}").unwrap();
        let loaded = load_json_file_with_default(&path, serde_json::json!({})).unwrap();
        assert!(loaded.quarantined.is_none());
        assert!(path.exists());
        let missing = load_json_file_with_default(&dir.join("absent.json"), serde_json::json!({})).unwrap();
        assert!(missing.quarantined.is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_proper_noun_file_creates_an_empty_file() {
        let dir = temp_test_dir("create_happy_path");

        let result = create_proper_noun_file(&dir, "properNouns-f_Test");

        assert!(result.is_ok());
        let contents: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(dir.join("properNouns-f_Test.json")).unwrap())
                .unwrap();
        assert_eq!(contents, serde_json::json!({}));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_proper_noun_file_errors_when_file_already_exists() {
        let dir = temp_test_dir("create_already_exists");
        fs::write(dir.join("properNouns-f_Test.json"), "{}").unwrap();

        let result = create_proper_noun_file(&dir, "properNouns-f_Test");

        assert_eq!(result, Err("Dictionary already exists".to_string()));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_proper_noun_file_leaves_config_alone() {
        // Activation is the frontend's (ADR-060).
        let dir = temp_test_dir("create_leaves_config");
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": [], "other": 1}"#).unwrap();

        create_proper_noun_file(&dir, "properNouns-f_Test").unwrap();

        assert_eq!(
            fs::read_to_string(&config_path).unwrap(),
            r#"{"activeProperNouns": [], "other": 1}"#
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_structural_patterns_creates_empty_file() {
        let dir = temp_test_dir("create_patterns_happy_path");

        let response =
            create_structural_patterns_dictionary_impl(&dir, "patterns-f_Test").unwrap();

        assert!(response.success);
        assert!(dir.join("patterns-f_Test.json").exists());
        let contents = fs::read_to_string(dir.join("patterns-f_Test.json")).unwrap();
        assert_eq!(contents.trim(), "{}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_structural_patterns_rejects_wrong_prefix() {
        let dir = temp_test_dir("create_patterns_wrong_prefix");

        let response =
            create_structural_patterns_dictionary_impl(&dir, "properNouns-f_Test").unwrap();

        assert!(!response.success);
        assert_eq!(response.error.as_deref(), Some("Dictionary ID must start with 'patterns-'"));
        assert!(!dir.join("properNouns-f_Test.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_structural_patterns_rejects_path_traversal_id() {
        let dir = temp_test_dir("create_patterns_traversal");

        let result = create_structural_patterns_dictionary_impl(&dir, "patterns-../evil");

        match result {
            Err(e) => assert_eq!(e, "Invalid dictionary ID: path separators not allowed"),
            Ok(_) => panic!("expected Err for a path-traversal dictionary ID"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_create_structural_patterns_rejects_when_file_already_exists() {
        let dir = temp_test_dir("create_patterns_already_exists");
        fs::write(dir.join("patterns-f_Test.json"), "{}").unwrap();

        let response =
            create_structural_patterns_dictionary_impl(&dir, "patterns-f_Test").unwrap();

        assert!(!response.success);
        assert_eq!(response.error.as_deref(), Some("Dictionary already exists"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_substitute_swaps_matching_entry_in_active_proper_nouns() {
        let mut config = serde_json::json!({"activeProperNouns": ["properNouns-f_Old", "properNouns-Other"]});

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(
            config["activeProperNouns"],
            serde_json::json!(["properNouns-f_New", "properNouns-Other"])
        );
    }

    #[test]
    fn test_substitute_swaps_matching_last_selected_dictionary() {
        let mut config = serde_json::json!({"lastSelectedDictionary": "properNouns-f_Old"});

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(config["lastSelectedDictionary"], serde_json::json!("properNouns-f_New"));
    }

    #[test]
    fn test_substitute_swaps_matching_default_quick_add_dictionary() {
        let mut config = serde_json::json!({"defaultQuickAddDictionary": "properNouns-f_Old"});

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(config["defaultQuickAddDictionary"], serde_json::json!("properNouns-f_New"));
    }

    #[test]
    fn test_substitute_swaps_all_three_fields_at_once() {
        let mut config = serde_json::json!({
            "activeProperNouns": ["properNouns-f_Old"],
            "lastSelectedDictionary": "properNouns-f_Old",
            "defaultQuickAddDictionary": "properNouns-f_Old"
        });

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(config["activeProperNouns"], serde_json::json!(["properNouns-f_New"]));
        assert_eq!(config["lastSelectedDictionary"], serde_json::json!("properNouns-f_New"));
        assert_eq!(config["defaultQuickAddDictionary"], serde_json::json!("properNouns-f_New"));
    }

    // `src/utils/__tests__/DictionaryIdRules.parity.test.ts` holds the TS half to this file (ADR-060).
    fn id_rules_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../../src/test/fixtures/dictionary_id_rules.json"))
            .expect("dictionary_id_rules.json is valid JSON")
    }

    #[test]
    fn test_pairing_rules_match_the_shared_fixture() {
        let fixture = id_rules_fixture();
        for row in fixture["ids"].as_array().unwrap() {
            let id = row["id"].as_str().unwrap();
            // `has_paired_patterns` is only asked about proper-nouns ids.
            if row["kind"] != "properNouns" {
                continue;
            }
            assert_eq!(
                has_paired_patterns(id),
                row["hasPairedPatterns"].as_bool().unwrap(),
                "has_paired_patterns({id:?})"
            );
            if let Some(patterns_id) = row["patternsId"].as_str() {
                assert_eq!(to_patterns_id(id), patterns_id, "to_patterns_id({id:?})");
            }
        }
    }

    /// Rust accepts every id the TS product rule accepts, and rejects the unsafe ones. It is
    /// looser than TS on purpose (it accepts `properNouns-Foo!`): tightening it would stop it
    /// listing a file already on disk.
    #[test]
    fn test_dictionary_id_safety_matches_the_shared_fixture() {
        let fixture = id_rules_fixture();
        for row in fixture["idValidity"].as_array().unwrap() {
            let id = row["id"].as_str().unwrap();
            let safe = row["safe"].as_bool().unwrap();
            assert_eq!(
                validate_dictionary_id(id).is_ok(),
                safe,
                "validate_dictionary_id({id:?})"
            );
        }
    }

    #[test]
    fn test_substitute_rewrites_exactly_the_fixtures_dictionary_reference_keys() {
        let fixture = id_rules_fixture();
        let old = "properNouns-f_Old";
        let new = "properNouns-f_New";
        let mut config = serde_json::Map::new();
        for (key, rule) in fixture["configKeys"].as_object().unwrap() {
            let value = match rule["shape"].as_str() {
                Some("array") => serde_json::json!([old]),
                _ => serde_json::json!(old),
            };
            config.insert(key.clone(), value);
        }
        let mut config = serde_json::Value::Object(config);

        substitute_dictionary_reference(&mut config, old, new);

        for (key, rule) in fixture["configKeys"].as_object().unwrap() {
            let rewritten = rule["role"] == "dictionaryReference";
            let target = if rewritten { new } else { old };
            let expected = match rule["shape"].as_str() {
                Some("array") => serde_json::json!([target]),
                _ => serde_json::json!(target),
            };
            assert_eq!(config[key], expected, "config key {key:?} (rewritten: {rewritten})");
        }
    }

    #[test]
    fn test_substitute_is_noop_when_old_not_referenced() {
        let mut config = serde_json::json!({
            "activeProperNouns": ["properNouns-Other"],
            "lastSelectedDictionary": "properNouns-Other",
            "defaultQuickAddDictionary": "properNouns-Other"
        });

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(config["activeProperNouns"], serde_json::json!(["properNouns-Other"]));
        assert_eq!(config["lastSelectedDictionary"], serde_json::json!("properNouns-Other"));
        assert_eq!(config["defaultQuickAddDictionary"], serde_json::json!("properNouns-Other"));
    }

    #[test]
    fn test_substitute_does_not_panic_when_fields_absent() {
        let mut config = serde_json::json!({});

        substitute_dictionary_reference(&mut config, "properNouns-f_Old", "properNouns-f_New");

        assert_eq!(config, serde_json::json!({}));
    }

    fn build_test_zip(path: &PathBuf, entries: &[(&str, &str)]) {
        let file = fs::File::create(path).unwrap();
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default();
        for (name, content) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    fn read_zip_entries(path: &PathBuf) -> Vec<(String, String)> {
        let file = fs::File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut out = Vec::new();
        for i in 0..archive.len() {
            let mut f = archive.by_index(i).unwrap();
            let name = f.name().unwrap().into_owned();
            let mut content = String::new();
            f.read_to_string(&mut content).unwrap();
            out.push((name, content));
        }
        out
    }

    fn deeply_nested_json(depth: usize) -> serde_json::Value {
        let mut v = serde_json::json!(null);
        for _ in 0..depth {
            v = serde_json::json!({ "n": v });
        }
        v
    }

    #[test]
    fn test_load_parallel_reads_valid_dictionaries() {
        let dir = temp_test_dir("load_parallel_valid");
        fs::write(dir.join("phrases.json"), r#"{"你好":"xin chào"}"#).unwrap();
        fs::write(dir.join("characters.json"), r#"{"你":"ban"}"#).unwrap();

        let response = load_dictionaries_parallel_impl(
            &dir,
            &["phrases".to_string(), "characters".to_string()],
        );

        assert_eq!(response.total, 2);
        assert_eq!(response.successful, 2);
        assert_eq!(response.failed, 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_reads_a_file_changed_outside_the_app() {
        // An earlier copy would be saved over the outside change by the next in-app edit (#177).
        let dir = temp_test_dir("load_parallel_outside_change");
        fs::write(dir.join("phrases.json"), r#"{"a":"old"}"#).unwrap();
        let ids = ["phrases".to_string()];

        let first = load_dictionaries_parallel_impl(&dir, &ids);
        assert_eq!(first.results[0].data, Some(serde_json::json!({"a": "old"})));

        fs::write(dir.join("phrases.json"), r#"{"a":"new"}"#).unwrap();
        let second = load_dictionaries_parallel_impl(&dir, &ids);
        assert_eq!(second.results[0].data, Some(serde_json::json!({"a": "new"})));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_rejects_path_traversal_id() {
        let dir = temp_test_dir("load_parallel_traversal");

        let response = load_dictionaries_parallel_impl(&dir, &["../evil".to_string()]);

        assert_eq!(response.failed, 1);
        assert!(!response.results[0].success);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_loads_a_missing_file_as_empty() {
        // An unread dictionary refuses every save, which would make a fresh install's dictionaries
        // (`phrases`, `patterns`, ...) impossible to add to.
        let dir = temp_test_dir("load_parallel_missing");

        let response = load_dictionaries_parallel_impl(&dir, &["phrases".to_string()]);

        assert_eq!(response.failed, 0);
        assert!(response.results[0].success);
        assert_eq!(response.results[0].data, Some(serde_json::json!({})));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_read_dictionary_file_rejects_an_oversize_file_before_reading_it() {
        let dir = temp_test_dir("load_oversize");
        let path = dir.join("phrases.json");
        // A sparse file one byte over the limit: the size guard must refuse it from metadata alone.
        fs::File::create(&path).unwrap().set_len(MAX_JSON_SIZE_BYTES as u64 + 1).unwrap();

        match read_dictionary_file(&path, "phrases") {
            Err(message) => assert!(message.contains("too large"), "{message}"),
            other => panic!("expected a refusal, got {other:?}"),
        }

        let response = load_dictionaries_parallel_impl(&dir, &["phrases".to_string()]);
        assert_eq!(response.failed, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_reports_invalid_json() {
        let dir = temp_test_dir("load_parallel_bad_json");
        fs::write(dir.join("phrases.json"), "{not valid json").unwrap();

        let response = load_dictionaries_parallel_impl(&dir, &["phrases".to_string()]);

        assert_eq!(response.failed, 1);
        assert!(response.results[0].error.as_ref().unwrap().contains("Invalid JSON"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_reports_non_object_payload() {
        let dir = temp_test_dir("load_parallel_non_object");
        fs::write(dir.join("phrases.json"), "[1,2,3]").unwrap();

        let response = load_dictionaries_parallel_impl(&dir, &["phrases".to_string()]);

        assert_eq!(response.failed, 1);
        assert!(response.results[0]
            .error
            .as_ref()
            .unwrap()
            .contains("Dictionary data must be a JSON object"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_reports_too_many_entries() {
        let dir = temp_test_dir("load_parallel_too_many_entries");
        let mut obj = serde_json::Map::new();
        for i in 0..(MAX_DICTIONARY_ENTRIES + 1) {
            obj.insert(format!("key{}", i), serde_json::json!("value"));
        }
        fs::write(
            dir.join("phrases.json"),
            serde_json::to_string(&serde_json::Value::Object(obj)).unwrap(),
        )
        .unwrap();

        let response = load_dictionaries_parallel_impl(&dir, &["phrases".to_string()]);

        assert_eq!(response.failed, 1);
        assert!(response.results[0]
            .error
            .as_ref()
            .unwrap()
            .contains("Dictionary too large"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_load_parallel_totals_reflect_mixed_success_and_failure() {
        let dir = temp_test_dir("load_parallel_mixed");
        fs::write(dir.join("phrases.json"), r#"{"a":"b"}"#).unwrap();
        fs::write(dir.join("broken.json"), "{ not json").unwrap();

        let response = load_dictionaries_parallel_impl(
            &dir,
            &["phrases".to_string(), "broken".to_string()],
        );

        assert_eq!(response.total, 2);
        assert_eq!(response.successful, 1);
        assert_eq!(response.failed, 1);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_export_writes_all_json_files_into_zip() {
        let dir = temp_test_dir("export_valid");
        fs::write(dir.join("phrases.json"), r#"{"a":"b"}"#).unwrap();
        fs::write(dir.join("characters.json"), r#"{"c":"d"}"#).unwrap();
        let zip_path = dir.join("out.zip");

        let result = export_dictionaries_impl(&dir, &zip_path);

        assert!(result.is_ok());
        let response = result.unwrap();
        assert!(response.success);
        assert!(response.message.as_ref().unwrap().contains("Exported 2 dictionaries"));

        let mut entries = read_zip_entries(&zip_path);
        entries.sort();
        assert_eq!(
            entries,
            vec![
                ("characters.json".to_string(), r#"{"c":"d"}"#.to_string()),
                ("phrases.json".to_string(), r#"{"a":"b"}"#.to_string()),
            ]
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_export_skips_non_json_files() {
        let dir = temp_test_dir("export_skips_non_json");
        fs::write(dir.join("phrases.json"), "{}").unwrap();
        fs::write(dir.join("readme.txt"), "not a dictionary").unwrap();
        let zip_path = dir.join("out.zip");

        let result = export_dictionaries_impl(&dir, &zip_path);

        assert!(result.unwrap().message.unwrap().contains("Exported 1 dictionaries"));
        let entries = read_zip_entries(&zip_path);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].0, "phrases.json");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_export_empty_directory_produces_empty_zip() {
        let dir = temp_test_dir("export_empty");
        let zip_path = dir.join("out.zip");

        let result = export_dictionaries_impl(&dir, &zip_path);

        assert!(result.unwrap().message.unwrap().contains("Exported 0 dictionaries"));
        assert_eq!(read_zip_entries(&zip_path).len(), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_export_names_each_file_it_left_out() {
        let dir = temp_test_dir("export_left_out");
        fs::write(dir.join("phrases.json"), "{}").unwrap();
        fs::write(dir.join("a-unreadable.json"), [0xff, 0xfe]).unwrap();
        fs::File::create(dir.join("b-big.json")).unwrap().set_len(MAX_JSON_SIZE_BYTES as u64 + 1).unwrap();
        fs::write(dir.join("c..name.json"), "{}").unwrap();
        let zip_path = dir.join("out.zip");

        let response = export_dictionaries_impl(&dir, &zip_path).unwrap();

        assert!(response.success);
        let left_out = "a-unreadable.json (it couldn't be read), b-big.json (it is over 10 MB), \
                        c..name.json (its name can't be used)";
        assert_eq!(response.error.as_deref(), Some(left_out));
        assert_eq!(response.message, Some(format!("Exported 1 dictionaries. Left out: {left_out}.")));
        assert_eq!(read_zip_entries(&zip_path), vec![("phrases.json".to_string(), "{}".to_string())]);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_a_failed_export_keeps_the_file_it_would_replace() {
        let dir = temp_test_dir("export_keeps_old");
        let zip_path = dir.join("out.zip");
        fs::write(&zip_path, "an older export").unwrap();

        assert!(export_dictionaries_impl(&dir.join("missing"), &zip_path).is_err());
        assert_eq!(fs::read_to_string(&zip_path).unwrap(), "an older export");

        fs::write(dir.join("only.json"), [0xff]).unwrap();
        let response = export_dictionaries_impl(&dir, &zip_path).unwrap();
        assert!(!response.success);
        assert!(response.error.unwrap().contains("only.json"));
        assert_eq!(fs::read_to_string(&zip_path).unwrap(), "an older export");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_export_errors_when_dictionary_dir_missing() {
        let dir = temp_test_dir("export_missing_dir");
        fs::remove_dir_all(&dir).unwrap();
        let zip_path = std::env::temp_dir().join(format!("export_missing_dir_out_{}.zip", std::process::id()));

        let result = export_dictionaries_impl(&dir, &zip_path);

        assert!(result.is_err());

        let _ = fs::remove_file(&zip_path);
    }

    #[test]
    fn test_import_extracts_valid_entries_and_writes_files() {
        let dir = temp_test_dir("import_valid");
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("phrases.json", r#"{"a":"b"}"#)]);

        let result = import_dictionaries_impl(&dir, &zip_path);

        assert!(result.is_ok());
        let response = result.unwrap();
        assert!(response.success);
        assert!(response.message.as_ref().unwrap().contains("Imported 1 dictionaries successfully"));
        assert_eq!(fs::read_to_string(dir.join("phrases.json")).unwrap(), r#"{"a":"b"}"#);

        let _ = fs::remove_dir_all(&dir);
    }

    /// What `phrases.json` holds after importing `{"new":"b"}` over `{"old":"a"}`, when the page
    /// dies the given number of times while the dialog is open and while the backup is made.
    fn phrases_after_import(test: &str, deaths_in_dialog: u32, deaths_in_backup: u32) -> String {
        let dir = temp_test_dir(test);
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("phrases.json", r#"{"new":"b"}"#)]);
        fs::write(dir.join("phrases.json"), r#"{"old":"a"}"#).unwrap();
        // Not 0: a page that died earlier in the run must not stop later imports.
        let terminations = std::cell::Cell::new(3);

        let response = import_for_live_page(
            &dir,
            || terminations.get(),
            || {
                terminations.set(terminations.get() + deaths_in_dialog);
                Ok(Some(zip_path.clone()))
            },
            || {
                terminations.set(terminations.get() + deaths_in_backup);
                Ok(())
            },
        )
        .unwrap();

        let phrases = fs::read_to_string(dir.join("phrases.json")).unwrap();
        assert_eq!(response.success, phrases.contains("new"));
        let _ = fs::remove_dir_all(&dir);
        phrases
    }

    #[test]
    fn test_import_writes_nothing_when_its_page_died_in_the_dialog() {
        assert_eq!(phrases_after_import("import_dead_dialog", 1, 0), r#"{"old":"a"}"#);
    }

    #[test]
    fn test_import_writes_nothing_when_its_page_died_during_the_backup() {
        assert_eq!(phrases_after_import("import_dead_backup", 0, 1), r#"{"old":"a"}"#);
    }

    #[test]
    fn test_import_runs_when_its_page_is_still_there() {
        assert_eq!(phrases_after_import("import_live_page", 0, 0), r#"{"new":"b"}"#);
    }

    #[test]
    fn test_import_skips_trie_json_cache_files() {
        let dir = temp_test_dir("import_skips_trie");
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("phrases.trie.json", "{}")]);

        let result = import_dictionaries_impl(&dir, &zip_path);

        assert!(!result.unwrap().success, "an all-skipped import has file_count=0 -> success=false");
        assert!(!dir.join("phrases.trie.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_import_rejects_path_traversal_entry_name() {
        let dir = temp_test_dir("import_traversal");
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("../evil.json", "{}")]);

        let result = import_dictionaries_impl(&dir, &zip_path);

        let response = result.unwrap();
        assert!(!response.success);
        assert!(!dir.parent().unwrap().join("evil.json").exists(), "must not escape dictionary_path");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_import_accumulates_error_for_invalid_json_entry() {
        let dir = temp_test_dir("import_bad_json");
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("phrases.json", "{not valid")]);

        let result = import_dictionaries_impl(&dir, &zip_path);

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("invalid JSON format"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_import_accumulates_error_for_non_object_payload() {
        let dir = temp_test_dir("import_non_object");
        let zip_path = dir.join("in.zip");
        build_test_zip(&zip_path, &[("phrases.json", "[1,2,3]")]);

        let result = import_dictionaries_impl(&dir, &zip_path);

        let response = result.unwrap();
        assert!(!response.success);
        assert!(!dir.join("phrases.json").exists(), "invalid payload must not be written to disk");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_import_mixed_batch_reports_partial_success() {
        let dir = temp_test_dir("import_mixed");
        let zip_path = dir.join("in.zip");
        build_test_zip(
            &zip_path,
            &[("phrases.json", r#"{"a":"b"}"#), ("characters.json", "{not valid")],
        );

        let result = import_dictionaries_impl(&dir, &zip_path);

        let response = result.unwrap();
        assert!(response.success, "success=true whenever at least one entry imports");
        assert!(response.message.as_ref().unwrap().contains("1 dictionaries, 1 errors"));
        assert!(dir.join("phrases.json").exists());
        assert!(!dir.join("characters.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_import_corrupted_zip_returns_error() {
        let dir = temp_test_dir("import_corrupt_zip");
        let zip_path = dir.join("in.zip");
        fs::write(&zip_path, b"this is not a zip file").unwrap();

        let result = import_dictionaries_impl(&dir, &zip_path);

        assert!(result.is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_happy_path_moves_file_and_updates_config() {
        let dir = temp_test_dir("rename_happy_path");
        fs::write(dir.join("properNouns-Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        fs::write(
            &config_path,
            r#"{"activeProperNouns": ["properNouns-Old"], "lastSelectedDictionary": "properNouns-Old", "defaultQuickAddDictionary": "properNouns-Old"}"#,
        )
        .unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        );

        assert!(result.is_ok());
        let response = result.unwrap();
        assert!(response.success);
        assert!(!dir.join("properNouns-Old.json").exists());
        assert!(dir.join("properNouns-New.json").exists());
        let config: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(config["activeProperNouns"], serde_json::json!(["properNouns-New"]));
        assert_eq!(config["lastSelectedDictionary"], serde_json::json!("properNouns-New"));
        assert_eq!(config["defaultQuickAddDictionary"], serde_json::json!("properNouns-New"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_cascades_to_paired_fiction_patterns_dict() {
        let dir = temp_test_dir("rename_fiction_cascade");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();
        fs::write(dir.join("patterns-f_Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-f_Old"]}"#).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-f_Old",
            "properNouns-f_New",
        );

        assert!(result.unwrap().success);
        assert!(dir.join("properNouns-f_New.json").exists());
        assert!(dir.join("patterns-f_New.json").exists(), "paired patterns dict must cascade");
        assert!(!dir.join("patterns-f_Old.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_cascades_to_paired_generic_patterns_dict() {
        let dir = temp_test_dir("rename_generic_cascade");
        fs::write(dir.join("properNouns-_Old.json"), "{}").unwrap();
        fs::write(dir.join("patterns-_Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-_Old"]}"#).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-_Old",
            "properNouns-_New",
        );

        assert!(result.unwrap().success);
        assert!(dir.join("properNouns-_New.json").exists());
        assert!(dir.join("patterns-_New.json").exists(), "paired patterns dict must cascade");
        assert!(!dir.join("patterns-_Old.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_across_tiers_moves_the_pair_and_config() {
        // Promote (fiction -> generic) is a rename across tiers: the patterns half follows
        // the new id's tier, and config names the new id.
        let dir = temp_test_dir("rename_across_tiers");
        fs::write(dir.join("properNouns-f_X.json"), "{}").unwrap();
        fs::write(dir.join("patterns-f_X.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-f_X"]}"#).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-f_X",
            "properNouns-_X",
        );

        assert!(result.unwrap().success);
        assert!(dir.join("properNouns-_X.json").exists());
        assert!(dir.join("patterns-_X.json").exists());
        assert!(!dir.join("patterns-f_X.json").exists());
        let config: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(config["activeProperNouns"], serde_json::json!(["properNouns-_X"]));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_has_paired_patterns_covers_fiction_and_generic_only() {
        assert!(has_paired_patterns("properNouns-f_X"));
        assert!(has_paired_patterns("properNouns-_X"));
        assert!(!has_paired_patterns("properNouns-X"));
        assert!(!has_paired_patterns("properNouns"));
    }

    #[test]
    fn test_rename_cascade_does_not_overwrite_existing_patterns_target() {
        let dir = temp_test_dir("rename_cascade_collision_no_overwrite");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();
        fs::write(dir.join("patterns-f_Old.json"), r#"{"marker":"old"}"#).unwrap();
        fs::write(dir.join("patterns-f_New.json"), r#"{"marker":"preexisting"}"#).unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-f_Old"]}"#).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-f_Old",
            "properNouns-f_New",
        );

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("Patterns dictionary 'patterns-f_New' already exists"));
        let preserved = fs::read_to_string(dir.join("patterns-f_New.json")).unwrap();
        assert!(preserved.contains("preexisting"), "pre-existing patterns target must not be overwritten");
        assert!(
            dir.join("patterns-f_Old.json").exists(),
            "patterns-f_Old.json must not be renamed away when its target collides"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_rejects_default_proper_nouns_dictionary() {
        let dir = temp_test_dir("rename_rejects_default");
        let config_path = dir.join("config.json");

        let result =
            rename_proper_nouns_dictionary_impl(&dir, &config_path, "properNouns", "properNouns-New");

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("Cannot rename the default"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_rejects_ids_not_starting_with_proper_nouns_dash() {
        let dir = temp_test_dir("rename_rejects_prefix");
        let config_path = dir.join("config.json");

        let result =
            rename_proper_nouns_dictionary_impl(&dir, &config_path, "properNouns-Old", "phrases");

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("must start with 'properNouns-'"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_errors_when_old_file_not_found() {
        let dir = temp_test_dir("rename_old_missing");
        let config_path = dir.join("config.json");

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        );

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("not found"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_errors_when_new_file_already_exists() {
        let dir = temp_test_dir("rename_new_exists");
        fs::write(dir.join("properNouns-Old.json"), "{}").unwrap();
        fs::write(dir.join("properNouns-New.json"), "{}").unwrap();
        let config_path = dir.join("config.json");

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        );

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("already exists"));
        assert!(dir.join("properNouns-Old.json").exists(), "old file must be untouched");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_rolls_back_file_when_config_save_fails() {
        let dir = temp_test_dir("rename_rollback_config_failure");
        fs::write(dir.join("properNouns-Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        // Over 50 levels deep, so `save_json_file` refuses it after the file has moved.
        fs::write(&config_path, serde_json::to_string(&deeply_nested_json(60)).unwrap()).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        );

        assert!(result.is_err(), "config save failure propagates as Err, not a DictionaryResponse::err");
        assert!(
            dir.join("properNouns-Old.json").exists(),
            "file rename must be rolled back when config save fails"
        );
        assert!(!dir.join("properNouns-New.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_refuses_and_moves_nothing_when_config_is_unreadable() {
        let dir = temp_test_dir("rename_unreadable_config");
        fs::write(dir.join("properNouns-Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, "{ not json").unwrap();

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        )
        .unwrap();

        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("config.json could not be read"));
        assert!(dir.join("properNouns-Old.json").exists());
        assert!(!dir.join("properNouns-New.json").exists());
        assert_eq!(fs::read_to_string(&config_path).unwrap(), "{ not json");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_proceeds_when_config_is_missing() {
        let dir = temp_test_dir("rename_missing_config");
        fs::write(dir.join("properNouns-Old.json"), "{}").unwrap();
        let config_path = dir.join("config.json");

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-Old",
            "properNouns-New",
        )
        .unwrap();

        assert!(response.success);
        assert!(dir.join("properNouns-New.json").exists());
        assert!(!config_path.exists(), "a missing config must not be created by a rename");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_moves_nothing_when_the_patterns_target_is_taken() {
        let dir = temp_test_dir("rename_rollback_cascade_collision");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();
        fs::write(dir.join("patterns-f_Old.json"), "{}").unwrap();
        fs::create_dir(dir.join("patterns-f_New.json")).unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-f_Old"]}"#).unwrap();

        let result = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-f_Old",
            "properNouns-f_New",
        );

        let response = result.unwrap();
        assert!(!response.success);
        assert!(response.error.as_ref().unwrap().contains("Patterns dictionary 'patterns-f_New' already exists"));
        assert!(
            dir.join("properNouns-f_Old.json").exists(),
            "the names file must not move when the patterns target is taken"
        );
        assert!(!dir.join("properNouns-f_New.json").exists());
        let config: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&config_path).unwrap()).unwrap();
        assert_eq!(
            config["activeProperNouns"],
            serde_json::json!(["properNouns-f_Old"]),
            "the config must not change either"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_can_change_only_the_capitals_of_a_pair() {
        let dir = temp_test_dir("rename_capitals");
        fs::write(dir.join("properNouns-f_tamtan.json"), r#"{"marker":"names"}"#).unwrap();
        fs::write(dir.join("patterns-f_tamtan.json"), r#"{"marker":"patterns"}"#).unwrap();
        let config_path = dir.join("config.json");
        fs::write(&config_path, r#"{"activeProperNouns": ["properNouns-f_tamtan"]}"#).unwrap();

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &config_path,
            "properNouns-f_tamtan",
            "properNouns-f_TamTan",
        )
        .unwrap();

        assert!(response.success, "{:?}", response.error);
        // The listing shows the real capitals; opening a path would accept either.
        let mut names: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["config.json", "patterns-f_TamTan.json", "properNouns-f_TamTan.json"]);
        assert!(fs::read_to_string(dir.join("patterns-f_TamTan.json")).unwrap().contains("patterns"));
        assert!(fs::read_to_string(&config_path).unwrap().contains("properNouns-f_TamTan"));

        let _ = fs::remove_dir_all(&dir);
    }

    // Only a disk that ignores case has this clash, and CI's does not.
    #[cfg(target_os = "macos")]
    #[test]
    fn test_rename_refuses_another_dictionary_that_differs_in_capitals() {
        let dir = temp_test_dir("rename_capitals_of_another");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();
        fs::write(dir.join("properNouns-f_TamTan.json"), r#"{"marker":"other"}"#).unwrap();

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &dir.join("config.json"),
            "properNouns-f_Old",
            "properNouns-f_tamtan",
        )
        .unwrap();

        assert!(response.error.unwrap().contains("already exists"));
        assert!(fs::read_to_string(dir.join("properNouns-f_TamTan.json")).unwrap().contains("other"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_refuses_a_leftover_patterns_file_it_would_take_over() {
        let dir = temp_test_dir("rename_leftover_patterns");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();
        fs::write(dir.join("patterns-f_New.json"), "{}").unwrap();

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &dir.join("config.json"),
            "properNouns-f_Old",
            "properNouns-f_New",
        )
        .unwrap();

        assert!(response.error.unwrap().contains("Patterns dictionary 'patterns-f_New' already exists"));
        assert!(dir.join("properNouns-f_Old.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_rename_moves_a_names_file_that_has_no_patterns_file() {
        let dir = temp_test_dir("rename_without_patterns");
        fs::write(dir.join("properNouns-f_Old.json"), "{}").unwrap();

        let response = rename_proper_nouns_dictionary_impl(
            &dir,
            &dir.join("config.json"),
            "properNouns-f_Old",
            "properNouns-f_New",
        )
        .unwrap();

        assert!(response.success);
        assert!(dir.join("properNouns-f_New.json").exists());
        assert!(!dir.join("patterns-f_New.json").exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_a_failed_move_puts_the_files_back_and_names_the_ones_it_cannot() {
        let dir = temp_test_dir("rename_failed_move");
        let file = |id: &str| dir.join(format!("{id}.json"));
        fs::write(file("properNouns-f_Old"), "{}").unwrap();
        fs::write(file("patterns-f_Old"), "{}").unwrap();
        let file_move = |old: &str, new: &str| FileMove {
            from: file(old),
            to: file(new),
            new_id: new.to_string(),
        };
        let moves = [
            file_move("properNouns-f_Old", "properNouns-f_New"),
            file_move("patterns-f_Old", "patterns-f_New"),
        ];
        let denied = || Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        let second_fails = |from: &Path, to: &Path| {
            if to == file("patterns-f_New") { denied() } else { fs::rename(from, to) }
        };
        let config_untouched = || panic!("the config must not be saved after a failed move");

        let error = carry_out(&moves, second_fails, config_untouched).unwrap_err();
        assert_eq!(error, "Permission denied accessing dictionary file. Nothing was renamed.");
        assert!(file("properNouns-f_Old").exists() && !file("properNouns-f_New").exists());

        let undo_fails_too = |from: &Path, to: &Path| {
            if to == file("properNouns-f_Old") { denied() } else { second_fails(from, to) }
        };
        let error = carry_out(&moves, undo_fails_too, config_untouched).unwrap_err();
        assert!(error.contains("keep their new names: properNouns-f_New."), "{error}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_dictionaries_with_prefix_excludes_trie_json_cache_files() {
        let dir = temp_test_dir("list_prefix_trie_json");
        fs::write(dir.join("properNouns.json"), "{}").unwrap();
        fs::write(dir.join("properNouns.trie.json"), "{}").unwrap();

        let result = list_dictionaries_with_prefix(&dir, "properNouns").unwrap();

        assert_eq!(result, vec!["properNouns".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_dictionaries_with_prefix_silently_drops_invalid_id() {
        let dir = temp_test_dir("list_prefix_invalid_id");
        // The prefix and extension match, but `validate_dictionary_id` refuses the "..".
        fs::write(dir.join("properNouns..evil.json"), "{}").unwrap();
        fs::write(dir.join("properNouns-Valid.json"), "{}").unwrap();

        let result = list_dictionaries_with_prefix(&dir, "properNouns").unwrap();

        assert_eq!(result, vec!["properNouns-Valid".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_dictionaries_with_prefix_empty_dir_returns_empty_vec() {
        let dir = temp_test_dir("list_prefix_empty");

        let result = list_dictionaries_with_prefix(&dir, "properNouns").unwrap();

        assert!(result.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_dictionaries_with_prefix_ignores_non_matching_and_non_json_files() {
        let dir = temp_test_dir("list_prefix_mixed");
        fs::write(dir.join("properNouns-MyNovel.json"), "{}").unwrap();
        fs::write(dir.join("patterns-MyNovel.json"), "{}").unwrap();
        fs::write(dir.join("properNouns-MyNovel.txt"), "{}").unwrap();
        fs::write(dir.join("README.md"), "notes").unwrap();

        let result = list_dictionaries_with_prefix(&dir, "properNouns").unwrap();

        assert_eq!(result, vec!["properNouns-MyNovel".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_dictionaries_with_prefix_propagates_read_dir_error() {
        let missing_dir = std::env::temp_dir().join("dictionary_commands_test_does_not_exist_12345");
        let _ = fs::remove_dir_all(&missing_dir);

        let result = list_dictionaries_with_prefix(&missing_dir, "properNouns");

        assert!(result.is_err());
    }

    #[test]
    fn test_list_proper_nouns_dictionaries_impl_uses_proper_nouns_prefix() {
        let dir = temp_test_dir("list_proper_nouns_impl_smoke");
        fs::write(dir.join("properNouns-MyNovel.json"), "{}").unwrap();
        fs::write(dir.join("patterns-MyNovel.json"), "{}").unwrap();

        let result = list_proper_nouns_dictionaries_impl(&dir).unwrap();

        assert_eq!(result, vec!["properNouns-MyNovel".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_list_fiction_pattern_dictionaries_impl_uses_patterns_dash_prefix() {
        let dir = temp_test_dir("list_fiction_pattern_impl_smoke");
        fs::write(dir.join("properNouns-MyNovel.json"), "{}").unwrap();
        fs::write(dir.join("patterns-MyNovel.json"), "{}").unwrap();

        let result = list_fiction_pattern_dictionaries_impl(&dir).unwrap();

        assert_eq!(result, vec!["patterns-MyNovel".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }
}
