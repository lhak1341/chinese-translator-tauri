//! The native engine's part of `bun run explain` (scripts/explain-translation.mjs): translates one
//! text with the dictionaries of an app-data folder and prints both readings, span by span, then
//! every candidate that lost, what it lost to and the step that decided. Only reads.
//!
//!   cargo run --example explain_engine -- <app data dir> "<text>" [<active name dictionary> ...]

use std::{env, fs, path::Path, process::exit};

use chinese_translator_tauri_lib::engine::{Engine, Explanation, Kind, Range, Reading, Span, Step};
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

/// An entry in one line: its text, where it comes from, and what fills it.
fn describe(source: &str, span: &Span) -> String {
    let kind = serde_json::to_value(span.kind).expect("a kind is a string");
    let origin = span.origin.as_ref().map_or(String::new(), |origin| {
        format!(", {} {:?}", origin.dictionary, origin.key)
    });
    let translation =
        span.translation.as_ref().map_or(String::new(), |written| format!(" → {written:?}"));
    let variables: Vec<String> = span
        .variables
        .iter()
        .map(|variable| {
            // The number rule's have none.
            let by = variable.origin.as_ref().map_or(String::new(), |origin| {
                format!(" ({} {:?})", origin.dictionary, origin.key)
            });
            format!("{} = {:?}{by}", variable.letter, slice(source, variable.source))
        })
        .collect();
    let filled =
        if variables.is_empty() { String::new() } else { format!(" with {}", variables.join(", ")) };
    let kind = kind.as_str().unwrap_or_default();
    format!("{:?}{translation} [{kind}{origin}]{filled}", slice(source, span.source))
}

/// The entries of a split, joined; a space between them is left out.
fn joined<'s>(source: &str, spans: impl Iterator<Item = &'s Span>) -> String {
    let texts = spans.map(|span| slice(source, span.source));
    texts.filter(|text| !text.trim().is_empty()).collect::<Vec<_>>().join(" + ")
}

fn print_losers(source: &str, explanation: &Explanation) {
    let full = explanation.translation.full.as_ref().expect("an explanation has both readings");
    println!("Splits that lost (the best one with each candidate that is not chosen):");
    if explanation.splits.is_empty() {
        println!("  (none: no other entry covers another stretch)");
    }
    for lost in &explanation.splits {
        let range = lost.source;
        let chosen = full
            .spans
            .iter()
            .filter(|span| range.start <= span.source.start && span.source.end <= range.end);
        let (own, won) = (lost.score, lost.won);
        let why = match lost.step {
            Step::FewerEntries => format!("fewer entries, {} against {}", won.entries, own.entries),
            Step::WordCounts => format!(
                "word counts and the lean to the longer first word, {:.2} against {:.2} (lower wins; {} entries each)",
                won.words, own.words, own.entries
            ),
            _ => format!(
                "the longer first entry ({} entries and {:.2} each)",
                own.entries, own.words
            ),
        };
        println!(
            "  {}\n      lost to {}: {why}",
            joined(source, lost.spans.iter()),
            joined(source, chosen)
        );
        for span in lost.spans.iter().filter(|span| span.origin.is_some()) {
            println!("      {}", describe(source, span));
        }
    }

    println!("Entries and readings that lost to another for the same text:");
    if explanation.entries.is_empty() {
        println!("  (none)");
    }
    for lost in &explanation.entries {
        let scores = lost.scores.map(|scores| (scores.won, scores.lost));
        let why = match (lost.step, scores) {
            (Step::FewerEntries, Some((won, own))) => format!(
                "fewer entries, words inside included, {} against {}",
                won.entries, own.entries
            ),
            (Step::SpelledOut, Some((won, own))) => format!(
                "its patterns spell out more characters, {} against {}",
                won.spelled_out, own.spelled_out
            ),
            (Step::TitleNextToName, _) => "a title stays next to its name".to_string(),
            (Step::VariableFirst, _) => {
                "a pattern that starts with a variable goes outside".to_string()
            }
            (Step::MoreVariables, _) => "the pattern with more variables goes outside".to_string(),
            (Step::KindOrder, _) => {
                format!("{} comes before {}", kind(&lost.won), kind(&lost.entry))
            }
            _ => "still tied, so the fixed order".to_string(),
        };
        println!("  {}", describe(source, &lost.entry));
        println!("      lost to {}: {why}", describe(source, &lost.won));
    }
}

/// A kind as the order for the same text names it.
fn kind(span: &Span) -> &'static str {
    match span.kind {
        Kind::Pattern if span.variables.is_empty() => "a pattern without variables",
        Kind::Pattern => "a pattern with variables",
        Kind::Name => "a name",
        Kind::Number => "a number",
        Kind::Phrase => "a phrase",
        _ => "a single character",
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
    let explanation = Engine::new(&dictionaries, &active, counts).explain(text);
    if let Some(full) = &explanation.translation.full {
        print("Full translation", text, full);
    }
    print_losers(text, &explanation);
    print("Character-only", text, &explanation.translation.character_only);
}
