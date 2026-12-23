//! The shared case list (src/test/fixtures/engine-cases.json) against the native engine. Today's
//! engine runs the same list in src/utils/__tests__/EngineCases.test.js. Every case also checks
//! that the spans cover the source once and point at the right output (ADR-121).

use chinese_translator_tauri_lib::engine::{Engine, Kind, Reading, Readings};
use serde_json::{json, Map, Value};

const CASES: &str = include_str!("../../src/test/fixtures/engine-cases.json");
/// What converts to a number and what does not, shared with `NumberProcessor.js`.
const NUMBERS: &str = include_str!("../../test-fixtures/number-parity.json");

fn engine(dictionaries: &Value) -> Engine {
    engine_with(dictionaries, &["properNouns"])
}

fn engine_with(dictionaries: &Value, active: &[&str]) -> Engine {
    Engine::new(dictionaries.as_object().expect("dictionaries is an object"), active)
}

/// The text of a UTF-16 range, as the JavaScript side would slice it.
fn slice(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[start..end]).expect("a range never splits a surrogate pair")
}

/// The reading in the case list's own shape: the text, and [source, kind, output] per span.
fn seen(source: &str, reading: &Reading) -> Value {
    let spans: Vec<Value> = reading
        .spans
        .iter()
        .map(|span| {
            let output = span.output.map(|range| slice(&reading.text, range.start, range.end));
            json!([slice(source, span.source.start, span.source.end), span.kind, output])
        })
        .collect();
    json!({ "text": reading.text, "spans": spans })
}

/// What holds for every result: the spans cover the source once, in order, and what the output
/// holds outside them is only the spaces the engine added.
fn check_cover(source: &str, reading: &Reading) {
    let (mut source_at, mut output_at) = (0, 0);
    for span in &reading.spans {
        assert_eq!(span.source.start, source_at, "a gap or an overlap in the source");
        assert!(span.source.end > span.source.start, "an empty source range");
        source_at = span.source.end;
        if let Some(output) = span.output {
            let between = slice(&reading.text, output_at, output.start);
            assert!(between.is_empty() || between == " ", "text outside any span: {between:?}");
            output_at = output.end;
        }
    }
    assert_eq!(source_at, source.encode_utf16().count(), "the end of the source has no span");
    assert_eq!(output_at, reading.text.encode_utf16().count(), "text after the last span");
}

#[test]
fn shared_cases() {
    let list: Value = serde_json::from_str(CASES).unwrap();
    let cases = list["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    let mut wrong = vec![];
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let text = case["text"].as_str().unwrap();
        let active = case["active"].as_array().map_or(vec!["properNouns"], |ids| {
            ids.iter().map(|id| id.as_str().expect("an id is a string")).collect()
        });
        let engine = engine_with(&case["dictionaries"], &active);

        let both = engine.translate(text, Readings::Both);
        let full = both.full.expect("both readings were asked for");
        for (reading, result) in [("full", &full), ("characterOnly", &both.character_only)] {
            check_cover(text, result);
            let got = seen(text, result);
            if got != case[reading] {
                wrong.push(format!("{name} ({reading})\n  want {}\n  got  {got}", case[reading]));
            }
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn numbers_match_the_shared_fixture() {
    let list: Value = serde_json::from_str(NUMBERS).unwrap();
    let cases = list["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    let engine = engine(&json!({}));
    let mut wrong = vec![];
    for case in cases {
        let text = case["text"].as_str().unwrap();
        let full = engine.translate(text, Readings::Both).full.unwrap();
        check_cover(text, &full);
        // The fixture counts characters and the spans UTF-16 units: the same for these texts.
        let converted: Vec<Value> = full
            .spans
            .iter()
            .filter(|span| span.kind == Kind::Number)
            .map(|span| {
                let length = span.source.end - span.source.start;
                json!({ "start": span.source.start, "length": length, "translated": span.translation })
            })
            .collect();
        if json!(converted) != case["converted"] {
            wrong.push(format!("{}\n  want {}\n  got  {converted:?}", case["name"], case["converted"]));
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn character_only_can_be_asked_for_by_itself() {
    let engine = engine(&json!({ "phrases": { "你好": "xin chào" }, "characters": { "你": "nhĩ" } }));
    let alone = engine.translate("你好", Readings::CharacterOnly);
    assert_eq!(alone.full, None);
    assert_eq!(alone.character_only, engine.translate("你好", Readings::Both).character_only);
    assert_eq!(alone.character_only.text, "nhĩ 好");
}

/// The fields of spec #153's output table, as the frontend receives them.
#[test]
fn a_span_carries_the_output_table() {
    let engine = engine(&json!({
        "phrases": { "你好": { "translation": "xin chào", "semanticType": "concept" } },
        "punctuation": { "，": "," },
    }));
    let result = engine.translate("你 好，龘 A", Readings::Both);
    assert_eq!(
        serde_json::to_value(result.full.unwrap()).unwrap(),
        json!({
            "text": "xin chào, 龘 A",
            "spans": [
                {
                    "source": { "start": 0, "end": 3 },
                    "output": { "start": 0, "end": 8 },
                    "kind": "phrase",
                    "translation": "xin chào",
                    "origin": { "dictionary": "phrases", "key": "你好" },
                    "variables": [],
                },
                {
                    "source": { "start": 3, "end": 4 },
                    "output": { "start": 8, "end": 9 },
                    "kind": "punctuation",
                    "translation": ",",
                    "origin": { "dictionary": "punctuation", "key": "，" },
                    "variables": [],
                },
                {
                    "source": { "start": 4, "end": 5 },
                    "output": { "start": 10, "end": 11 },
                    "kind": "untranslated",
                    "translation": null,
                    "origin": null,
                    "variables": [],
                },
                {
                    "source": { "start": 5, "end": 6 },
                    "output": { "start": 11, "end": 12 },
                    "kind": "plain",
                    "translation": null,
                    "origin": null,
                    "variables": [],
                },
                {
                    "source": { "start": 6, "end": 7 },
                    "output": { "start": 12, "end": 13 },
                    "kind": "plain",
                    "translation": null,
                    "origin": null,
                    "variables": [],
                },
            ],
        })
    );
}

#[test]
fn an_empty_text_and_missing_dictionaries_give_an_empty_or_unchanged_text() {
    let engine = Engine::new(&Map::new(), &[]);
    assert_eq!(engine.translate("", Readings::Both).full.unwrap(), Reading::default());
    assert_eq!(engine.translate("\r\n", Readings::Both).full.unwrap().spans.len(), 1);
    assert_eq!(engine.translate("“好”。", Readings::Both).full.unwrap().text, "“好”。");
}
