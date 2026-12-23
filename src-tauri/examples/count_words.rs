//! Counts the words of the user's novels for the native engine and writes the word counts file into
//! an app-data folder (src-tauri/src/word_counts.rs). Reads the dictionaries, the book records and
//! the novels; prints numbers only. Until a screen uses the engine, this is what makes the file that
//! `bun run explain` reads.
//!
//!   cargo run --release --example count_words -- <app data dir> [<library dir>]

use std::{env, fs, path::Path, path::PathBuf, process::exit, time::Instant};

use chinese_translator_tauri_lib::word_counts::{novels, recount};
use serde_json::{Map, Value};

fn read(path: &Path) -> Result<Map<String, Value>, String> {
    let json = fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    serde_json::from_str(&json).map_err(|e| format!("{}: {e}", path.display()))
}

/// The library the Reader uses: the one in the configuration, else its default folder.
fn library(app: &Path) -> Result<PathBuf, String> {
    let config = read(&app.join("config.json"))?;
    let chosen = config.get("libraryPath").and_then(Value::as_str).filter(|path| !path.is_empty());
    match chosen {
        Some(path) => Ok(PathBuf::from(path)),
        None => Ok(PathBuf::from(env::var("HOME").map_err(|e| e.to_string())?).join("Downloads/_FICTION")),
    }
}

fn run(app: &Path, library_dir: Option<&String>) -> Result<(), String> {
    let library = library_dir.map_or_else(|| library(app), |path| Ok(PathBuf::from(path)))?;
    let novels = novels(&read(&app.join("books.json"))?);
    let start = Instant::now();
    match recount(app, &library, &novels)? {
        Some(counts) => println!(
            "{} novels listed: {} counted in all, {} of them numbers; {} entries, {} texts of patterns; {:.1} s",
            novels.len(),
            counts.total,
            counts.numbers,
            counts.entries.len(),
            counts.pattern_text.len(),
            start.elapsed().as_secs_f64()
        ),
        None => println!("No novel could be read: nothing written."),
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let [app, library @ ..] = args.as_slice() else {
        eprintln!("usage: count_words <app data dir> [<library dir>]");
        exit(2);
    };
    if let Err(error) = run(Path::new(app), library.first()) {
        eprintln!("{error}");
        exit(1);
    }
}
