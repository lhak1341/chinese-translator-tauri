//! Dated copies of the dictionaries and the app's own files (#150, ADR-122; GLOSSARY.md "Backup").
//!
//! A copy is one ZIP: `dictionaries/<id>.json`, `app/<file>.json` and a manifest. The main folder is
//! beside the app's data folder, so it outlives it; the user can choose a second one, and each copy
//! is written there too.
//!
//! What a file here is and whether it may be deleted is read from its name alone (`CopyName`): the
//! main folder also holds what `scripts/edit-app-json.py` saved, which is never touched.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::io::{Cursor, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use chrono::{Datelike, Duration, Local, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::book_loader::fnv1a64;
use crate::dictionary_commands::{
    get_app_data_dir, sanitize_io_error, validate_dictionary_id, validate_dictionary_payload,
    write_atomic, AppFile, DictionaryResponse, MAX_JSON_SIZE_BYTES,
};
use crate::word_counts::read_json;

/// The app file whose change calls for a new copy, as a dictionary's does. `books.json` changes
/// whenever the user reads (ADR-122); the others do not count either.
const RULES: AppFile = AppFile::TransformRules;
const MANIFEST: &str = "backup/manifest.json";
const TIME_FORMAT: &str = "%Y-%m-%dT%H-%M-%S";

const KEEP_DAYS: usize = 14;
const KEEP_WEEKS: usize = 8;
const KEEP_MONTHS: usize = 12;
const KEEP_SAFETY: usize = 5;

/// One copy, import or restore at a time. A page reload leaves the old command running, so the
/// frontend's queue alone does not order them.
static TURN: Mutex<()> = Mutex::new(());

fn turn() -> MutexGuard<'static, ()> {
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    Daily,
    Manual,
    BeforeImport,
    BeforeRestore,
}

impl Reason {
    const ALL: [Reason; 4] =
        [Reason::Daily, Reason::Manual, Reason::BeforeImport, Reason::BeforeRestore];

    fn tag(self) -> &'static str {
        match self {
            Reason::Daily => "daily",
            Reason::Manual => "manual",
            Reason::BeforeImport => "before-import",
            Reason::BeforeRestore => "before-restore",
        }
    }

    fn is_safety(self) -> bool {
        matches!(self, Reason::BeforeImport | Reason::BeforeRestore)
    }
}

/// A copy as its file name tells it: `backup-2026-12-24T16-20-05-daily.zip`, with `-damaged` before
/// the extension when the app could not read a file in it.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CopyName {
    at: NaiveDateTime,
    reason: Reason,
    damaged: bool,
}

impl CopyName {
    fn parse(name: &str) -> Option<Self> {
        let rest = name.strip_prefix("backup-")?.strip_suffix(".zip")?;
        let (rest, damaged) = match rest.strip_suffix("-damaged") {
            Some(rest) => (rest, true),
            None => (rest, false),
        };
        let reason = Reason::ALL.into_iter().find(|reason| {
            rest.strip_suffix(reason.tag()).is_some_and(|head| head.ends_with('-'))
        })?;
        let time = rest.strip_suffix(reason.tag())?.strip_suffix('-')?;
        let at = NaiveDateTime::parse_from_str(time, TIME_FORMAT).ok()?;
        let copy = CopyName { at, reason, damaged };
        // Only the exact name the app would give.
        (copy.file_name() == name).then_some(copy)
    }

    fn file_name(&self) -> String {
        format!(
            "backup-{}-{}{}.zip",
            self.at.format(TIME_FORMAT),
            self.reason.tag(),
            if self.damaged { "-damaged" } else { "" }
        )
    }
}

/// The copies in `folder`, newest first. A folder that does not exist holds none.
fn copies_in(folder: &Path) -> Result<Vec<CopyName>, String> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(sanitize_io_error(e, "backup folder")),
    };
    let mut copies: Vec<CopyName> = entries
        .filter_map(|entry| CopyName::parse(entry.ok()?.file_name().to_str()?))
        .collect();
    copies.sort_by_key(|copy| std::cmp::Reverse(copy.at));
    Ok(copies)
}

/// The copies of `newest_first` to keep (ADR-122). A period's copy is its newest without damage, or
/// its newest when all are damaged. Every daily or manual copy of the newest day stays, or one made
/// right after a mistake would delete that morning's. Copies made before an import are counted apart,
/// or a series of restores would push them out. Periods without a copy do not count, so a year away
/// from the app costs nothing.
fn kept(newest_first: &[CopyName]) -> HashSet<String> {
    let (safety, regular): (Vec<&CopyName>, Vec<&CopyName>) =
        newest_first.iter().partition(|copy| copy.reason.is_safety());
    let mut keep = HashSet::new();
    for reason in Reason::ALL.into_iter().filter(|reason| reason.is_safety()) {
        let made_before = safety.iter().filter(|copy| copy.reason == reason);
        keep.extend(made_before.take(KEEP_SAFETY).map(|copy| copy.file_name()));
    }
    if let Some(newest) = regular.first() {
        let same_day = regular.iter().take_while(|copy| copy.at.date() == newest.at.date());
        keep.extend(same_day.map(|copy| copy.file_name()));
    }

    type Period = (i32, u32);
    type PeriodOf = fn(&NaiveDateTime) -> Period;
    let day = |at: &NaiveDateTime| -> Period { (at.year(), at.ordinal()) };
    let week = |at: &NaiveDateTime| -> Period { (at.iso_week().year(), at.iso_week().week()) };
    let month = |at: &NaiveDateTime| -> Period { (at.year(), at.month()) };
    let tiers: [(PeriodOf, usize); 3] =
        [(day, KEEP_DAYS), (week, KEEP_WEEKS), (month, KEEP_MONTHS)];
    for (period_of, count) in tiers {
        let mut periods: Vec<(Period, &CopyName)> = Vec::new();
        for copy in &regular {
            let period = period_of(&copy.at);
            match periods.last_mut() {
                Some((last, best)) if *last == period => {
                    if best.damaged && !copy.damaged {
                        *best = copy;
                    }
                }
                _ => periods.push((period, copy)),
            }
        }
        keep.extend(periods.iter().take(count).map(|(_, copy)| copy.file_name()));
    }
    keep
}

/// Deletes what `kept` does not keep, except `in_use`. What goes wrong is only logged, and left for the
/// next time: the new copy is already written, and an import or a restore needs nothing more (ADR-122).
fn prune(folder: &Path, in_use: Option<&str>) {
    let copies = match copies_in(folder) {
        Ok(copies) => copies,
        Err(error) => {
            eprintln!("Could not clean up the old backups: {error}");
            return;
        }
    };
    let mut keep = kept(&copies);
    keep.extend(in_use.map(str::to_string));
    for name in copies.iter().map(CopyName::file_name).filter(|name| !keep.contains(name)) {
        if let Err(error) = fs::remove_file(folder.join(&name)) {
            eprintln!("Could not delete the old backup {name}: {error}");
        }
    }
}

struct Folders {
    app_data: PathBuf,
    /// Beside the data folder, not in it.
    main: PathBuf,
    /// `backupFolder` of `config.json`; `None` until the user chooses one.
    second: Option<PathBuf>,
}

impl Folders {
    fn new(app_data: PathBuf) -> Result<Self, String> {
        let mut main = app_data.clone().into_os_string();
        main.push(".backups");
        let chosen = read_json(&app_data, AppFile::Config)
            // A damaged settings file is copied like any other; it only cannot name a folder.
            .ok()
            .and_then(|config| config.get("backupFolder")?.as_str().map(str::to_string))
            .filter(|path| !path.trim().is_empty());
        Ok(Folders { app_data, main: main.into(), second: chosen.map(PathBuf::from) })
    }

    fn of_app(app_handle: &tauri::AppHandle) -> Result<Self, String> {
        Self::new(get_app_data_dir(app_handle)?)
    }

    fn dictionaries(&self) -> PathBuf {
        self.app_data.join("dictionaries")
    }

    /// The copy called `name`, from the main folder if it is there.
    fn find(&self, name: &str) -> Result<PathBuf, String> {
        // SECURITY: a name the app gives has no separator, so it cannot leave the folder.
        CopyName::parse(name).ok_or_else(|| "Not a backup".to_string())?;
        [Some(&self.main), self.second.as_ref()]
            .into_iter()
            .flatten()
            .map(|folder| folder.join(name))
            .find(|path| path.is_file())
            .ok_or_else(|| "The backup is no longer there".to_string())
    }
}

/// A file to copy. `bytes` is `None` when it could not even be read.
struct Source {
    /// Its name without the folder and `.json`: a dictionary's id.
    id: String,
    is_dictionary: bool,
    bytes: Option<Vec<u8>>,
    damaged: bool,
}

/// A dictionary's entries, or `None` when the app could not read them either.
fn parse_dictionary(bytes: &[u8]) -> Option<Value> {
    if bytes.len() > MAX_JSON_SIZE_BYTES {
        return None;
    }
    let data = serde_json::from_slice(bytes).ok()?;
    validate_dictionary_payload(&data).ok()?;
    Some(data)
}

fn dictionary_ids(folder: &Path) -> Result<BTreeSet<String>, String> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(e) => return Err(sanitize_io_error(e, "dictionary directory")),
    };
    let mut ids = BTreeSet::new();
    for entry in entries {
        let entry = entry.map_err(|e| sanitize_io_error(e, "dictionary directory"))?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.ends_with(".trie.json")) else {
            continue;
        };
        if let Some(id) = name.strip_suffix(".json") {
            if validate_dictionary_id(id).is_ok() {
                ids.insert(id.to_string());
            }
        }
    }
    Ok(ids)
}

fn read_sources(folders: &Folders) -> Result<Vec<Source>, String> {
    let mut sources = Vec::new();
    for id in dictionary_ids(&folders.dictionaries())? {
        let bytes = fs::read(folders.dictionaries().join(format!("{id}.json"))).ok();
        let damaged = bytes.as_deref().and_then(parse_dictionary).is_none();
        sources.push(Source { id, is_dictionary: true, bytes, damaged });
    }
    // Every App File; word counts and the book index are rebuilt, so they stay out.
    for name in AppFile::ALL.iter().map(|file| file.filename()) {
        let bytes = match fs::read(folders.app_data.join(name)) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(_) => None,
        };
        let parsed = bytes.as_deref().map(serde_json::from_slice::<Value>);
        let damaged = !matches!(parsed, Some(Ok(_)));
        let id = name.trim_end_matches(".json").to_string();
        sources.push(Source { id, is_dictionary: false, bytes, damaged });
    }
    Ok(sources)
}

/// What a copy is compared by: the dictionaries and the rules (see `RULES`).
fn fingerprint(sources: &[Source]) -> String {
    let rules = RULES.filename().trim_end_matches(".json");
    let lines: Vec<String> = sources
        .iter()
        .filter(|source| source.is_dictionary || source.id == rules)
        .map(|source| match &source.bytes {
            Some(bytes) => format!("{}:{:016x}", source.id, fnv1a64(bytes)),
            None => format!("{}:unread", source.id),
        })
        .collect();
    format!("{:016x}", fnv1a64(lines.join("\n").as_bytes()))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u32,
    fingerprint: String,
    /// Ids of the files that were damaged when copied. One that could not be read at all has no
    /// entry in the ZIP, so this is the only sign that it existed.
    damaged: Vec<String>,
}

fn zip_of(sources: &[Source], manifest: &Manifest) -> Result<Vec<u8>, String> {
    let failed = || "Failed to write the backup".to_string();
    let options =
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let mut add = |name: String, bytes: &[u8]| -> Result<(), String> {
        zip.start_file(name, options).map_err(|_| failed())?;
        zip.write_all(bytes).map_err(|_| failed())
    };
    add(MANIFEST.to_string(), &serde_json::to_vec(manifest).map_err(|_| failed())?)?;
    for source in sources {
        if let Some(bytes) = &source.bytes {
            let folder = if source.is_dictionary { "dictionaries" } else { "app" };
            add(format!("{folder}/{}.json", source.id), bytes)?;
        }
    }
    Ok(zip.finish().map_err(|_| failed())?.into_inner())
}

fn open_zip(path: &Path) -> Result<ZipArchive<Cursor<Vec<u8>>>, String> {
    let bytes = fs::read(path).map_err(|e| sanitize_io_error(e, "backup"))?;
    ZipArchive::new(Cursor::new(bytes)).map_err(|_| "The backup is damaged".to_string())
}

/// One file of a copy, never more than the size limit whatever the ZIP says its size is.
fn read_entry(zip: &mut ZipArchive<Cursor<Vec<u8>>>, name: &str) -> Option<Vec<u8>> {
    let mut bytes = Vec::new();
    zip.by_name(name).ok()?.take(MAX_JSON_SIZE_BYTES as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= MAX_JSON_SIZE_BYTES).then_some(bytes)
}

fn read_manifest(zip: &mut ZipArchive<Cursor<Vec<u8>>>) -> Result<Manifest, String> {
    read_entry(zip, MANIFEST)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(|| "The backup is damaged".to_string())
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupReport {
    /// The new copy; `None` when nothing changed since the last one, or there is nothing to copy.
    made: Option<String>,
    /// Ids of the files the app could not read.
    damaged: Vec<String>,
    /// Why the second folder has no copy.
    second_folder_error: Option<String>,
}

/// Makes a copy, writes it to the second folder too, and deletes the ones not kept any more. A daily
/// one is made only if a dictionary or the rules changed since the last daily or manual one; even
/// without a new copy, the second folder gets the newest if it lacks it. `in_use` is the copy a
/// restore is reading, never deleted: the user may restore one dictionary after another from it.
fn back_up(
    folders: &Folders,
    reason: Reason,
    in_use: Option<&str>,
    now: NaiveDateTime,
) -> Result<BackupReport, String> {
    let sources = read_sources(folders)?;
    // An empty copy would only push good ones out.
    if !sources.iter().any(|source| source.is_dictionary) {
        return Ok(BackupReport::default());
    }
    let damaged: Vec<String> =
        sources.iter().filter(|source| source.damaged).map(|source| source.id.clone()).collect();
    let manifest =
        Manifest { version: 1, fingerprint: fingerprint(&sources), damaged: damaged.clone() };

    let existing = copies_in(&folders.main)?;
    let last = existing.iter().find(|copy| !copy.reason.is_safety()).map(CopyName::file_name);
    let is_unchanged = || {
        let path = folders.main.join(last.as_ref()?);
        let last = read_manifest(&mut open_zip(&path).ok()?).ok()?;
        Some(last.fingerprint == manifest.fingerprint)
    };
    let mut report = BackupReport { damaged, ..BackupReport::default() };
    let newest = if reason == Reason::Daily && is_unchanged() == Some(true) {
        last
    } else {
        let mut at = now.with_nanosecond(0).unwrap_or(now);
        while existing.iter().any(|copy| copy.at == at) {
            at += Duration::seconds(1);
        }
        let name = CopyName { at, reason, damaged: !report.damaged.is_empty() }.file_name();
        fs::create_dir_all(&folders.main).map_err(|e| sanitize_io_error(e, "backup folder"))?;
        write_atomic(&folders.main.join(&name), &zip_of(&sources, &manifest)?, "backup")?;
        report.made = Some(name.clone());
        Some(name)
    };

    if let (Some(second), Some(name)) = (&folders.second, &newest) {
        report.second_folder_error = copy_to(second, &folders.main, name).err();
    }
    // While a file is damaged, every older copy may be the only good one of it.
    if report.damaged.is_empty() && report.made.is_some() {
        prune(&folders.main, in_use);
        if let Some(second) = folders.second.as_ref().filter(|_| report.second_folder_error.is_none())
        {
            prune(second, in_use);
        }
    }
    Ok(report)
}

/// Copies `name` to the second folder. Never creates that folder: a missing one may be an
/// unmounted disk.
fn copy_to(second: &Path, main: &Path, name: &str) -> Result<(), String> {
    if !second.is_dir() {
        return Err("The second backup folder is missing".to_string());
    }
    if second.join(name).exists() {
        return Ok(());
    }
    let bytes = fs::read(main.join(name)).map_err(|e| sanitize_io_error(e, "backup"))?;
    write_atomic(&second.join(name), &bytes, "second backup folder")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupCopy {
    name: String,
    /// Local time, `2026-12-24T16:20:05`.
    created_at: String,
    reason: Reason,
    damaged: bool,
    /// Whether it is in the main folder; if not, only the second one has it.
    in_main: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupList {
    copies: Vec<BackupCopy>,
    /// `None` when no second folder is chosen.
    second_folder_reachable: Option<bool>,
}

fn list(folders: &Folders) -> Result<BackupList, String> {
    let main = copies_in(&folders.main)?;
    let reachable = folders.second.as_ref().map(|folder| folder.is_dir());
    let second = match &folders.second {
        Some(folder) => copies_in(folder).unwrap_or_default(),
        None => Vec::new(),
    };
    let only_second = second.into_iter().filter(|copy| !main.contains(copy));
    let mut all: Vec<(CopyName, bool)> = only_second.map(|copy| (copy, false)).collect();
    all.extend(main.iter().cloned().map(|copy| (copy, true)));
    all.sort_by_key(|(copy, _)| std::cmp::Reverse(copy.at));
    let copies = all
        .into_iter()
        .map(|(copy, in_main)| BackupCopy {
            name: copy.file_name(),
            created_at: copy.at.format("%Y-%m-%dT%H:%M:%S").to_string(),
            reason: copy.reason,
            damaged: copy.damaged,
            in_main,
        })
        .collect();
    Ok(BackupList { copies, second_folder_reachable: reachable })
}

/// The dictionaries of a copy, by id; `None` for one that was damaged and cannot be restored.
fn read_copy(path: &Path) -> Result<BTreeMap<String, Option<Vec<u8>>>, String> {
    let mut zip = open_zip(path)?;
    let manifest = read_manifest(&mut zip)?;
    let names: Vec<String> =
        zip.file_names().filter_map(|name| Some(name.ok()?.into_owned())).collect();
    let mut dictionaries = BTreeMap::new();
    for name in names {
        let id = name.strip_prefix("dictionaries/").and_then(|name| name.strip_suffix(".json"));
        // SECURITY: the id becomes a file name.
        let Some(id) = id.filter(|id| validate_dictionary_id(id).is_ok()) else {
            continue;
        };
        let bytes = read_entry(&mut zip, &name).filter(|bytes| parse_dictionary(bytes).is_some());
        dictionaries.insert(id.to_string(), bytes);
    }
    for id in manifest.damaged {
        if !AppFile::ALL.iter().any(|file| file.filename() == format!("{id}.json")) {
            dictionaries.entry(id).or_insert(None);
        }
    }
    Ok(dictionaries)
}

/// What restoring one dictionary from a copy would do to it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    dictionary_id: String,
    /// `false` for one created since: restoring everything removes it.
    in_copy: bool,
    /// `false` when it was damaged in the copy, and a restore leaves today's file alone; also when it
    /// is not in the copy.
    restorable: bool,
    /// Entries a restore would add, remove and change. Against a file that is damaged today, every
    /// entry is an added one.
    added: usize,
    removed: usize,
    changed: usize,
    damaged_now: bool,
    exists_now: bool,
}

fn preview(folders: &Folders, name: &str) -> Result<Vec<RestorePreview>, String> {
    let copy = read_copy(&folders.find(name)?)?;
    let today = dictionary_ids(&folders.dictionaries())?;
    let ids: BTreeSet<&String> = copy.keys().chain(&today).collect();
    let rows = ids.into_iter().map(|id| {
        let exists_now = today.contains(id);
        let now = fs::read(folders.dictionaries().join(format!("{id}.json"))).ok();
        let now = now.as_deref().and_then(parse_dictionary);
        let then = copy.get(id).and_then(Option::as_deref).and_then(parse_dictionary);
        let damaged_now = exists_now && now.is_none();
        let restorable = then.is_some();
        let in_copy = copy.contains_key(id);
        let (mut added, mut removed, mut changed) = (0, 0, 0);
        if restorable || !in_copy {
            let empty = serde_json::Map::new();
            let entries = |data: &Option<Value>| {
                data.as_ref().and_then(Value::as_object).cloned().unwrap_or(empty.clone())
            };
            let (now, then) = (entries(&now), entries(&then));
            added = then.keys().filter(|key| !now.contains_key(*key)).count();
            removed = now.keys().filter(|key| !then.contains_key(*key)).count();
            changed = then.iter().filter(|(key, v)| now.get(*key).is_some_and(|n| n != *v)).count();
        }
        RestorePreview {
            dictionary_id: id.clone(),
            in_copy,
            restorable,
            added,
            removed,
            changed,
            damaged_now,
            exists_now,
        }
    });
    Ok(rows.collect())
}

/// One file a restore changes: what it holds now and what it is to hold; `None` is no file.
struct Change {
    path: PathBuf,
    before: Option<Vec<u8>>,
    after: Option<Vec<u8>>,
}

fn put(path: &Path, content: Option<&[u8]>) -> Result<(), String> {
    match content {
        Some(bytes) => write_atomic(path, bytes, "dictionary file"),
        None => match fs::remove_file(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => {
                Err(sanitize_io_error(e, "dictionary file"))
            }
            _ => Ok(()),
        },
    }
}

/// Makes every change or none: after a failure, the files already changed are put back.
fn apply(
    changes: &[Change],
    put: impl Fn(&Path, Option<&[u8]>) -> Result<(), String>,
) -> Result<(), String> {
    for (done, change) in changes.iter().enumerate() {
        let Err(error) = put(&change.path, change.after.as_deref()) else {
            continue;
        };
        let stuck: Vec<String> = changes[..done]
            .iter()
            .filter(|change| put(&change.path, change.before.as_deref()).is_err())
            .filter_map(|change| Some(change.path.file_stem()?.to_str()?.to_string()))
            .collect();
        return Err(if stuck.is_empty() {
            format!("{error}. Nothing was restored.")
        } else {
            format!(
                "{error}. These were already restored and could not be put back: {}. The copy made \
                 before this restore has them as they were.",
                stuck.join(", ")
            )
        });
    }
    Ok(())
}

/// Restores one dictionary, or all of them: then the ones created since are removed. A dictionary
/// that was damaged in the copy is left as it is. Everything is read and checked, and a copy of today
/// made, before a file is touched.
fn restore(
    folders: &Folders,
    name: &str,
    only: Option<&str>,
    now: NaiveDateTime,
) -> Result<String, String> {
    let copy = read_copy(&folders.find(name)?)?;
    let folder = folders.dictionaries();
    let mut targets: BTreeMap<String, Option<Vec<u8>>> = BTreeMap::new();
    if let Some(id) = only {
        let bytes = copy.get(id).ok_or("The backup does not have this dictionary")?;
        let bytes = bytes.clone().ok_or("This dictionary was damaged when the backup was made")?;
        targets.insert(id.to_string(), Some(bytes));
    } else {
        for id in dictionary_ids(&folder)?.into_iter().filter(|id| !copy.contains_key(id)) {
            targets.insert(id, None);
        }
        targets.extend(copy.into_iter().filter(|(_, bytes)| bytes.is_some()));
    }

    let mut changes = Vec::new();
    for (id, after) in targets {
        let path = folder.join(format!("{id}.json"));
        let before = match fs::read(&path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            // It could not be put back if the restore fails.
            Err(e) => return Err(sanitize_io_error(e, &format!("dictionary '{id}'"))),
        };
        if before != after {
            changes.push(Change { path, before, after });
        }
    }
    if changes.is_empty() {
        return Ok("Nothing to restore: the dictionaries are the same as in the backup".to_string());
    }

    back_up(folders, Reason::BeforeRestore, Some(name), now)
        .map_err(|error| format!("Nothing was restored, since today's copy failed: {error}"))?;
    fs::create_dir_all(&folder).map_err(|e| sanitize_io_error(e, "dictionary directory"))?;
    apply(&changes, put)?;
    let count = changes.len();
    Ok(format!("Restored {count} {}", if count == 1 { "dictionary" } else { "dictionaries" }))
}

/// Makes the copy an import starts with, and holds off other copies and restores until the guard is
/// dropped.
pub(crate) fn before_import(
    app_handle: &tauri::AppHandle,
) -> Result<MutexGuard<'static, ()>, String> {
    let guard = turn();
    back_up(&Folders::of_app(app_handle)?, Reason::BeforeImport, None, Local::now().naive_local())
        .map_err(|error| format!("Nothing was imported, since the backup before it failed: {error}"))?;
    Ok(guard)
}

/// Runs `work` off the async runtime's own threads, one at a time with every other one here.
async fn in_turn<T: Send + 'static>(
    app_handle: tauri::AppHandle,
    work: impl FnOnce(&Folders) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _turn = turn();
        work(&Folders::of_app(&app_handle)?)
    })
    .await
    .map_err(|_| "The backup stopped unexpectedly".to_string())?
}

#[tauri::command]
pub async fn back_up_dictionaries(
    app_handle: tauri::AppHandle,
    manual: bool,
) -> Result<BackupReport, String> {
    let reason = if manual { Reason::Manual } else { Reason::Daily };
    in_turn(app_handle, move |folders| back_up(folders, reason, None, Local::now().naive_local())).await
}

#[tauri::command]
pub async fn list_backups(app_handle: tauri::AppHandle) -> Result<BackupList, String> {
    in_turn(app_handle, list).await
}

#[tauri::command]
pub async fn preview_backup(
    app_handle: tauri::AppHandle,
    name: String,
) -> Result<Vec<RestorePreview>, String> {
    in_turn(app_handle, move |folders| preview(folders, &name)).await
}

/// `dictionary_id` is `None` for all of them.
#[tauri::command]
pub async fn restore_backup(
    app_handle: tauri::AppHandle,
    name: String,
    dictionary_id: Option<String>,
) -> Result<DictionaryResponse, String> {
    let restored = in_turn(app_handle, move |folders| {
        restore(folders, &name, dictionary_id.as_deref(), Local::now().naive_local())
    });
    restored.await.map(DictionaryResponse::ok_with_message)
}

#[cfg(test)]
#[allow(clippy::disallowed_methods)] // tests write their fixtures directly
mod tests {
    use super::*;

    fn at(text: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap()
    }

    fn folders(test: &str) -> Folders {
        let root = std::env::temp_dir().join(format!("backups_test_{test}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("app/dictionaries")).unwrap();
        Folders::new(root.join("app")).unwrap()
    }

    fn with_second(test: &str) -> Folders {
        let mut folders = folders(test);
        let second = folders.app_data.with_file_name("second");
        fs::create_dir_all(&second).unwrap();
        folders.second = Some(second);
        folders
    }

    fn write(folders: &Folders, id: &str, json: &str) {
        fs::write(folders.dictionaries().join(format!("{id}.json")), json).unwrap();
    }

    fn read(folders: &Folders, id: &str) -> Option<String> {
        fs::read_to_string(folders.dictionaries().join(format!("{id}.json"))).ok()
    }

    fn names(folder: &Path) -> Vec<String> {
        copies_in(folder).unwrap().iter().map(CopyName::file_name).collect()
    }

    fn make(folders: &Folders, reason: Reason, time: &str) -> String {
        back_up(folders, reason, None, at(time)).unwrap().made.expect("a copy")
    }

    /// `CopyName::parse` knows a reason only from `Reason::ALL`: a copy made for one that is not in
    /// it is never listed or cleaned up.
    #[test]
    fn every_reason_is_in_the_list_names_are_read_with() {
        // Exhaustive: a new reason does not compile until it is added here. Add it to the array too.
        let listed = |reason: Reason| match reason {
            Reason::Daily | Reason::Manual | Reason::BeforeImport | Reason::BeforeRestore => {
                Reason::ALL.contains(&reason)
            }
        };
        for reason in [Reason::Daily, Reason::Manual, Reason::BeforeImport, Reason::BeforeRestore] {
            assert!(listed(reason), "{reason:?} is not in Reason::ALL");
        }
    }

    #[test]
    fn a_name_is_read_back_and_nothing_else_is_a_copy() {
        for reason in Reason::ALL {
            for damaged in [false, true] {
                let copy = CopyName { at: at("2026-12-24 16:20"), reason, damaged };
                assert_eq!(CopyName::parse(&copy.file_name()), Some(copy));
            }
        }
        for name in [
            "phrases.json.20261224-162000",
            "backup-2026-12-24T16-20-00.zip",
            "backup-2026-12-24T16-20-00-weekly.zip",
            "../backup-2026-12-24T16-20-00-daily.zip",
            "backup-2026-12-24T16-20-00-daily.zip.tmp.1.2",
            "backup-2026-13-24T16-20-00-daily.zip",
        ] {
            assert_eq!(CopyName::parse(name), None, "{name}");
        }
    }

    #[test]
    fn a_daily_copy_waits_for_a_change_to_a_dictionary_or_the_rules() {
        let f = folders("daily");
        write(&f, "phrases", r#"{"一":"a"}"#);
        make(&f, Reason::Daily, "2026-12-01 08:00");
        let next = |time| back_up(&f, Reason::Daily, None, at(time)).unwrap().made.is_some();

        fs::write(f.app_data.join("books.json"), r#"{"b":1}"#).unwrap();
        assert!(!next("2026-12-02 08:00"), "reading is not a change");
        write(&f, "phrases", r#"{"一":"b"}"#);
        assert!(next("2026-12-03 08:00"));
        fs::write(f.app_data.join(RULES.filename()), "[]").unwrap();
        assert!(next("2026-12-04 08:00"));
        assert!(!next("2026-12-05 08:00"));
        assert!(back_up(&f, Reason::Manual, None, at("2026-12-05 09:00")).unwrap().made.is_some());
    }

    #[test]
    fn a_copy_holds_the_dictionaries_and_the_app_files_and_not_what_is_rebuilt() {
        let f = folders("contents");
        write(&f, "phrases", "{}");
        write(&f, "phrases.trie", "{}");
        fs::write(f.dictionaries().join("phrases.json.bak"), "{}").unwrap();
        let app_files = || AppFile::ALL.iter().map(|file| file.filename());
        for name in app_files().chain(["word-counts.json"]) {
            fs::write(f.app_data.join(name), "{}").unwrap();
        }
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        let zip = open_zip(&f.main.join(name)).unwrap();
        let held: BTreeSet<String> = zip.file_names().map(|name| name.unwrap().into_owned()).collect();
        let mut expected: BTreeSet<String> = app_files().map(|n| format!("app/{n}")).collect();
        expected.extend([MANIFEST.to_string(), "dictionaries/phrases.json".to_string()]);
        assert_eq!(held, expected);
    }

    #[test]
    fn without_dictionaries_there_is_no_copy() {
        let f = folders("empty");
        assert!(back_up(&f, Reason::Manual, None, at("2026-12-01 08:00")).unwrap().made.is_none());
        assert!(names(&f.main).is_empty());
    }

    #[test]
    fn copies_thin_out_with_age() {
        let mut copies = Vec::new();
        for day in 0..800 {
            for hour in [20, 8] {
                let at = at("2026-12-24 00:00") - Duration::days(day) + Duration::hours(hour);
                copies.push(CopyName { at, reason: Reason::Daily, damaged: false });
            }
        }
        let keep = kept(&copies);
        assert!(keep.contains(&copies[1].file_name()), "the newest day keeps both");
        let left: Vec<&CopyName> = copies
            .iter()
            .filter(|copy| keep.contains(&copy.file_name()) && **copy != copies[1])
            .collect();
        assert!(left.iter().all(|copy| copy.at.hour() == 20), "a day keeps its newest");
        let days = |n: usize| left[n].at.date();
        for n in 0..KEEP_DAYS {
            assert_eq!(days(n), at("2026-12-24 00:00").date() - Duration::days(n as i64));
        }
        let oldest = left.last().unwrap().at;
        assert_eq!((oldest.year(), oldest.month()), (2026, 1), "twelve months back");
        assert!(left.len() <= KEEP_DAYS + KEEP_WEEKS + KEEP_MONTHS);
    }

    #[test]
    fn a_long_break_deletes_nothing_by_itself() {
        let copy = |time| CopyName { at: at(time), reason: Reason::Daily, damaged: false };
        let copies = [copy("2026-12-24 08:00"), copy("2024-03-02 08:00"), copy("2024-03-01 08:00")];
        assert_eq!(kept(&copies).len(), 3);
    }

    #[test]
    fn safety_copies_are_kept_beside_the_daily_ones() {
        let copy = |day: u32, reason| CopyName {
            at: at(&format!("2026-12-{day:02} 08:00")),
            reason,
            damaged: false,
        };
        let mut copies = vec![copy(20, Reason::Daily)];
        // Every restore is newer than every import.
        copies.extend((11..=18).rev().map(|day| copy(day, Reason::BeforeRestore)));
        copies.extend((1..=8).rev().map(|day| copy(day, Reason::BeforeImport)));
        let keep = kept(&copies);
        let kept_days = |reason| -> Vec<u32> {
            let of_reason = copies.iter().filter(|copy| copy.reason == reason);
            let left = of_reason.filter(|copy| keep.contains(&copy.file_name()));
            left.map(|copy| copy.at.day()).collect()
        };
        assert_eq!(kept_days(Reason::Daily), [20]);
        assert_eq!(kept_days(Reason::BeforeRestore), [18, 17, 16, 15, 14]);
        assert_eq!(kept_days(Reason::BeforeImport), [8, 7, 6, 5, 4]);
    }

    #[test]
    fn a_copy_made_after_a_mistake_does_not_delete_that_mornings() {
        let f = folders("same_day");
        write(&f, "phrases", r#"{"一":"good"}"#);
        let morning = make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", r#"{"一":"bad"}"#);
        let noon = make(&f, Reason::Manual, "2026-12-01 12:00");
        assert_eq!(names(&f.main), [noon.clone(), morning]);
        let next_day = make(&f, Reason::Manual, "2026-12-02 08:00");
        assert_eq!(names(&f.main), [next_day, noon], "a later day has one, so this one thins");
    }

    #[test]
    fn a_series_of_restores_never_deletes_the_copy_it_reads() {
        let f = with_second("series");
        let second = f.second.clone().unwrap();
        let ids: Vec<String> = (0..KEEP_SAFETY + 3).map(|n| format!("properNouns-_{n}")).collect();
        let write_all = |json: &str| ids.iter().for_each(|id| write(&f, id, json));
        write_all(r#"{"一":"good"}"#);
        // A restore's copy, so that the later ones compete with it for the same places.
        let copy = make(&f, Reason::BeforeRestore, "2026-12-01 08:00");
        write_all(r#"{"一":"bad"}"#);
        for (n, id) in ids.iter().enumerate() {
            let time = at(&format!("2026-12-02 {:02}:00", 8 + n));
            restore(&f, &copy, Some(id), time).unwrap();
            assert_eq!(read(&f, id).unwrap(), r#"{"一":"good"}"#);
            assert!(f.main.join(&copy).exists(), "main folder, restore {n}");
            assert!(second.join(&copy).exists(), "second folder, restore {n}");
        }
        assert_eq!(names(&f.main).len(), KEEP_SAFETY + 1, "the others are still cleaned up");
    }

    #[test]
    fn a_day_keeps_its_good_copy_over_a_later_damaged_one() {
        let good = CopyName { at: at("2026-12-01 08:00"), reason: Reason::Daily, damaged: false };
        let bad = CopyName { at: at("2026-12-01 20:00"), reason: Reason::Daily, damaged: true };
        let newer = CopyName { at: at("2026-12-02 08:00"), reason: Reason::Daily, damaged: false };
        let keep = kept(&[newer.clone(), bad, good.clone()]);
        assert_eq!(keep, HashSet::from([newer.file_name(), good.file_name()]));
    }

    #[test]
    fn a_damaged_dictionary_is_copied_as_it_is_and_stops_the_clean_up() {
        let f = folders("damaged");
        write(&f, "phrases", "{}");
        write(&f, "patterns", r#"{"X":"X"}"#);
        make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", "{ broken");
        let report = back_up(&f, Reason::Daily, None, at("2026-12-01 09:00")).unwrap();
        assert_eq!(report.damaged, ["phrases"]);
        let bad = report.made.unwrap();
        assert!(bad.ends_with("-damaged.zip"));
        assert_eq!(names(&f.main).len(), 2, "both copies of the day stay");
        for hour in 12..=17 {
            make(&f, Reason::BeforeImport, &format!("2026-12-01 {hour}:00"));
        }
        assert_eq!(names(&f.main).len(), 8, "one safety copy more than is kept");
        let mut zip = open_zip(&f.main.join(&bad)).unwrap();
        assert_eq!(read_entry(&mut zip, "dictionaries/phrases.json").unwrap(), b"{ broken");

        let refused = restore(&f, &bad, Some("phrases"), at("2026-12-01 10:00")).unwrap_err();
        assert!(refused.contains("damaged"), "{refused}");

        write(&f, "phrases", "{}");
        make(&f, Reason::Daily, "2026-12-02 08:00");
        let left = names(&f.main);
        assert_eq!(left[0], "backup-2026-12-02T08-00-00-daily.zip");
        assert!(!left.contains(&bad), "the day's good copy stays instead");
        assert_eq!(left.len(), 2 + KEEP_SAFETY, "mended, the clean-up runs again");
    }

    #[test]
    fn the_clean_up_deletes_only_the_apps_own_copies() {
        let f = folders("others");
        fs::create_dir_all(&f.main).unwrap();
        fs::write(f.main.join("phrases.json.20260101-080000"), "{}").unwrap();
        fs::write(f.main.join("mine.zip"), "").unwrap();
        for time in ["2026-12-01 08:00", "2026-12-01 09:00", "2026-12-02 08:00"] {
            write(&f, "phrases", &format!(r#"{{"一":"{time}"}}"#));
            make(&f, Reason::Daily, time);
        }
        assert_eq!(names(&f.main).len(), 2);
        assert!(f.main.join("phrases.json.20260101-080000").exists());
        assert!(f.main.join("mine.zip").exists());
    }

    #[test]
    fn the_second_folder_gets_each_copy_and_catches_up_after_it_was_missing() {
        let f = with_second("second");
        let second = f.second.clone().unwrap();
        write(&f, "phrases", "{}");
        fs::remove_dir_all(&second).unwrap();
        let report = back_up(&f, Reason::Daily, None, at("2026-12-01 08:00")).unwrap();
        assert!(report.made.is_some() && report.second_folder_error.is_some());
        assert!(!second.exists(), "a missing folder is not created");
        assert_eq!(list(&f).unwrap().second_folder_reachable, Some(false));

        fs::create_dir_all(&second).unwrap();
        let report = back_up(&f, Reason::Daily, None, at("2026-12-02 08:00")).unwrap();
        assert!(report.made.is_none() && report.second_folder_error.is_none());
        assert_eq!(names(&second), names(&f.main));
    }

    #[cfg(unix)]
    #[test]
    fn a_clean_up_that_cannot_list_a_folder_does_not_fail_the_copy() {
        use std::os::unix::fs::PermissionsExt;
        let f = with_second("unlisted");
        let second = f.second.clone().unwrap();
        let allow = |mode| fs::set_permissions(&second, fs::Permissions::from_mode(mode)).unwrap();
        write(&f, "phrases", "{}");
        // Files can be written to it, but not listed.
        allow(0o300);
        let report = back_up(&f, Reason::BeforeImport, None, at("2026-12-01 08:00"));
        allow(0o700);
        let report = report.expect("the copy was made, so an import may start");
        assert_eq!(report.second_folder_error, None);
        assert_eq!(names(&f.main), [report.made.unwrap()]);
        assert_eq!(names(&second), names(&f.main));
    }

    #[test]
    fn a_copy_only_the_second_folder_has_is_listed_and_restored() {
        let f = with_second("second_only");
        write(&f, "phrases", r#"{"一":"old"}"#);
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        fs::remove_dir_all(&f.main).unwrap();
        fs::remove_file(f.dictionaries().join("phrases.json")).unwrap();
        let listed = list(&f).unwrap().copies;
        assert_eq!((listed.len(), listed[0].in_main), (1, false));
        restore(&f, &name, None, at("2026-12-02 08:00")).unwrap();
        assert_eq!(read(&f, "phrases").unwrap(), r#"{"一":"old"}"#);
    }

    #[test]
    fn the_second_folder_comes_from_the_settings() {
        let f = folders("settings");
        fs::write(f.app_data.join("config.json"), r#"{"backupFolder":"/x/y"}"#).unwrap();
        let read = Folders::new(f.app_data.clone()).unwrap();
        assert_eq!(read.second, Some(PathBuf::from("/x/y")));
        assert_eq!(read.main, f.app_data.with_file_name("app.backups"));
    }

    #[test]
    fn a_preview_counts_what_a_restore_would_do() {
        let f = folders("preview");
        write(&f, "phrases", r#"{"一":"1","二":"2","三":"3"}"#);
        write(&f, "patterns", "{ broken");
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", r#"{"一":"1","二":"two","四":"4","五":"5"}"#);
        write(&f, "properNouns-f_New", r#"{"六":"6"}"#);
        let rows = preview(&f, &name).unwrap();
        let row = |id: &str| rows.iter().find(|row| row.dictionary_id == id).unwrap();
        let counts = |id: &str| (row(id).added, row(id).removed, row(id).changed);
        assert_eq!(counts("phrases"), (1, 2, 1));
        assert_eq!(counts("properNouns-f_New"), (0, 1, 0));
        assert!(!row("properNouns-f_New").in_copy);
        assert!(row("patterns").in_copy && !row("patterns").restorable);
        assert!(row("patterns").damaged_now);
    }

    #[test]
    fn restoring_one_dictionary_leaves_the_others_and_copies_today_first() {
        let f = folders("one");
        write(&f, "phrases", r#"{"一":"old"}"#);
        write(&f, "patterns", r#"{"X":"old"}"#);
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", r#"{"一":"new"}"#);
        write(&f, "patterns", r#"{"X":"new"}"#);
        restore(&f, &name, Some("phrases"), at("2026-12-02 08:00")).unwrap();
        assert_eq!(read(&f, "phrases").unwrap(), r#"{"一":"old"}"#);
        assert_eq!(read(&f, "patterns").unwrap(), r#"{"X":"new"}"#);

        let safety = &names(&f.main)[0];
        assert!(safety.contains("before-restore"));
        restore(&f, safety, None, at("2026-12-02 09:00")).unwrap();
        assert_eq!(read(&f, "phrases").unwrap(), r#"{"一":"new"}"#);
    }

    #[test]
    fn restoring_all_removes_new_dictionaries_and_leaves_one_the_copy_has_damaged() {
        let f = folders("all");
        write(&f, "phrases", r#"{"一":"old"}"#);
        write(&f, "patterns", "{ broken");
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", r#"{"一":"new"}"#);
        write(&f, "patterns", r#"{"X":"mended"}"#);
        write(&f, "properNouns-f_New", "{}");
        fs::write(f.dictionaries().join("notes.txt"), "mine").unwrap();
        let message = restore(&f, &name, None, at("2026-12-02 08:00")).unwrap();
        assert_eq!(message, "Restored 2 dictionaries");
        assert_eq!(read(&f, "phrases").unwrap(), r#"{"一":"old"}"#);
        assert_eq!(read(&f, "patterns").unwrap(), r#"{"X":"mended"}"#);
        assert_eq!(read(&f, "properNouns-f_New"), None);
        assert!(f.dictionaries().join("notes.txt").exists());
    }

    #[test]
    fn a_restore_without_its_safety_copy_does_not_start() {
        let f = with_second("no_safety");
        write(&f, "phrases", r#"{"一":"old"}"#);
        let name = make(&f, Reason::Daily, "2026-12-01 08:00");
        write(&f, "phrases", r#"{"一":"new"}"#);
        // The copy is readable from the second folder, and the main one cannot be written.
        fs::remove_dir_all(&f.main).unwrap();
        fs::write(&f.main, "a file in its place").unwrap();
        let error = restore(&f, &name, None, at("2026-12-02 08:00")).unwrap_err();
        assert!(error.starts_with("Nothing was restored"), "{error}");
        assert_eq!(read(&f, "phrases").unwrap(), r#"{"一":"new"}"#);
    }

    #[test]
    fn a_failed_write_puts_every_file_back_and_names_the_ones_it_cannot() {
        let f = folders("rollback");
        write(&f, "a", "old");
        let path = |id: &str| f.dictionaries().join(format!("{id}.json"));
        let changes = || {
            let change = |id: &str, before: Option<&str>| Change {
                path: path(id),
                before: before.map(|text| text.as_bytes().to_vec()),
                after: Some(b"new".to_vec()),
            };
            [change("a", Some("old")), change("b", None), change("c", None)]
        };
        let fails_on_c = |target: &Path, content: Option<&[u8]>| {
            if target == path("c") { Err("disk full".to_string()) } else { put(target, content) }
        };
        let error = apply(&changes(), fails_on_c).unwrap_err();
        assert_eq!(error, "disk full. Nothing was restored.");
        assert_eq!((read(&f, "a").as_deref(), read(&f, "b")), (Some("old"), None));

        let also_stuck = |target: &Path, content: Option<&[u8]>| {
            if content == Some(b"old") { Err("disk full".into()) } else { fails_on_c(target, content) }
        };
        let error = apply(&changes(), also_stuck).unwrap_err();
        assert!(error.contains("could not be put back: a."), "{error}");
    }

    #[test]
    fn a_zip_naming_a_path_outside_the_folder_writes_nothing_there() {
        let f = folders("unsafe");
        write(&f, "phrases", "{}");
        let source = |id: &str| Source {
            id: id.to_string(),
            is_dictionary: true,
            bytes: Some(b"{}".to_vec()),
            damaged: false,
        };
        let manifest = Manifest { version: 1, fingerprint: String::new(), damaged: vec![] };
        let zip = zip_of(&[source("../evil"), source("fine")], &manifest).unwrap();
        fs::create_dir_all(&f.main).unwrap();
        let name = "backup-2026-12-01T08-00-00-daily.zip";
        fs::write(f.main.join(name), zip).unwrap();
        restore(&f, name, None, at("2026-12-02 08:00")).unwrap();
        assert!(read(&f, "fine").is_some());
        assert!(!f.app_data.join("evil.json").exists());
        assert!(restore(&f, "../app/x.zip", None, at("2026-12-02 08:00")).is_err());
    }
}
