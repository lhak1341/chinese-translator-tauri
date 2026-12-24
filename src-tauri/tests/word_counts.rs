//! Counting words over a temporary folder of novels and dictionaries (spec #153, "Word counts").

// Fixtures go straight to a temp dir; a torn one fails the test, not a user.
#![allow(clippy::disallowed_methods)]

use std::fs;
use std::path::PathBuf;

use chinese_translator_tauri_lib::engine::Counts;
use chinese_translator_tauri_lib::word_counts::{
    load, novels, recount, Library, Novel, WordCounts, FILE_NAME, LARGE,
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
            app.save(id, dictionary.clone());
        }
        app
    }

    fn save(&self, id: &str, dictionary: Value) {
        let path = self.0.join("dictionaries").join(format!("{id}.json"));
        fs::write(path, dictionary.to_string()).unwrap();
    }

    fn library(&self) -> PathBuf {
        self.0.join("library")
    }

    fn holding(&self, novels: &[Novel]) -> Library {
        Library { folder: self.library(), novels: novels.to_vec() }
    }

    fn novel(&self, file_name: &str, text: &str) -> Novel {
        fs::write(self.library().join(file_name), text).unwrap();
        listed(file_name)
    }

    fn recount(&self, novels: &[Novel]) -> Option<Counts> {
        recount(&self.0, &self.holding(novels)).unwrap()
    }

    fn count_added(&self, counts: &WordCounts, novels: &[Novel], added: &[&str]) {
        let added: Vec<String> = added.iter().map(|key| key.to_string()).collect();
        counts.count_added(&self.0, self.holding(novels), &added).unwrap();
    }

    /// The recount of a launch, from beginning to end. Whether there was one.
    fn launch(&self, counts: &WordCounts, novels: &[Novel]) -> bool {
        let recount = counts.prepare_launch_recount(&self.0, self.holding(novels)).unwrap();
        let is_due = recount.is_some();
        recount.into_iter().for_each(|r| counts.finish_launch_recount(&self.0, r).unwrap());
        is_due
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
fn a_dictionary_that_cannot_be_read_stops_the_count() {
    let app = App::new("damaged", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好")];
    let old = app.recount(&novels);
    fs::write(app.0.join("dictionaries/phrases.json"), "{").unwrap();
    assert!(recount(&app.0, &app.holding(&novels)).is_err());
    assert_eq!(load(&app.0), old);
}

/// The app's half is `BookActiveNames.parity.test.ts`.
#[test]
fn a_record_gives_the_names_the_app_reads_its_book_with() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../src/test/fixtures/book-active-names.json")).unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let mut record = case["record"].clone();
        record["lastKnownPath"] = json!("a.txt");
        let read = novels(json!({ "a": record }).as_object().unwrap());
        assert_eq!(json!(read[0].active), case["active"], "{}", case["name"]);
    }
}

#[test]
fn a_record_gives_the_file_and_encoding_of_its_novel() {
    let records = json!({
        "a": { "lastKnownPath": "a.txt", "encodingLabel": "GBK" },
        "b": { "lastKnownPath": "b.txt", "encodingLabel": "" },
        "c": { "lastKnownPath": "" },
    });
    let read = novels(records.as_object().unwrap());
    let read: Vec<_> =
        read.iter().map(|n| (n.file_name.as_str(), n.encoding_label.as_deref())).collect();
    assert_eq!(read, [("a.txt", Some("GBK")), ("b.txt", None)]);
}

#[test]
fn the_library_is_the_one_the_app_s_own_files_name() {
    let app = App::new("library", json!({}));
    let default = app.0.join("default");
    let read = || Library::read(&app.0, &default);
    assert_eq!(read().unwrap().folder, default);
    assert_eq!(read().unwrap().novels, []);

    fs::write(app.0.join("config.json"), json!({ "libraryPath": "/novels" }).to_string()).unwrap();
    fs::write(app.0.join("books.json"), json!({ "a": { "lastKnownPath": "a.txt" } }).to_string())
        .unwrap();
    assert_eq!(read().unwrap().folder, PathBuf::from("/novels"));
    assert_eq!(read().unwrap().novels[0].file_name, "a.txt");

    fs::write(app.0.join("config.json"), "{").unwrap();
    assert!(read().is_err(), "a damaged file is not an empty library");
}

/// New entries of every kind, in the lines where each is hard to see.
#[test]
fn an_added_entry_has_the_count_a_full_recount_gives_it() {
    let characters = json!({ "出": "xuất", "现": "hiện", "在": "tại", "金": "kim", "人": "người" });
    let app = App::new("added", json!({
        "characters": characters,
        "phrases": { "现在": "hiện tại" },
        "patterns": { "X大人": "X đại nhân" },
    }));
    let mut bound = app.novel("a.txt", "出现在\n他出现\n他出 现\n\u{f90a}人来\n金·人\n这种大人\n无关");
    bound.active = vec!["properNouns-f_a".to_string()];
    let novels = [bound, app.novel("b.txt", "出现出现\n金人金·人")];
    app.recount(&novels);
    let counts = WordCounts::default();
    assert_eq!(counts.current(&app.0).pattern_text["大人"], 1);

    app.save("phrases", json!({ "现在": "hiện tại", "出现": "xuất hiện", "大人": "đại nhân", "没有": "không" }));
    app.save("properNouns-f_a", json!({ "金人": "Kim Nhân", "金·人": "Kim Nhân" }));
    app.save("patterns-f_a", json!({ "这种X": "loại X này" }));
    let added = ["出现", "大人", "没有", "金人", "金·人", "这种X"];
    app.count_added(&counts, &novels, &added);

    let now = counts.current(&app.0);
    assert_eq!(load(&app.0).as_ref(), Some(&now), "the next launch has them too");
    // 出现在 can be split two ways. 出 现 is 出现 with a space in it.
    assert_eq!(now.entries["出现"], 4);
    assert_eq!(now.entries["大人"], 1);
    assert_eq!(now.entries.get("没有"), None);
    // The other novel is read without the names of this one.
    assert_eq!((now.entries["金人"], now.entries["金·人"]), (1, 1));
    // Fixed text that became an entry is no longer counted wherever it stands.
    assert_eq!(now.pattern_text, [("这种".to_string(), 1)].into());

    let full = app.recount(&novels).unwrap();
    for text in ["出现", "大人", "没有", "金人", "金·人"] {
        assert_eq!(now.entries.get(text), full.entries.get(text), "{text}");
    }
    assert_eq!(now.pattern_text, full.pattern_text);
}

#[test]
fn a_name_is_counted_in_the_novels_read_with_its_dictionary() {
    let app = App::new("name", json!({ "characters": { "王": "vương", "五": "ngũ" } }));
    let mut bound = app.novel("a.txt", "王五");
    bound.active = vec!["properNouns-f_a".to_string()];
    let novels = [bound, app.novel("b.txt", "王五王五")];
    app.recount(&novels);
    let counts = WordCounts::default();
    app.save("properNouns-f_a", json!({ "王五": "Vương Ngũ" }));
    app.count_added(&counts, &novels, &["王五"]);
    assert_eq!(counts.current(&app.0).entries["王五"], 1);
}

#[test]
fn counting_an_added_entry_leaves_every_other_count_and_keeps_the_total_their_sum() {
    let app = App::new("others", json!({ "characters": { "出": "xuất", "现": "hiện" } }));
    let novels = [app.novel("a.txt", "出现出")];
    app.recount(&novels);
    let counts = WordCounts::default();
    app.save("phrases", json!({ "出现": "xuất hiện" }));
    for _ in 0..2 {
        app.count_added(&counts, &novels, &["出现"]);
        assert_eq!(
            Some(counts.current(&app.0)),
            self::counts(json!({ "total": 4, "entries": { "出": 2, "现": 1, "出现": 1 } })),
        );
    }
}

#[test]
fn a_large_import_counts_everything_again_and_is_used_at_once() {
    let app = App::new("large", json!({ "characters": { "出": "xuất", "现": "hiện" } }));
    let novels = [app.novel("a.txt", "出现出")];
    app.recount(&novels);
    let counts = WordCounts::default();
    counts.current(&app.0);
    let mut phrases = json!({ "出现": "xuất hiện" });
    let more: Vec<String> = (0..LARGE).map(|n| format!("无{n}")).collect();
    for key in &more {
        phrases[key] = json!("x");
    }
    app.save("phrases", phrases);

    let mut added: Vec<&str> = more.iter().map(String::as_str).collect();
    added.push("出现");
    app.count_added(&counts, &novels, &added);
    let full = self::counts(json!({ "total": 2, "entries": { "出": 1, "出现": 1 } }));
    assert_eq!(Some(counts.current(&app.0)), full);
    assert_eq!(load(&app.0), full);
}

#[test]
fn added_entries_keep_their_counts_when_no_novel_can_be_read() {
    let app = App::new("unreadable", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好好")];
    let old = app.recount(&novels);
    let counts = WordCounts::default();
    fs::remove_file(app.library().join("a.txt")).unwrap();
    app.count_added(&counts, &novels, &["好"]);
    assert_eq!(Some(counts.current(&app.0)), old);
    assert_eq!(load(&app.0), old);
}

#[test]
fn the_launch_recount_is_for_the_next_launch() {
    let app = App::new("launch", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好")];
    let first = WordCounts::default();
    assert!(app.launch(&first, &novels), "there is no file yet");
    assert_eq!(first.current(&app.0), Counts::default());

    app.novel("a.txt", "好好");
    let second = WordCounts::default();
    assert!(app.launch(&second, &novels));
    assert_eq!(second.current(&app.0).total, 1);
    assert_eq!(WordCounts::default().current(&app.0).total, 2);

    app.novel("a.txt", "好好好");
    assert!(!app.launch(&second, &novels), "once per run of the app");
}

#[test]
fn the_launch_recount_runs_only_when_dictionaries_or_novels_changed() {
    let app = App::new("due", json!({ "characters": { "好": "tốt" } }));
    let novel = app.novel("a.txt", "好");
    let is_due = |novels: &[Novel]| app.launch(&WordCounts::default(), novels);
    assert!(is_due(std::slice::from_ref(&novel)));
    assert!(!is_due(std::slice::from_ref(&novel)));

    app.save("characters", json!({ "好": { "translation": "hay", "semanticType": "x" } }));
    assert!(!is_due(std::slice::from_ref(&novel)), "a translation counts nothing");
    app.save("characters", json!({ "好": "hay", "人": "người" }));
    assert!(is_due(std::slice::from_ref(&novel)), "a new entry");

    app.save("characters", json!({ "好": "hay", "大": "to" }));
    assert!(is_due(std::slice::from_ref(&novel)), "one entry for another");

    app.novel("a.txt", "好人");
    assert!(is_due(std::slice::from_ref(&novel)), "a changed novel");
    let bound = Novel { active: vec!["properNouns-f_a".to_string()], ..novel.clone() };
    assert!(is_due(std::slice::from_ref(&bound)), "other names");
    let both = [bound, app.novel("b.txt", "人")];
    assert!(is_due(&both), "a new novel");
    assert!(!is_due(&both));

    fs::write(app.0.join(FILE_NAME), "{\"total\":").unwrap();
    assert!(is_due(&both), "a damaged file");
    fs::write(app.0.join(FILE_NAME), json!({ "total": 1, "entries": { "人": 1 } }).to_string()).unwrap();
    assert!(is_due(&both), "a file that does not say what it was counted from");
}

#[test]
fn an_entry_added_while_the_launch_recount_runs_is_in_its_result() {
    let app = App::new("race", json!({ "characters": { "好": "tốt", "人": "người" } }));
    let novels = [app.novel("a.txt", "好人\n好")];
    app.recount(&novels);
    app.novel("b.txt", "好");
    let more = [novels[0].clone(), listed("b.txt")];
    let counts = WordCounts::default();
    let recount = counts.prepare_launch_recount(&app.0, app.holding(&more)).unwrap().unwrap();
    app.save("phrases", json!({ "好人": "người tốt" }));
    app.count_added(&counts, &more, &["好人"]);
    counts.finish_launch_recount(&app.0, recount).unwrap();

    let next = load(&app.0).unwrap();
    assert_eq!(next.entries["好人"], 1);
    assert_eq!(next.entries["好"], 3, "from the recount");
    assert_eq!(counts.current(&app.0).entries["好"], 2, "from the last launch");
    assert!(app.launch(&WordCounts::default(), &more), "the entries beside it are out of date");
}

#[test]
fn a_launch_recount_does_not_replace_a_later_full_one() {
    let app = App::new("later", json!({ "characters": { "好": "tốt", "人": "người" } }));
    let novels = [app.novel("a.txt", "好人")];
    let counts = WordCounts::default();
    let recount = counts.prepare_launch_recount(&app.0, app.holding(&novels)).unwrap().unwrap();
    app.save("phrases", json!({ "好人": "người tốt" }));
    let added = vec!["好人"; LARGE + 1];
    app.count_added(&counts, &novels, &added);
    counts.finish_launch_recount(&app.0, recount).unwrap();
    assert_eq!(load(&app.0), self::counts(json!({ "total": 1, "entries": { "好人": 1 } })));
}

/// One count alone would make its entry win every tie.
#[test]
fn without_counts_an_added_entry_gets_none() {
    let app = App::new("alone", json!({ "characters": { "好": "tốt" } }));
    let novels = [app.novel("a.txt", "好")];
    let counts = WordCounts::default();
    app.count_added(&counts, &novels, &["好"]);
    assert_eq!(counts.current(&app.0), Counts::default());
    assert_eq!(load(&app.0), None);
}
