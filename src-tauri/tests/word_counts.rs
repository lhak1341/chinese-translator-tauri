//! Counting words over a temporary folder of novels and dictionaries (spec #153, "Word counts").

// Fixtures go straight to a temp dir; a torn one fails the test, not a user.
#![allow(clippy::disallowed_methods)]

use std::fs;
use std::path::PathBuf;

use chinese_translator_tauri_lib::engine::Counts;
use chinese_translator_tauri_lib::word_counts::{
    load, load_or_count, novels, recount, Novel, FILE_NAME,
};
use serde_json::{json, Value};

/// An app data folder with a library inside it, deleted at the end.
struct App(PathBuf);

impl App {
    fn new(label: &str, dictionaries: Value) -> Self {
        let app = App(std::env::temp_dir().join(format!("word-counts-{label}-{}", std::process::id())));
        let _ = fs::remove_dir_all(&app.0);
        fs::create_dir_all(app.0.join("dictionaries")).unwrap();
        fs::create_dir_all(app.library()).unwrap();
        for (id, dictionary) in dictionaries.as_object().unwrap() {
            let path = app.0.join("dictionaries").join(format!("{id}.json"));
            fs::write(path, dictionary.to_string()).unwrap();
        }
        app
    }

    fn library(&self) -> PathBuf {
        self.0.join("library")
    }

    fn novel(&self, file_name: &str, text: &str) -> Novel {
        fs::write(self.library().join(file_name), text).unwrap();
        listed(file_name)
    }

    fn recount(&self, novels: &[Novel]) -> Option<Counts> {
        recount(&self.0, &self.library(), novels).unwrap()
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A novel the records list, whether or not its file is there.
fn listed(file_name: &str) -> Novel {
    Novel {
        file_name: file_name.to_string(),
        encoding_label: Some("UTF-8".to_string()),
        active: vec!["properNouns".to_string()],
    }
}

fn counts(value: Value) -> Option<Counts> {
    Some(serde_json::from_value(value).unwrap())
}

#[test]
fn an_entry_is_counted_only_where_every_fewest_entries_split_has_it() {
    let app = App::new("certain", json!({
        "phrases": { "出现": "xuất hiện", "现在": "hiện tại" },
        "characters": { "出": "xuất", "现": "hiện", "在": "tại", "他": "hắn" },
    }));
    // 出现|在 and 出|现在 have as many entries: neither is certain, while 他 is in both.
    let novel = app.novel("a.txt", "他出现在\n他出现，现在");
    assert_eq!(
        app.recount(&[novel]),
        counts(json!({ "total": 4, "entries": { "他": 2, "出现": 1, "现在": 1 } }))
    );
}

#[test]
fn the_file_holds_only_dictionary_text_and_numbers() {
    let app = App::new("file", json!({
        "phrases": { "弟子": "đệ tử", "三十": "ba mươi" },
        "characters": { "的": "của", "看": "nhìn" },
        "patterns": { "第#名X": "X hạng #", "X的大Y": "Y lớn của X", "看X": "nhìn X" },
        "patterns-f_other": { "这种X": "loại X này" },
        "properNouns": { "王五": "Vương Ngũ" },
        "properNouns-f_other": { "王五看": "Sai" },
    }));
    // 龘 is in no dictionary. 三十 is an entry and a number: its count is its own.
    let novel = app.novel("a.txt", "王五看弟子的大名，龘二十五弟子三十\n这种第第abc");
    let counted = app.recount(&[novel]);
    assert_eq!(
        counted,
        counts(json!({
            "total": 7,
            "numbers": 1,
            "entries": { "王五": 1, "看": 1, "弟子": 2, "的": 1, "三十": 1 },
            // 看 has its own count as an entry; 的大 and the rest are entries nowhere.
            "patternText": { "第": 2, "名": 1, "的大": 1, "这种": 1 },
        }))
    );
    assert_eq!(load(&app.0), counted);
}

#[test]
fn a_novel_is_counted_with_its_own_active_names() {
    let app = App::new("active", json!({
        "characters": { "王": "vương", "五": "ngũ" },
        "properNouns-f_a": { "王五": "Vương Ngũ" },
    }));
    let mut bound = app.novel("a.txt", "王五");
    bound.active = vec!["properNouns-f_a".to_string()];
    let other = app.novel("b.txt", "王五");
    assert_eq!(
        app.recount(&[bound, other]),
        counts(json!({ "total": 3, "entries": { "王五": 1, "王": 1, "五": 1 } }))
    );
}

/// As a translation reads it, so the counts are of entries it can choose.
#[test]
fn a_character_that_is_not_nfc_counts_as_its_nfc_form() {
    let app = App::new("nfc", json!({ "characters": { "金": "kim" } }));
    let novel = app.novel("a.txt", "金\u{f90a}");
    assert_eq!(app.recount(&[novel]), counts(json!({ "total": 2, "entries": { "金": 2 } })));
}

#[test]
fn a_novel_that_cannot_be_read_is_left_out() {
    let app = App::new("missing", json!({ "characters": { "好": "tốt" } }));
    let gbk = Novel { encoding_label: Some("GBK".to_string()), ..listed("gbk.txt") };
    fs::write(app.library().join("gbk.txt"), [0xBA, 0xC3]).unwrap(); // 好
    let outside = listed("../a.txt");
    assert_eq!(
        app.recount(&[listed("gone.txt"), gbk, outside]),
        counts(json!({ "total": 1, "entries": { "好": 1 } }))
    );
}

#[test]
fn the_old_counts_stay_when_no_novel_can_be_read() {
    let app = App::new("none", json!({ "characters": { "好": "tốt" } }));
    assert_eq!(app.recount(&[listed("gone.txt")]), None);
    assert!(!app.0.join(FILE_NAME).exists(), "nothing counted is not a count of zero");

    let old = app.recount(&[app.novel("a.txt", "好好")]);
    fs::remove_file(app.library().join("a.txt")).unwrap();
    assert_eq!(app.recount(&[listed("a.txt")]), None);
    assert_eq!(load(&app.0), old);

    assert_eq!(app.recount(&[app.novel("empty.txt", "")]), None);
    assert_eq!(load(&app.0), old, "an empty novel is no better than none");
}

#[test]
fn the_file_is_rebuilt_when_missing_or_damaged_and_read_otherwise() {
    let app = App::new("rebuilt", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好")];
    let get = || load_or_count(&app.0, &app.library(), &novels).unwrap();
    let first = get();
    assert_eq!(first.total, 1);

    app.novel("a.txt", "好好");
    assert_eq!(get(), first, "a stored count is not taken again");

    fs::write(app.0.join(FILE_NAME), "{\"total\":").unwrap();
    assert_eq!(get().total, 2);
    fs::remove_file(app.0.join(FILE_NAME)).unwrap();
    assert_eq!(get().total, 2);
    assert!(app.0.join(FILE_NAME).exists());
}

#[test]
fn a_dictionary_that_cannot_be_read_stops_the_count() {
    let app = App::new("damaged", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好")];
    let old = app.recount(&novels);
    fs::write(app.0.join("dictionaries/phrases.json"), "{").unwrap();
    assert!(recount(&app.0, &app.library(), &novels).is_err());
    assert_eq!(load(&app.0), old);
}

#[test]
fn a_record_gives_the_names_its_book_is_read_with() {
    let records = json!({
        "a": {
            "lastKnownPath": "a.txt",
            "encodingLabel": "GBK",
            "binding": { "fictionDictionary": "properNouns-f_a" },
            "dictionarySet": { "activeProperNouns": ["properNouns-_x", "properNouns-f_old"] },
        },
        "b": { "lastKnownPath": "b.txt", "encodingLabel": "", "binding": null, "dictionarySet": null },
        "c": { "lastKnownPath": "" },
    });
    let novel = |file_name: &str, label: Option<&str>, active: &[&str]| Novel {
        file_name: file_name.to_string(),
        encoding_label: label.map(str::to_string),
        active: active.iter().map(|id| id.to_string()).collect(),
    };
    assert_eq!(
        novels(records.as_object().unwrap()),
        [
            novel("a.txt", Some("GBK"), &["properNouns-_x", "properNouns-f_a"]),
            novel("b.txt", None, &["properNouns"]),
        ]
    );
}
