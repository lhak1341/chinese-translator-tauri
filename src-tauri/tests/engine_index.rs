//! The index the running app translates with, over a temporary app data folder (spec #153,
//! section 5).

// Fixtures go straight to a temp dir; a torn one fails the test, not a user.
#![allow(clippy::disallowed_methods)]

use std::fs;
use std::path::PathBuf;

use chinese_translator_tauri_lib::engine::Readings;
use chinese_translator_tauri_lib::engine_index::EngineIndex;
use chinese_translator_tauri_lib::word_counts::{recount, Library, Novel};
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
        let active: Vec<String> = active.iter().map(|id| id.to_string()).collect();
        index.rebuild(&self.0, &active).unwrap().index_version
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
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

/// 出现在 can be split two ways with as many entries, and the longer first word leads.
#[test]
fn a_rebuild_translates_with_the_count_a_new_entry_was_just_given() {
    let app = App::new("counted");
    app.save("characters", json!({ "出": "xuất", "在": "tại" }));
    app.save("phrases", json!({ "出现": "xuất hiện" }));
    let text = "出现".to_string() + &"，出".repeat(10) + &"，现在".repeat(100);
    fs::write(app.0.join("a.txt"), text).unwrap();
    let novel = Novel { file_name: "a.txt".to_string(), encoding_label: None, active: vec![] };
    let library = Library { folder: app.0.clone(), novels: vec![novel] };
    recount(&app.0, &library).unwrap().unwrap();
    let index = EngineIndex::default();

    app.save("phrases", json!({ "出现": "xuất hiện", "现在": "hiện nay" }));
    app.rebuild(&index, &[]);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện tại");
    index.counts.count_added(&app.0, library, &["现在".to_string()]).unwrap();
    app.rebuild(&index, &[]);
    assert_eq!(read(&index, "出现在").0, "Xuất hiện nay");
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

    let rebuilt = index.rebuild(&app.0, &["properNouns".to_string()]).unwrap();
    assert_eq!(rebuilt.unread, ["characters"]);
    assert_eq!(read(&index, "出现").0, "Xuất hiện");
}

#[test]
fn a_rebuild_that_fails_leaves_the_index_as_it_was() {
    let app = App::new("fails");
    let index = EngineIndex::default();
    assert!(index.translate("出现", Readings::Both).is_err(), "nothing is indexed yet");
    let first = app.rebuild(&index, &["properNouns"]);

    assert!(index.rebuild(&app.0, &["properNouns-../../secret".to_string()]).is_err());
    for id in ["patterns", "phrases", "characters", "punctuation"] {
        app.write(id, "{ not json");
    }
    assert!(index.rebuild(&app.0, &[]).is_err());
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
