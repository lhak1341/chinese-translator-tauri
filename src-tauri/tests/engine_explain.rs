//! The explain request (spec #153, section 1): what lost, and the step that decided. Most
//! texts are those of the shared case list, so the answers explain translations that are pinned there.

use chinese_translator_tauri_lib::engine::{
    Counts, Engine, Explanation, LostEntry, LostSplit, Readings, ReadingScore, Span, Step,
};
use serde_json::{json, Value};

const CASES: &str = include_str!("../../src/test/fixtures/engine-cases.json");

fn cases() -> Vec<Value> {
    let list: Value = serde_json::from_str(CASES).unwrap();
    list["cases"].as_array().unwrap().clone()
}

fn engine(case: &Value) -> Engine {
    let active = case["active"].as_array().map_or(vec!["properNouns"], |ids| {
        ids.iter().map(|id| id.as_str().unwrap()).collect()
    });
    let counts = case.get("counts").map_or(Counts::default(), |counts| {
        serde_json::from_value(counts.clone()).unwrap()
    });
    Engine::new(case["dictionaries"].as_object().unwrap(), &active, counts)
}

/// A case's text and its explanation.
fn explained(name: &str) -> (String, Explanation) {
    let cases = cases();
    let case = cases.iter().find(|case| case["name"] == name).expect("a case of this name");
    let text = case["text"].as_str().unwrap();
    (text.to_string(), engine(case).explain(text))
}

/// For texts whose characters are one UTF-16 unit each.
fn source(text: &str, span: &Span) -> String {
    text.chars().skip(span.source.start).take(span.source.end - span.source.start).collect()
}

/// The splits, as their entries joined, with the entries of each side.
fn splits(text: &str, explanation: &Explanation) -> Vec<(String, usize, usize, Step)> {
    let entries = |lost: &LostSplit| {
        lost.spans.iter().map(|span| source(text, span)).collect::<Vec<_>>().join("+")
    };
    let splits = explanation.splits.iter();
    splits.map(|lost| (entries(lost), lost.score.entries, lost.won.entries, lost.step)).collect()
}

/// An entry with what fills it: `X的Y(牙医,秘密)`.
fn entry(text: &str, span: &Span) -> String {
    let key = span.origin.as_ref().map_or("", |origin| &origin.key);
    if span.variables.is_empty() {
        return key.to_string();
    }
    let fillings: Vec<String> = span
        .variables
        .iter()
        .map(|v| text.chars().skip(v.source.start).take(v.source.end - v.source.start).collect())
        .collect();
    format!("{key}({})", fillings.join(","))
}

/// The readings of patterns that lost over the whole text, each with the one that won.
fn readings(text: &str, explanation: &Explanation) -> Vec<(String, String, Step)> {
    let whole = |lost: &&LostEntry| lost.scores.is_some() && source(text, &lost.entry) == text;
    let lost = explanation.entries.iter().filter(whole);
    lost.map(|lost| (entry(text, &lost.entry), entry(text, &lost.won), lost.step)).collect()
}

fn owned<const N: usize>(list: [(&str, &str, Step); N]) -> Vec<(String, String, Step)> {
    list.map(|(lost, won, step)| (lost.to_string(), won.to_string(), step)).to_vec()
}

/// Every case: the same result as the translation request, and losing splits that are splits.
#[test]
fn an_explanation_agrees_with_the_translation() {
    for case in cases() {
        let (name, text) = (&case["name"], case["text"].as_str().unwrap());
        let engine = engine(&case);
        let explanation = engine.explain(text);
        assert_eq!(explanation.translation, engine.translate(text, Readings::Both), "{name}");

        let chosen = &explanation.translation.full.as_ref().unwrap().spans;
        for lost in &explanation.splits {
            let (start, end) = (lost.source.start, lost.source.end);
            let mut at = start;
            for span in &lost.spans {
                assert_eq!(span.source.start, at, "{name}: a gap in {lost:?}");
                at = span.source.end;
            }
            assert_eq!(at, end, "{name}");
            let stretch: Vec<&Span> = chosen
                .iter()
                .filter(|span| start <= span.source.start && span.source.end <= end)
                .collect();
            assert_eq!(stretch[0].source.start, start, "{name}: {lost:?}");
            assert_eq!(stretch[stretch.len() - 1].source.end, end, "{name}: {lost:?}");
            assert_ne!(stretch[0].source, lost.spans[0].source, "{name}: starts too early");
            let (own, won) = (lost.score, lost.won);
            let is_right = match lost.step {
                Step::FewerEntries => won.entries < own.entries,
                Step::WordCounts => won.entries == own.entries && won.words < own.words,
                Step::LongerFirstEntry => {
                    won.entries == own.entries
                        && (won.words - own.words).abs() < 1e-5
                        && stretch[0].source.end > lost.spans[0].source.end
                }
                _ => false,
            };
            assert!(is_right, "{name}: {lost:?}");
        }
        for lost in &explanation.entries {
            assert_eq!(lost.entry.source, lost.won.source, "{name}");
            // The one that won does not lose to another by the same steps.
            let again = explanation.entries.iter().any(|other| {
                other.scores.is_some() == lost.scores.is_some() && other.entry == lost.won
            });
            assert!(!again, "{name}: {lost:?}");
        }
    }
}

/// 两 in a losing split is written as it would be in the text: `lượng` right after a number, in the
/// split itself or before it.
#[test]
fn a_losing_split_reads_the_tael_after_a_number() {
    let engine = |phrases: Value| {
        let dictionaries = json!({ "phrases": phrases, "characters": { "两": "lưỡng" } });
        Engine::new(dictionaries.as_object().unwrap(), &[], Counts::default())
    };
    let losing = |engine: Engine, text: &str, entries: &str| -> Vec<Option<String>> {
        let explanation = engine.explain(text);
        let found = splits(text, &explanation).iter().position(|split| split.0 == entries);
        let lost = &explanation.splits[found.expect("a losing split of these entries")];
        lost.spans.iter().map(|span| span.translation.clone()).collect()
    };
    let some = |words: [&str; 2]| words.map(|word| Some(word.to_string())).to_vec();

    let inside = losing(engine(json!({ "五百两": "năm trăm" })), "五百两", "五百+两");
    assert_eq!(inside, some(["500", "lượng"]));
    let people = json!({ "两人": "hai người", "人们": "mọi người" });
    assert_eq!(losing(engine(people.clone()), "五百两人们", "两+人们"), some(["lượng", "mọi người"]));
    assert_eq!(losing(engine(people), "五两人们", "两+人们"), some(["lưỡng", "mọi người"]));
}

#[test]
fn a_translation_carries_no_losers() {
    let dictionaries = json!({ "phrases": { "研究": "a", "研究生": "b", "生命": "c" } });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &[], Counts::default());
    assert!(!engine.explain("研究生命").splits.is_empty());
    let translation = serde_json::to_value(engine.translate("研究生命", Readings::Both)).unwrap();
    let keys = |value: &Value| value.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
    assert_eq!(keys(&translation), ["characterOnly", "full"]);
    for reading in ["characterOnly", "full"] {
        assert_eq!(keys(&translation[reading]), ["spans", "text"]);
        for span in translation[reading]["spans"].as_array().unwrap() {
            let fields = ["kind", "origin", "output", "source", "translation", "variables"];
            assert_eq!(keys(span), fields);
        }
    }
}

/// Every candidate is in a losing split, also one that starts inside a chosen entry.
#[test]
fn a_split_with_more_entries_loses() {
    let (text, explanation) = explained("the fewest entries win, not the longest entry");
    let want = [("甲+乙丙丁戊+己".to_string(), 3, 2, Step::FewerEntries)];
    assert_eq!(splits(&text, &explanation), want);
}

/// 甲乙 and 丙丁 both lost, in the same split.
#[test]
fn a_split_with_two_losing_candidates_is_listed_once() {
    let dictionaries = json!({ "phrases": { "甲乙": "a", "丙丁": "b", "甲乙丙丁": "c" } });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &[], Counts::default());
    let explanation = engine.explain("甲乙丙丁");
    let want = [("甲乙+丙丁".to_string(), 2, 1, Step::FewerEntries)];
    assert_eq!(splits("甲乙丙丁", &explanation), want);
}

#[test]
fn word_counts_decide_between_splits_with_as_many_entries() {
    let (text, explanation) =
        explained("word counts: a split that is much likelier wins over the longer first word");
    let lost = explanation.splits.iter().find(|lost| lost.step == Step::WordCounts).unwrap();
    assert_eq!(source(&text, &lost.spans[0]), "研究生");
    // −ln(100.5/1000) − ln(10.5/1000) − 3, and 2 × −ln(100.5/1000) − 2.
    assert!((lost.score.words - 3.8540).abs() < 1e-3, "{:?}", lost.score);
    assert!((lost.won.words - 2.5952).abs() < 1e-3, "{:?}", lost.won);
}

/// The score counts places from where the stretch starts, so the same choice later in a text has the
/// same score.
#[test]
fn a_score_does_not_depend_on_what_comes_before() {
    let dictionaries = json!({ "phrases": { "研究": "a", "研究生": "b", "生命": "c" } });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &[], Counts::default());
    for text in ["研究生命", "好好好研究生命"] {
        let explanation = engine.explain(text);
        let lost = explanation.splits.iter().find(|lost| lost.step == Step::WordCounts).unwrap();
        assert_eq!((lost.score.words, lost.won.words), (-2.0, -3.0), "{text}");
    }
}

#[test]
fn the_longer_first_entry_decides_a_tie_between_splits() {
    let (text, explanation) =
        explained("word counts: with the counts and the lean even, the longer first entry wins");
    let lost = splits(&text, &explanation);
    let tied = lost.iter().find(|(entries, ..)| entries == "甲乙+丙丁戊+己").unwrap();
    assert_eq!((tied.1, tied.2, tied.3), (3, 3, Step::LongerFirstEntry));
}

#[test]
fn a_candidate_for_the_same_text_loses_by_its_kind() {
    let dictionaries = json!({
        "patterns": { "大招": "Pattern", "大X": "X lớn" },
        "properNouns": { "大招": "Ultimate", "招": "Chiêu", "三十": "Tam Thập" },
        "phrases": { "大招": "Đại chiêu", "三十": "ba mươi", "好": "hay" },
        "characters": { "大": "đại", "招": "chiêu", "好": "hảo" },
    });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &["properNouns"], Counts::default());
    let lost = |text: &str| -> Vec<Value> {
        let whole = |lost: &&LostEntry| lost.scores.is_none() && source(text, &lost.entry) == text;
        let explanation = engine.explain(text);
        let lost = explanation.entries.iter().filter(whole);
        lost.map(|lost| {
            assert_eq!(lost.step, Step::KindOrder);
            json!([lost.entry.kind, lost.entry.translation, lost.won.kind, lost.won.translation])
        })
        .collect()
    };
    assert_eq!(
        lost("大招"),
        [
            json!(["name", "Ultimate", "pattern", "Pattern"]),
            json!(["phrase", "Đại chiêu", "pattern", "Pattern"]),
        ]
    );
    assert_eq!(
        lost("三十"),
        [
            json!(["number", "30", "name", "Tam Thập"]),
            json!(["phrase", "ba mươi", "name", "Tam Thập"]),
        ]
    );
    assert_eq!(lost("好"), [json!(["character", "hảo", "phrase", "hay"])]);
}

#[test]
fn each_step_between_readings_is_named() {
    for (name, want) in [
        (
            "of two patterns over the same text, the one made of fewer entries wins",
            owned([("X的Y(牙医,秘密)", "X的秘密(牙医)", Step::FewerEntries)]),
        ),
        (
            "with as many entries, the reading whose patterns spell out more characters wins",
            owned([("X的Y(牙医,好秘密)", "X的好Y(牙医,秘密)", Step::SpelledOut)]),
        ),
        (
            "a title stays next to its name",
            owned([("X先生(尊敬的战士)", "尊敬的X(战士先生)", Step::TitleNextToName)]),
        ),
        (
            "X的Y wraps 这种X",
            owned([("这种X(战马的消耗)", "X的Y(这种战马,消耗)", Step::VariableFirst)]),
        ),
        (
            "readings still tied: the pattern whose key sorts first goes outside",
            owned([("X的Y(牙医,弟子之书)", "X之Y(牙医的弟子,书)", Step::FixedOrder)]),
        ),
        (
            "one pattern read twice: the first variable takes a word, not a pattern",
            owned([("X的Y(牙医的战士,弟子)", "X的Y(牙医,战士的弟子)", Step::FixedOrder)]),
        ),
        // The first two are both X的消耗 around 这战马: the step is the one between 这X and X马 inside it.
        (
            "the steps hold inside a variable, whatever type each reading has",
            owned([
                ("X的消耗(这战马)", "X的消耗(这战马)", Step::VariableFirst),
                ("这X(战马的消耗)", "X的消耗(这战马)", Step::VariableFirst),
            ]),
        ),
    ] {
        let (text, explanation) = explained(name);
        assert_eq!(readings(&text, &explanation), want, "{name}");
    }
}

#[test]
fn more_variables_is_a_step_of_its_own() {
    let name = "of two patterns that start with a variable, the one with more variables goes outside";
    let (text, explanation) = explained(name);
    assert!(readings(&text, &explanation).iter().any(|(.., step)| *step == Step::MoreVariables));
}

#[test]
fn a_losing_reading_has_its_score() {
    let (text, explanation) =
        explained("between readings, fewer entries come before more characters spelled out");
    let is_whole = |lost: &&LostEntry| lost.scores.is_some() && source(&text, &lost.entry) == text;
    let lost = explanation.entries.iter().find(is_whole).unwrap();
    assert_eq!(lost.step, Step::FewerEntries);
    let scores = lost.scores.unwrap();
    assert_eq!(scores.lost, ReadingScore { entries: 3, spelled_out: 2 });
    assert_eq!(scores.won, ReadingScore { entries: 2, spelled_out: 1 });
}

/// A losing name that is one mark: a mark by itself is no entry, so it has fewer.
#[test]
fn a_name_that_is_one_mark_loses_to_the_mark() {
    let dictionaries = json!({ "properNouns": { "★": "Sao" }, "punctuation": { "★": "*" } });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &["properNouns"], Counts::default());
    let explanation = engine.explain("★");
    assert_eq!(explanation.translation.full.unwrap().text, "*");
    let lost = &explanation.splits[0];
    assert_eq!(lost.spans[0].translation.as_deref(), Some("Sao"));
    assert_eq!((lost.score.entries, lost.won.entries, lost.step), (1, 0, Step::FewerEntries));
}

/// Ranges count the text as sent, as a translation's do.
#[test]
fn the_ranges_of_losers_count_a_text_that_is_not_nfc_as_sent() {
    let dictionaries = json!({
        "patterns": { "大X": "X lớn" },
        "properNouns": { "金生": "Kim Sinh", "大金生": "Đại Kim Sinh" },
        "phrases": { "金生": "kim sinh" },
    });
    let engine = Engine::new(dictionaries.as_object().unwrap(), &["properNouns"], Counts::default());
    // e and two marks are three units as sent and one in NFC; U+F90A is read as 金.
    let explanation = engine.explain("e\u{323}\u{302}大\u{f90a}生");
    let pattern = explanation.entries.iter().find(|lost| !lost.entry.variables.is_empty()).unwrap();
    assert_eq!((pattern.entry.source.start, pattern.entry.source.end), (3, 6));
    let variable = &pattern.entry.variables[0];
    assert_eq!((variable.source.start, variable.source.end), (4, 6));
    assert_eq!((variable.output, pattern.entry.output), (None, None));
    assert!(explanation.splits.iter().all(|lost| (lost.source.start, lost.source.end) == (3, 6)));
}
