//! The native engine's part of `bun run explain` (scripts/explain-translation.mjs): translates one
//! text with the dictionaries of an app-data folder and prints both readings, span by span.
//! Only reads.
//!
//!   cargo run --example explain_engine -- <app data dir> "<text>" [<active name dictionary> ...]

use std::{env, fs, path::Path, process::exit};

use chinese_translator_tauri_lib::engine::{Engine, Range, Reading, Readings};
use chinese_translator_tauri_lib::word_counts;
use serde_json::{Map, Value};

/// The dictionaries every text is read with, beside the active name dictionaries and the pattern
/// dictionaries paired with them.
const DICTIONARIES: [&str; 4] = ["patterns", "phrases", "characters", "punctuation"];

fn load(app: &Path, active: &[&str]) -> Result<Map<String, Value>, String> {
    let mut dictionaries = Map::new();
    let file = |id: &str| app.join("dictionaries").join(format!("{id}.json"));
    // Most name dictionaries have no patterns of their own.
    let paired: Vec<String> = active
        .iter()
        .filter(|id| id.starts_with("properNouns-"))
        .map(|id| id.replacen("properNouns", "patterns", 1))
        .filter(|id| file(id).exists())
        .collect();
    for id in DICTIONARIES.iter().chain(active).copied().chain(paired.iter().map(String::as_str)) {
        let path = file(id);
        if active.contains(&id) && !path.exists() {
            println!("(no file for the active dictionary {id})");
            continue;
        }
        let json = fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let value = serde_json::from_str(&json).map_err(|e| format!("{}: {e}", path.display()))?;
        dictionaries.insert(id.to_string(), value);
    }
    Ok(dictionaries)
}

fn slice(text: &str, range: Range) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16_lossy(&units[range.start..range.end])
}

fn print(title: &str, source: &str, reading: &Reading) {
    println!("{title}:  {}", reading.text);
    for span in &reading.spans {
        let output = span.output.map_or("(dropped)".to_string(), |range| {
            format!("{:?}", slice(&reading.text, range))
        });
        let kind = serde_json::to_value(span.kind).expect("a kind is a string");
        let origin = span.origin.as_ref().map_or(String::new(), |origin| {
            format!(", {} {:?}", origin.dictionary, origin.key)
        });
        println!(
            "  {:?}  →  {output}   [{}{origin}]",
            slice(source, span.source),
            kind.as_str().unwrap_or_default()
        );
        for variable in &span.variables {
            let output = variable.output.map_or("(dropped)".to_string(), |range| {
                format!("{:?}", slice(&reading.text, range))
            });
            let origin = variable.origin.as_ref().map_or("the number rule".to_string(), |origin| {
                format!("{} {:?}", origin.dictionary, origin.key)
            });
            println!(
                "      {} = {:?}  →  {output}   [{origin}]",
                variable.letter,
                slice(source, variable.source)
            );
        }
    }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let [app, text, active @ ..] = args.as_slice() else {
        eprintln!("usage: explain_engine <app data dir> <text> [<active name dictionary> ...]");
        exit(2);
    };
    let active: Vec<&str> = active.iter().map(String::as_str).collect();
    let dictionaries = load(Path::new(app), &active).unwrap_or_else(|error| {
        eprintln!("{error}");
        exit(1);
    });
    let counts = word_counts::load(Path::new(app)).unwrap_or_else(|| {
        println!("(no word counts, so a tie goes to the longer first word: see examples/count_words.rs)");
        Default::default()
    });
    let result = Engine::new(&dictionaries, &active, counts).translate(text, Readings::Both);
    if let Some(full) = &result.full {
        print("Full translation", text, full);
    }
    print("Character-only", text, &result.character_only);
}
