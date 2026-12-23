//! The native engine's part of `bun run finishing-check` (scripts/finishing-check.mjs): finishes the
//! word choices today's engine made on passages from every book, and checks every output range, the
//! ones of this engine's own translation too. Only reads the app data.
//!
//!   cargo run --release --example finishing_check -- <app data dir> <passages.json> > <finished.jsonl>

use std::io::{stdout, BufWriter, Write};
use std::path::Path;
use std::{env, fs, panic, process::exit};

use chinese_translator_tauri_lib::engine::{Choice, Engine, Reading, Readings};
use chinese_translator_tauri_lib::word_counts;
use serde::Deserialize;
use serde_json::{json, Map, Value};

#[path = "../tests/cover/mod.rs"]
mod cover;

#[derive(Deserialize)]
struct Library {
    books: Vec<Book>,
}

#[derive(Deserialize)]
struct Book {
    active: Vec<String>,
    passages: Vec<Passage>,
}

#[derive(Deserialize)]
struct Passage {
    text: String,
    choices: Vec<Choice>,
}

fn read<T: for<'a> Deserialize<'a>>(path: &Path) -> Result<T, String> {
    let json = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&json).map_err(|e| format!("{}: {e}", path.display()))
}

fn dictionaries(app: &Path) -> Result<Map<String, Value>, String> {
    let mut dictionaries = Map::new();
    for file in fs::read_dir(app.join("dictionaries")).map_err(|e| e.to_string())? {
        let path = file.map_err(|e| e.to_string())?.path();
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        if let Some(id) = name.strip_suffix(".json").filter(|id| !id.ends_with(".trie")) {
            dictionaries.insert(id.to_string(), read(&path)?);
        }
    }
    Ok(dictionaries)
}

/// What is wrong with the ranges of a reading, if anything.
fn range_error(text: &str, reading: &Reading) -> Option<String> {
    let error = panic::catch_unwind(|| cover::check_cover(text, reading)).err()?;
    let message = error.downcast_ref::<String>().cloned();
    message.or_else(|| error.downcast_ref::<&str>().map(|m| m.to_string())).or(Some(String::new()))
}

fn run(app: &Path, passages: &Path) -> Result<(), String> {
    let Library { books } = read(passages)?;
    let dictionaries = dictionaries(app)?;
    // They only choose the words of this engine's own translation, whose ranges are checked.
    let counts = word_counts::load(app).unwrap_or_default();
    // A line for each passage: together they are too long for one JavaScript string.
    let mut out = BufWriter::new(stdout().lock());
    for book in &books {
        let active: Vec<&str> = book.active.iter().map(String::as_str).collect();
        let engine = Engine::new(&dictionaries, &active, counts.clone());
        for Passage { text, choices } in &book.passages {
            let full = engine.finish_choices(text, choices);
            let own = engine.translate(text, Readings::Both);
            let readings = [Some(&full), Some(&own.character_only), own.full.as_ref()];
            let range_errors: Vec<String> =
                readings.into_iter().flatten().filter_map(|reading| range_error(text, reading)).collect();
            let finished = json!({
                "full": full,
                "characterOnly": own.character_only,
                "rangeErrors": range_errors,
            });
            writeln!(out, "{finished}").map_err(|e| e.to_string())?;
        }
    }
    out.flush().map_err(|e| e.to_string())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let [app, passages] = args.as_slice() else {
        eprintln!("usage: finishing_check <app data dir> <passages.json>");
        exit(2);
    };
    // A wrong range is reported in the output: its message may hold a passage's text.
    panic::set_hook(Box::new(|_| {}));
    if let Err(error) = run(Path::new(app), Path::new(passages)) {
        eprintln!("{error}");
        exit(1);
    }
}
