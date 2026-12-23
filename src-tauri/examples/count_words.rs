//! Counts the words of the user's novels for the native engine and writes the word counts file into
//! an app-data folder (src-tauri/src/word_counts.rs). Reads the dictionaries, the book records and
//! the novels; prints numbers only. The app keeps its own file; this makes one in a copy of the app
//! data, for `bun run explain --app`.
//!
//!   cargo run --release --example count_words -- <app data dir> [<library dir>]

use std::{env, path::Path, path::PathBuf, process::exit, time::Instant};

use chinese_translator_tauri_lib::word_counts::{recount, Library};

fn run(app: &Path, library_dir: Option<&String>) -> Result<(), String> {
    let home = env::var("HOME").map_err(|e| e.to_string())?;
    let mut library = Library::read(app, &Path::new(&home).join("Downloads/_FICTION"))?;
    if let Some(folder) = library_dir {
        library.folder = PathBuf::from(folder);
    }
    let start = Instant::now();
    match recount(app, &library)? {
        Some(counts) => println!(
            "{} novels listed: {} counted in all, {} of them numbers; {} entries, {} texts of patterns; {:.1} s",
            library.novels.len(),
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
