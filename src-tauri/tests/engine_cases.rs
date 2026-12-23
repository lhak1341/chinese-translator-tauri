//! The shared case list (src/test/fixtures/engine-cases.json) against the native engine. Today's
//! engine runs the same list in src/utils/__tests__/EngineCases.test.js. Every case also checks
//! that the spans cover the source once and point at the right output (ADR-121).

use chinese_translator_tauri_lib::engine::{Counts, Engine, Kind, Range, Reading, Readings};
use icu_normalizer::ComposingNormalizerBorrowed;
use serde_json::{json, Map, Value};

const CASES: &str = include_str!("../../src/test/fixtures/engine-cases.json");
/// What converts to a number and what does not, shared with `NumberProcessor.js`.
const NUMBERS: &str = include_str!("../../test-fixtures/number-parity.json");
/// Which characters of a pattern are variables, shared with `PatternTemplateEngine.js`.
const VARIABLES: &str = include_str!("../../test-fixtures/pattern-variable-parity.json");

fn engine(dictionaries: &Value) -> Engine {
    engine_with(dictionaries, &["properNouns"], Counts::default())
}

fn engine_with(dictionaries: &Value, active: &[&str], counts: Counts) -> Engine {
    Engine::new(dictionaries.as_object().expect("dictionaries is an object"), active, counts)
}

fn nfc(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc().normalize(text).into_owned()
}

/// The text of a UTF-16 range, as the JavaScript side would slice it.
fn slice(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[start..end]).expect("a range never splits a surrogate pair")
}

/// The reading in the case list's own shape: the text, and [source, kind, output] per span, with
/// [letter, source, output] per variable after that for a pattern that has any.
fn seen(source: &str, reading: &Reading) -> Value {
    let spans: Vec<Value> = reading
        .spans
        .iter()
        .map(|span| {
            let output = |range: Option<Range>| {
                range.map(|range| slice(&reading.text, range.start, range.end))
            };
            let source = |range: Range| slice(source, range.start, range.end);
            let variables: Vec<Value> = span
                .variables
                .iter()
                .map(|v| json!([v.letter.to_string(), source(v.source), output(v.output)]))
                .collect();
            let mut seen = vec![json!(source(span.source)), json!(span.kind), json!(output(span.output))];
            if !variables.is_empty() {
                seen.push(json!(variables));
            }
            json!(seen)
        })
        .collect();
    json!({ "text": reading.text, "spans": spans })
}

/// What holds for every result: the spans cover the source once, in order, each one's output range
/// holds its own text, and what the output holds outside them is only the spaces the engine added.
fn check_cover(source: &str, reading: &Reading) {
    let (mut source_at, mut output_at) = (0, 0);
    for span in &reading.spans {
        assert_eq!(span.source.start, source_at, "a gap or an overlap in the source");
        assert!(span.source.end > span.source.start, "an empty source range");
        source_at = span.source.end;
        let mut variable_at = span.source.start;
        for variable in &span.variables {
            assert!(variable.source.start >= variable_at, "variables overlap or are out of order");
            variable_at = variable.source.end;
            if let (Some(inner), Some(outer)) = (variable.output, span.output) {
                assert!(outer.start <= inner.start && inner.end <= outer.end, "a variable outside its span");
            }
        }
        assert!(variable_at <= span.source.end, "a variable outside its span");
        let text = slice(source, span.source.start, span.source.end);
        let is_space = span.kind == Kind::Plain && text.trim().is_empty() && !text.contains(['\n', '\r']);
        assert!(span.output.is_some() || is_space, "a dropped span that is no space: {span:?}");
        if let Some(output) = span.output {
            let written = slice(&reading.text, output.start, output.end);
            if is_space {
                assert_eq!(written, " ");
            } else if span.variables.is_empty() {
                // All but a capital on its first letter.
                let own = nfc(span.translation.as_deref().unwrap_or(&text));
                let rest = |text: &str| text.split_once(char::is_alphanumeric).map(|(_, rest)| rest.to_string());
                assert_eq!(written.to_lowercase(), own.to_lowercase());
                assert_eq!(rest(&written), rest(&own), "{span:?}");
            }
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
        let counts = case.get("counts").map_or(Counts::default(), |counts| {
            serde_json::from_value(counts.clone()).expect("counts have the shape of the file")
        });
        let engine = engine_with(&case["dictionaries"], &active, counts);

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

/// Each text of the fixture is read twice: as a pattern's translation, and as its key.
#[test]
fn pattern_variables_match_the_shared_fixture() {
    let list: Value = serde_json::from_str(VARIABLES).unwrap();
    let cases = list["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let (name, text) = (case["name"].as_str().unwrap(), case["text"].as_str().unwrap());
        let positions: Vec<usize> = serde_json::from_value(case["variables"].clone()).unwrap();
        let names = json!({ "甲": "甲", "乙": "乙", "丙": "丙" });
        // One character for one, so a position in the fixture is a position in the filled text.
        let filled: String = text
            .chars()
            .enumerate()
            .map(|(at, c)| match c {
                _ if !positions.contains(&at) => c,
                'X' => '甲',
                'Y' => '乙',
                'Z' => '丙',
                _ => '7',
            })
            .collect();

        let patterns = json!({ "起X起Y起Z起#": text });
        let as_translation = engine(&json!({ "patterns": patterns, "properNouns": names }));
        // After a number, so that it does not start with a capital.
        let full = as_translation.translate("5起甲起乙起丙起7", Readings::Both).full.unwrap();
        let written = full.spans[1].output.expect("a pattern is never dropped");
        assert_eq!(slice(&full.text, written.start, written.end), filled, "{name}, as a translation");

        if text.contains(' ') {
            continue; // Vietnamese: never a key.
        }
        let as_key = engine(&json!({ "patterns": { text: "ok" }, "properNouns": names }));
        let full = as_key.translate(&filled, Readings::Both).full.unwrap();
        // A pattern that is one variable gives way to the name that fills it.
        if text == "Z" {
            assert_eq!(full.spans[0].kind, Kind::Name, "{name}");
            continue;
        }
        assert_eq!(full.spans.len(), 1, "{name}, as a key: {full:?}");
        let found: Vec<usize> =
            full.spans[0].variables.iter().map(|variable| variable.source.start).collect();
        assert_eq!(found, positions, "{name}, as a key");
    }
}

#[test]
fn character_only_can_be_asked_for_by_itself() {
    let engine = engine(&json!({ "phrases": { "你好": "xin chào" }, "characters": { "你": "nhĩ" } }));
    let alone = engine.translate("你好", Readings::CharacterOnly);
    assert_eq!(alone.full, None);
    assert_eq!(alone.character_only, engine.translate("你好", Readings::Both).character_only);
    assert_eq!(alone.character_only.text, "Nhĩ 好");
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
            "text": "Xin chào, 龘 A",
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

/// A variable's fields, as the frontend receives them: places in the whole text, in UTF-16 units.
#[test]
fn a_variable_carries_the_output_table() {
    let engine = engine(&json!({
        "patterns": {
            "第#名X的Y": "Y hạng #o",
            "大X": { "translation": "X lớn", "allowAsPatternVariable": true },
        },
        "properNouns": { "王五": "Vương Ngũ", "弟子": "đệ tử" },
    }));
    let full = engine.translate("𠮷第一名王五的大弟 子", Readings::Both).full.unwrap();
    assert_eq!(full.text, "𠮷 đệ tử lớn hạng nhất");
    let span = serde_json::to_value(&full.spans[1]).unwrap();
    assert_eq!(
        span,
        json!({
            "source": { "start": 2, "end": 12 },
            "output": { "start": 3, "end": 22 },
            "kind": "pattern",
            "translation": "Y hạng #o",
            "origin": { "dictionary": "patterns", "key": "第#名X的Y" },
            "variables": [
                {
                    "letter": "#",
                    "source": { "start": 3, "end": 4 },
                    "output": { "start": 18, "end": 22 },
                    "translation": "nhất",
                    "origin": null,
                },
                {
                    "letter": "X",
                    "source": { "start": 5, "end": 7 },
                    "output": null,
                    "translation": "Vương Ngũ",
                    "origin": { "dictionary": "properNouns", "key": "王五" },
                },
                {
                    "letter": "Y",
                    "source": { "start": 8, "end": 12 },
                    "output": { "start": 3, "end": 12 },
                    "translation": "X lớn",
                    "origin": { "dictionary": "patterns", "key": "大X" },
                },
            ],
        })
    );
}

/// A letter the translation holds twice: both are written, and the variable's place is the first.
#[test]
fn a_letter_written_twice_has_its_first_place() {
    let engine = engine(&json!({ "patterns": { "看X": "X và X" }, "properNouns": { "王五": "Ngũ" } }));
    let full = engine.translate("看王五", Readings::Both).full.unwrap();
    assert_eq!(full.text, "Ngũ và Ngũ");
    assert_eq!(full.spans[0].variables[0].output, Some(Range { start: 0, end: 3 }));
}

#[test]
fn an_empty_text_and_missing_dictionaries_give_an_empty_or_unchanged_text() {
    let engine = Engine::new(&Map::new(), &[], Counts::default());
    assert_eq!(engine.translate("", Readings::Both).full.unwrap(), Reading::default());
    assert_eq!(engine.translate("\r\n", Readings::Both).full.unwrap().spans.len(), 1);
    assert_eq!(engine.translate("“好”。", Readings::Both).full.unwrap().text, "“好”。");
}

/// Source ranges count the text as sent, where the engine reads it in NFC: a composed letter is
/// shorter than what was sent, one that NFC never composes longer.
#[test]
fn source_ranges_count_a_text_that_is_not_nfc_as_sent() {
    let engine = engine(&json!({
        "patterns": { "大X": "X lo\u{31b}\u{301}n" },
        "properNouns": { "金": "Kim" },
        "characters": { "好": "tốt" },
    }));
    // e and two marks; e and a mark it is not composed with, then one it is; two parts of a Korean
    // syllable; U+0958, which NFC writes as two characters; U+F90A, which it writes as 金.
    let text = "e\u{323}\u{302}好e\u{316}\u{301}好\u{1112}\u{1161}好\u{958}好大\u{f90a}好";
    let both = engine.translate(text, Readings::Both);
    let full = both.full.unwrap();
    for reading in [&full, &both.character_only] {
        check_cover(text, reading);
        let sources: Vec<String> =
            reading.spans.iter().map(|span| slice(text, span.source.start, span.source.end)).collect();
        let foreign = ["e\u{323}\u{302}", "e\u{316}\u{301}", "\u{1112}\u{1161}", "\u{958}"];
        assert_eq!(sources[..8], foreign.map(|sent| [sent, "好"]).concat());
        assert_eq!(reading.text, nfc(&reading.text));
    }
    assert_eq!(full.text, "ệ tốt é\u{316} tốt 하 tốt \u{915}\u{93c} tốt Kim lớn tốt");
    let pattern = &full.spans[8];
    assert_eq!(pattern.source, Range { start: 13, end: 15 });
    assert_eq!(pattern.variables[0].source, Range { start: 14, end: 15 });
}
