//! What every result of the native engine must hold, for its tests and for the finishing check
//! (examples/finishing_check.rs).

use chinese_translator_tauri_lib::engine::{Kind, Reading};
use icu_normalizer::ComposingNormalizerBorrowed;

pub fn nfc(text: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc().normalize(text).into_owned()
}

/// The text of a UTF-16 range, as the JavaScript side would slice it.
pub fn slice(text: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16(&units[start..end]).expect("a range never splits a surrogate pair")
}

/// What holds for every result: the spans cover the source once, in order, each one's output range
/// holds its own text, and what the output holds outside them is only the spaces the engine added.
pub fn check_cover(source: &str, reading: &Reading) {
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
                // A pattern's translation still holds its letters.
                if !variable.origin.as_ref().is_some_and(|o| o.dictionary.starts_with("patterns")) {
                    let written = slice(&reading.text, inner.start, inner.end).to_lowercase();
                    assert_eq!(written, nfc(&variable.translation).to_lowercase(), "{variable:?}");
                }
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
