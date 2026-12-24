//! The index the running app translates with, over a temporary app data folder (spec #153,
//! section 5).

// Fixtures go straight to a temp dir; a torn one fails the test, not a user.
#![allow(clippy::disallowed_methods)]

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use chinese_translator_tauri_lib::engine::Readings;
use chinese_translator_tauri_lib::engine_index::{EngineIndex, Rebuilt};
use chinese_translator_tauri_lib::word_counts::{recount, Library};
use serde_json::{json, Value};

/// An app data folder, deleted at the end.
struct App(PathBuf);

impl App {
    fn new(label: &str) -> Self {
        let app = App(std::env::temp_dir().join(format!("engine-index-{label}-{}", std::process::id())));
        let _ = fs::remove_dir_all(&app.0);
        fs::create_dir_all(app.0.join("dictionaries")).unwrap();
        app.save("phrases", json!({ "出现": "xuất hiện" }));
        app
    }

    fn save(&self, id: &str, dictionary: Value) {
        self.write(id, &dictionary.to_string());
    }

    fn write(&self, id: &str, text: &str) {
        fs::write(self.0.join("dictionaries").join(format!("{id}.json")), text).unwrap();
    }

    fn rebuild(&self, index: &EngineIndex, active: &[&str]) -> u64 {
        index.rebuild(&self.0, &self.0, &owned(active), &[]).unwrap().index_version
    }

    /// A rebuild after `added` was saved, with the novels in the app data folder itself.
    fn rebuild_with(&self, index: &EngineIndex, added: &[&str]) -> Rebuilt {
        index.rebuild(&self.0, &self.0, &[], &owned(added)).unwrap()
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn owned(texts: &[&str]) -> Vec<String> {
    texts.iter().map(|text| text.to_string()).collect()
}

/// The full reading of a text and the version it was made with.
fn read(index: &EngineIndex, text: &str) -> (String, u64) {
    let translated = index.translate(text, Readings::Both).unwrap();
    (translated.translation.full.unwrap().text, translated.index_version)
}

#[test]
fn a_rebuild_reads_the_files_again_and_a_result_names_the_index_it_was_made_with() {
    let app = App::new("rebuild");
    let index = EngineIndex::default();
    let first = app.rebuild(&index, &["properNouns"]);
    assert_eq!(read(&index, "出现"), ("Xuất hiện".to_string(), first));

    app.save("phrases", json!({ "出现": "hiện ra" }));
    assert_eq!(read(&index, "出现"), ("Xuất hiện".to_string(), first), "files are not watched");

    let second = app.rebuild(&index, &["properNouns"]);
    assert!(second > first);
    assert_eq!(read(&index, "出现"), ("Hiện ra".to_string(), second));
}

/// The text of a novel in which `often` stands a hundred times and `seldom` once, each on its own.
fn novel(often: [&str; 2], seldom: [&str; 2]) -> String {
    let often = often.map(|word| format!("{word}，").repeat(100));
    let seldom = seldom.map(|word| format!("{word}，"));
    often.concat() + &seldom.concat()
}

/// An app whose one book is `text`, counted. 出现在 can be split two ways with as many entries, and
/// the counts decide.
fn app_with_a_book(label: &str, phrases: Value, text: &str) -> App {
    let app = App::new(label);
    app.save("characters", json!({ "出": "xuất", "在": "tại" }));
    app.save("phrases", phrases);
    fs::write(app.0.join("a.txt"), text).unwrap();
    let books = json!({ "a": { "lastKnownPath": "a.txt" } });
    fs::write(app.0.join("books.json"), books.to_string()).unwrap();
    recount(&app.0, &Library::read(&app.0, &app.0).unwrap()).unwrap().unwrap();
    app
}

#[test]
fn a_rebuild_translates_with_the_count_a_new_entry_was_just_given() {
    let text = "出现".to_string() + &"，出".repeat(10) + &"，现在".repeat(100);
    let app = app_with_a_book("counted", json!({ "出现": "xuất hiện" }), &text);
    let index = EngineIndex::default();

    app.save("phrases", json!({ "出现": "xuất hiện", "现在": "hiện nay" }));
    app.rebuild(&index, &[]);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện tại");
    let rebuilt = app.rebuild_with(&index, &["现在"]);
    assert_eq!(rebuilt.count_error, None);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện nay");
}

#[test]
fn new_entries_that_cannot_be_counted_are_in_the_index_and_the_answer_says_why() {
    let app = App::new("uncounted");
    fs::write(app.0.join("books.json"), "{ not json").unwrap();
    let index = EngineIndex::default();

    let rebuilt = app.rebuild_with(&index, &["出现"]);
    assert_eq!(rebuilt.count_error.as_deref(), Some("Invalid JSON in books.json"));
    assert_eq!(read(&index, "出现"), ("Xuất hiện".to_string(), rebuilt.index_version));
}

#[test]
fn without_new_entries_a_library_that_cannot_be_read_is_no_failure() {
    let app = App::new("none-added");
    fs::write(app.0.join("books.json"), "{ not json").unwrap();
    assert_eq!(app.rebuild_with(&EngineIndex::default(), &[]).count_error, None);
}

#[test]
fn a_launch_recount_changes_no_translation_until_the_next_launch() {
    let phrases = json!({ "出现": "xuất hiện", "现在": "hiện nay" });
    let app = app_with_a_book("launch", phrases, &novel(["出现", "在"], ["出", "现在"]));
    fs::write(app.0.join("a.txt"), novel(["出", "现在"], ["出现", "在"]) + "。").unwrap();
    let index = Arc::new(EngineIndex::default());
    app.rebuild(&index, &[]);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện tại");

    let count = index.recount_at_launch(&app.0, &app.0).unwrap().expect("the novel changed");
    app.rebuild(&index, &[]);
    count().unwrap();
    app.rebuild(&index, &[]);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện tại");
    assert!(index.recount_at_launch(&app.0, &app.0).unwrap().is_none(), "once per launch");

    let next = Arc::new(EngineIndex::default());
    app.rebuild(&next, &[]);
    assert_eq!(read(&next, "出现在").0, "Xuất hiện nay");
    assert!(next.recount_at_launch(&app.0, &app.0).unwrap().is_none(), "nothing changed since");
}

#[test]
fn the_active_list_decides_which_names_and_paired_patterns_are_read() {
    let app = App::new("active");
    app.save("properNouns-f_Book", json!({ "张三": "Trương Tam" }));
    app.save("patterns-f_Book", json!({ "X大人": "X đại nhân" }));
    app.save("characters", json!({ "张": "trương", "三": "ba", "大": "to", "人": "người" }));
    let index = EngineIndex::default();

    app.rebuild(&index, &["properNouns", "properNouns-f_Book"]);
    assert_eq!(read(&index, "张三大人").0, "Trương Tam đại nhân");
    app.rebuild(&index, &["properNouns"]);
    assert_eq!(read(&index, "张三大人").0, "Trương ba to người");
}

#[test]
fn a_dictionary_that_cannot_be_read_is_named_and_left_out() {
    let app = App::new("unread");
    app.write("characters", "{ not json");
    let index = EngineIndex::default();

    let rebuilt = index.rebuild(&app.0, &app.0, &owned(&["properNouns"]), &[]).unwrap();
    assert_eq!(rebuilt.unread, ["characters"]);
    assert_eq!(read(&index, "出现").0, "Xuất hiện");
}

#[test]
fn a_rebuild_that_fails_leaves_the_index_as_it_was() {
    let app = App::new("fails");
    let index = EngineIndex::default();
    assert!(index.translate("出现", Readings::Both).is_err(), "nothing is indexed yet");
    let first = app.rebuild(&index, &["properNouns"]);

    assert!(index.rebuild(&app.0, &app.0, &owned(&["properNouns-../../secret"]), &[]).is_err());
    for id in ["patterns", "phrases", "characters", "punctuation"] {
        app.write(id, "{ not json");
    }
    assert!(index.rebuild(&app.0, &app.0, &[], &[]).is_err());
    assert_eq!(read(&index, "出现"), ("Xuất hiện".to_string(), first));
}

#[test]
fn a_result_goes_out_as_flat_json() {
    let app = App::new("json");
    let index = EngineIndex::default();
    let version = app.rebuild(&index, &[]);

    let result = serde_json::to_value(index.translate("出现", Readings::CharacterOnly).unwrap()).unwrap();
    assert_eq!(result["indexVersion"], json!(version));
    assert_eq!(result["full"], Value::Null);
    // No characters dictionary here, so each stays as it is.
    assert_eq!(result["characterOnly"]["text"], json!("出 现"));
}
