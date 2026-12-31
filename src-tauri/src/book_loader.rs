//! Book loading: raw bytes in, decoded lines, a line index and an encoding report out. Pure: no Tauri,
//! no filesystem, no state (GLOSSARY.md "Book Loading").
//!
//! Detection reads a 64 KiB prefix, not the whole file: the detector takes about 30 times as long as
//! decoding, and on all 57 books of the library a prefix gives the same answer (2026-12-31).

use chardetng::{EncodingDetector, Iso2022JpDetection, Utf8Detection};
use encoding_rs::Encoding;
use serde::{Deserialize, Serialize};

/// Bytes of the file used for encoding detection and for the fingerprint prefix hash.
pub const PREFIX_BYTES: usize = 64 * 1024;

/// Encodings a user may pick manually, and the pool the multi-byte tiebreak ranks over.
/// Every entry is multi-byte on purpose — see `rank_multibyte_candidates`.
pub const CANDIDATE_ENCODINGS: [&str; 3] = ["GBK", "UTF-8", "Big5"];

/// FNV-1a, 64-bit, over raw bytes: the fingerprint has to exist before the encoding is trusted.
pub(crate) fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// A book's identity: byte size plus a hash of its first 64 KB of raw bytes. The size tells apart
/// files that start with the same boilerplate.
pub fn fingerprint(size: u64, prefix: &[u8]) -> String {
    let head = &prefix[..prefix.len().min(PREFIX_BYTES)];
    format!("{:016x}-{:016x}", size, fnv1a64(head))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodingReport {
    /// What the book is decoded with, unless it starts with a byte order mark: `Encoding::decode`
    /// follows the mark, whatever was detected or chosen.
    pub label: String,
    /// What the detector answered, before any correction of ours, for the prompt to show. After an
    /// override, the label as it was asked for.
    pub detected_label: String,
    /// The detector answered with a single-byte encoding, so nothing may be decoded on its word
    /// alone: that is exactly the whole-file-mojibake case. The frontend reads `OpenStatus`.
    #[serde(skip)]
    pub needs_choice: bool,
    /// True when the bytes stay inside GBK proper (`gb_strictly_clean`); always false for an encoding
    /// outside the GB family.
    ///
    /// `detect_encoding` sees only the prefix, so its value is provisional: a book can reach outside
    /// GBK thousands of lines in. `load_book` decides it again over the whole file.
    pub strictly_clean: bool,
    /// Set when the user (not the detector) chose the encoding.
    pub overridden: bool,
    /// Encodings offered in the manual override: best guess first after detection, in the order of
    /// `CANDIDATE_ENCODINGS` after an override.
    pub candidates: Vec<String>,
}

/// The three GB labels share one decoder, so they get one name.
fn canonical_label(encoding: &'static Encoding) -> String {
    match encoding.name() {
        "GBK" | "gb18030" | "GB18030" => "GBK".to_string(),
        other => other.to_string(),
    }
}

/// The `encoding_rs` decoder for a label, with the GB labels collapsed onto GB18030 —
/// the superset decoder, which is byte-for-byte the GBK decoder over GBK input.
pub fn encoding_for_label(label: &str) -> Option<&'static Encoding> {
    match label.to_ascii_lowercase().as_str() {
        "gbk" | "gb2312" | "gb18030" => Some(encoding_rs::GB18030),
        _ => Encoding::for_label(label.as_bytes()),
    }
}

fn is_single_byte(encoding: &'static Encoding) -> bool {
    encoding.is_single_byte()
}

/// Rank multi-byte candidates by how cleanly they decode `bytes`, fewest malformed sequences first.
/// Single-byte encodings are left out, not scored low: they decode nearly any byte, so they would win
/// every tie-break with mojibake.
pub fn rank_multibyte_candidates(bytes: &[u8]) -> Vec<(String, usize)> {
    let mut ranked: Vec<(String, usize)> = CANDIDATE_ENCODINGS
        .iter()
        .filter_map(|label| {
            let encoding = encoding_for_label(label)?;
            if is_single_byte(encoding) {
                return None;
            }
            Some((canonical_label(encoding), count_malformed(encoding, bytes)))
        })
        .collect();
    // Stable sort: ties keep the order of CANDIDATE_ENCODINGS, which puts the encoding this library
    // uses first.
    ranked.sort_by_key(|(_, malformed)| *malformed);
    ranked
}

fn count_malformed(encoding: &'static Encoding, bytes: &[u8]) -> usize {
    let (text, _, had_errors) = encoding.decode(bytes);
    if !had_errors {
        return 0;
    }
    text.chars().filter(|c| *c == '\u{FFFD}').count()
}

/// True when the bytes stay inside GBK proper: no malformed sequences, no GB18030-only four-byte
/// sequences, and no user-defined code points, which decode into the Unicode private use area and
/// render as blanks or as whatever the font has there. A flag and not a label, since one decoder
/// serves GB2312, GBK and GB18030.
fn gb_strictly_clean(bytes: &[u8]) -> bool {
    if has_gb18030_four_byte_sequence(bytes) {
        return false;
    }
    let (text, _, had_errors) = encoding_rs::GB18030.decode(bytes);
    !had_errors && !text.chars().any(is_private_use)
}

/// Unicode private use area, the two supplementary planes included. GB18030 maps its user-defined byte
/// ranges here.
fn is_private_use(c: char) -> bool {
    matches!(c, '\u{E000}'..='\u{F8FF}' | '\u{F0000}'..='\u{FFFFD}' | '\u{100000}'..='\u{10FFFD}')
}

/// True when `bytes` contain a GB18030 four-byte sequence — the part of GB18030 that
/// GBK proper does not have.
fn has_gb18030_four_byte_sequence(bytes: &[u8]) -> bool {
    let mut i = 0;
    while i < bytes.len() {
        let byte = bytes[i];
        if byte < 0x80 {
            i += 1;
        } else if (0x81..=0xFE).contains(&byte) && i + 1 < bytes.len() {
            let second = bytes[i + 1];
            if (0x30..=0x39).contains(&second) {
                return true;
            }
            i += 2;
        } else {
            i += 1;
        }
    }
    false
}

/// `prefix` is the first `PREFIX_BYTES` of the file, or the whole file if shorter.
pub fn detect_encoding(prefix: &[u8], is_whole_file: bool) -> EncodingReport {
    let mut detector = EncodingDetector::new(Iso2022JpDetection::Allow);
    detector.feed(prefix, is_whole_file);
    report_from_detection(detector.guess(None, Utf8Detection::Allow), prefix)
}

/// Apart from `detect_encoding` so that the single-byte policy can be tested: chardetng tolerates some
/// stray bytes, so a synthetic fixture cannot be relied on to drive it to a single-byte answer.
pub fn report_from_detection(detected: &'static Encoding, prefix: &[u8]) -> EncodingReport {
    let detected_label = detected.name().to_string();

    let ranked = rank_multibyte_candidates(prefix);
    let candidates: Vec<String> = ranked.iter().map(|(label, _)| label.clone()).collect();

    // The mojibake trap: a single-byte encoding decodes nearly any byte, so this answer proves nothing.
    // The multi-byte encoding that decodes best is only a suggestion, and the user is asked.
    if is_single_byte(detected) {
        let suggestion = candidates
            .first()
            .cloned()
            .unwrap_or_else(|| "UTF-8".to_string());
        return EncodingReport {
            label: suggestion,
            detected_label,
            needs_choice: true,
            strictly_clean: false,
            overridden: false,
            candidates,
        };
    }

    let label = canonical_label(detected);
    let strictly_clean = label == "GBK" && gb_strictly_clean(prefix);

    EncodingReport {
        label,
        detected_label,
        needs_choice: false,
        strictly_clean,
        overridden: false,
        candidates,
    }
}

/// No detection runs: the user's answer is authoritative.
pub fn report_for_override(bytes: &[u8], label: &str) -> Result<EncodingReport, String> {
    let encoding = encoding_for_label(label)
        .ok_or_else(|| format!("Unknown encoding label: {}", label))?;
    let canonical = canonical_label(encoding);
    let strictly_clean = canonical == "GBK" && gb_strictly_clean(bytes);
    Ok(EncodingReport {
        label: canonical,
        detected_label: label.to_string(),
        needs_choice: false,
        strictly_clean,
        overridden: true,
        candidates: CANDIDATE_ENCODINGS.iter().map(|s| s.to_string()).collect(),
    })
}

/// Lines are offsets rather than `String`s: a large novel has some 200,000, and one allocation each
/// would be pure overhead.
pub struct BookContent {
    pub text: String,
    /// `(start, end)` byte offsets into `text`, terminators already stripped.
    pub lines: Vec<(usize, usize)>,
    pub encoding: EncodingReport,
}

impl BookContent {
    pub fn line_count(&self) -> usize {
        self.lines.len()
    }

    /// Every line in file order: line N here is line N everywhere else a line number is used (reading
    /// position, chapter headers).
    pub fn line_slices(&self) -> Vec<&str> {
        self.lines.iter().map(|&(start, end)| &self.text[start..end]).collect()
    }

    /// Lines `[start, end)`, clamped to the book. A blank line comes back as an empty string: a reading
    /// position is a raw file line number, so dropping blank lines would create two numbering systems.
    pub fn slice(&self, start: usize, end: usize) -> Vec<String> {
        if start >= self.lines.len() || end <= start {
            return Vec::new();
        }
        let end = end.min(self.lines.len());
        self.lines[start..end]
            .iter()
            .map(|(from, to)| self.text[*from..*to].to_string())
            .collect()
    }
}

/// Strips `\r\n` and `\n`, since the library holds both kinds of file and the frontend should not see
/// the difference. A trailing terminator does not produce a phantom final line.
pub fn index_lines(text: &str) -> Vec<(usize, usize)> {
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    let mut start = 0usize;
    for (i, byte) in bytes.iter().enumerate() {
        if *byte == b'\n' {
            let mut end = i;
            if end > start && bytes[end - 1] == b'\r' {
                end -= 1;
            }
            lines.push((start, end));
            start = i + 1;
        }
    }
    if start < bytes.len() {
        let mut end = bytes.len();
        if end > start && bytes[end - 1] == b'\r' {
            end -= 1;
        }
        lines.push((start, end));
    }
    lines
}

pub enum LoadOutcome {
    Loaded(BookContent),
    /// The encoding could not be established, so there is no text: mojibake shown as if it were the
    /// book is what this prevents.
    NeedsEncodingChoice(EncodingReport),
}

struct Decoded {
    text: String,
    had_errors: bool,
    report: EncodingReport,
}

/// `Err` holds the report of a file whose encoding could not be established.
fn decode(
    bytes: &[u8],
    override_label: Option<&str>,
) -> Result<Result<Decoded, EncodingReport>, String> {
    let prefix_len = bytes.len().min(PREFIX_BYTES);
    let report = match override_label {
        Some(label) => report_for_override(&bytes[..prefix_len], label)?,
        None => detect_encoding(&bytes[..prefix_len], bytes.len() <= PREFIX_BYTES),
    };

    if report.needs_choice {
        return Ok(Err(report));
    }

    let encoding = encoding_for_label(&report.label)
        .ok_or_else(|| format!("Unknown encoding label: {}", report.label))?;
    let (text, _, had_errors) = encoding.decode(bytes);
    Ok(Ok(Decoded { text: text.into_owned(), had_errors, report }))
}

/// Only the text, as `load_book` decodes it, for a job that reads the whole library: judging the
/// encoding over a whole file takes longer than decoding it. `None` when it could not be decoded.
pub fn load_text(bytes: &[u8], label: Option<&str>) -> Option<String> {
    Some(decode(bytes, label).ok()?.ok()?.text)
}

/// `override_label` bypasses detection entirely.
pub fn load_book(bytes: &[u8], override_label: Option<&str>) -> Result<LoadOutcome, String> {
    let Decoded { text, had_errors, mut report } = match decode(bytes, override_label)? {
        Ok(decoded) => decoded,
        Err(report) => return Ok(LoadOutcome::NeedsEncodingChoice(report)),
    };

    // The report judged this from the prefix. Decide it again over the whole file, reusing this decode.
    if report.label == "GBK" {
        report.strictly_clean = !had_errors
            && !has_gb18030_four_byte_sequence(bytes)
            && !text.chars().any(is_private_use);
    }

    let lines = index_lines(&text);
    Ok(LoadOutcome::Loaded(BookContent {
        text,
        lines,
        encoding: report,
    }))
}

#[cfg(test)]
// Tests write their fixtures straight to a temp dir; a torn fixture fails the test, not a user.
#[allow(clippy::disallowed_methods)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    // The encoding and line-ending decisions were derived from a real library, so that library is the
    // fixture: a synthetic one would let a regression pass. A missing corpus fails loudly unless the
    // opt-out is set.

    fn corpus_dir() -> Option<PathBuf> {
        if std::env::var("SKIP_READER_CORPUS_TESTS").is_ok() {
            eprintln!("SKIP_READER_CORPUS_TESTS set — corpus assertions did not run");
            return None;
        }
        let dir = std::env::var("READER_CORPUS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                PathBuf::from(std::env::var("HOME").unwrap_or_default())
                    .join("Downloads")
                    .join("_FICTION")
            });
        assert!(
            dir.is_dir(),
            "Reader corpus not found at {}. Set READER_CORPUS_DIR, or \
             SKIP_READER_CORPUS_TESTS=1 to acknowledge running without it.",
            dir.display()
        );
        Some(dir)
    }

    fn corpus_file(name: &str) -> Option<Vec<u8>> {
        let dir = corpus_dir()?;
        let path = dir.join(name);
        assert!(path.is_file(), "Corpus file missing: {}", path.display());
        Some(std::fs::read(path).expect("corpus file is readable"))
    }

    /// Sub-directories (backups) are not part of the library.
    fn corpus_books() -> Vec<PathBuf> {
        let Some(dir) = corpus_dir() else {
            return Vec::new();
        };
        let mut books: Vec<PathBuf> = std::fs::read_dir(dir)
            .expect("corpus directory is readable")
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "txt"))
            .collect();
        books.sort();
        books
    }

    const GBK_CRLF_BOOK: &str = "Tạp đồ 卡徒.txt";
    const LF_ONLY_BOOK: &str = "Phàm nhân tu tiên truyện 凡人修仙传.txt";
    const GB18030_BOOK: &str = "Tru tiên 诛仙.txt";
    const MIXED_ENCODING_BOOK: &str = "淫荡少妇系列合集.txt";

    #[test]
    fn fingerprint_is_stable_for_identical_bytes() {
        let bytes = b"chapter one\r\nchapter two\r\n";
        assert_eq!(
            fingerprint(bytes.len() as u64, bytes),
            fingerprint(bytes.len() as u64, bytes)
        );
    }

    #[test]
    fn fingerprint_distinguishes_different_content_at_equal_size() {
        let a = b"aaaaaaaa";
        let b = b"aaaaaaab";
        assert_ne!(fingerprint(8, a), fingerprint(8, b));
    }

    #[test]
    fn fingerprint_distinguishes_equal_prefixes_at_different_sizes() {
        let prefix = b"SHARED LIBRARY HEADER";
        assert_ne!(fingerprint(1_000, prefix), fingerprint(2_000, prefix));
    }

    #[test]
    fn fingerprint_ignores_bytes_past_the_prefix_window() {
        let mut long = vec![b'x'; PREFIX_BYTES + 64];
        let baseline = fingerprint(9_999, &long);
        long[PREFIX_BYTES + 10] = b'y';
        assert_eq!(baseline, fingerprint(9_999, &long));
    }

    #[test]
    fn fingerprint_survives_a_rename_and_separates_two_books() {
        let Some(dir) = corpus_dir() else { return };
        let bytes = std::fs::read(dir.join(GBK_CRLF_BOOK)).expect("corpus file is readable");
        let before = fingerprint(bytes.len() as u64, &bytes);

        // Read back from disk under another name, so that the rename is a real one.
        let moved = std::env::temp_dir().join(format!(
            "reader-renamed-{}-{}.txt",
            std::process::id(),
            "book"
        ));
        std::fs::write(&moved, &bytes).expect("temp copy is writable");
        let reread = std::fs::read(&moved).expect("temp copy is readable");
        let _ = std::fs::remove_file(&moved);
        assert_eq!(before, fingerprint(reread.len() as u64, &reread));

        let other = std::fs::read(dir.join(GB18030_BOOK)).expect("corpus file is readable");
        assert_ne!(before, fingerprint(other.len() as u64, &other));
    }

    #[test]
    fn index_lines_strips_crlf_and_keeps_blank_lines() {
        let text = "one\r\n\r\ntwo\r\n";
        let lines = index_lines(text);
        let rendered: Vec<&str> = lines.iter().map(|(a, b)| &text[*a..*b]).collect();
        assert_eq!(rendered, vec!["one", "", "two"]);
    }

    #[test]
    fn index_lines_handles_lf_only_files() {
        let text = "one\n\ntwo\n";
        let lines = index_lines(text);
        let rendered: Vec<&str> = lines.iter().map(|(a, b)| &text[*a..*b]).collect();
        assert_eq!(rendered, vec!["one", "", "two"]);
    }

    #[test]
    fn index_lines_keeps_an_unterminated_final_line() {
        let text = "one\r\ntwo";
        assert_eq!(index_lines(text).len(), 2);
    }

    #[test]
    fn index_lines_does_not_invent_a_trailing_line() {
        assert_eq!(index_lines("one\r\n").len(), 1);
        assert_eq!(index_lines("one\n").len(), 1);
        assert_eq!(index_lines("").len(), 0);
    }

    #[test]
    fn slice_clamps_and_preserves_blank_lines_as_empty_strings() {
        let content = match load_book("a\r\n\r\nb\r\nc\r\n".as_bytes(), Some("UTF-8")).unwrap() {
            LoadOutcome::Loaded(content) => content,
            LoadOutcome::NeedsEncodingChoice(_) => panic!("override must decode"),
        };
        assert_eq!(content.line_count(), 4);
        assert_eq!(content.slice(0, 4), vec!["a", "", "b", "c"]);
        assert_eq!(content.slice(2, 99), vec!["b", "c"]);
        assert!(content.slice(99, 120).is_empty());
        assert!(content.slice(3, 1).is_empty());
    }

    #[test]
    fn single_byte_encodings_never_enter_the_tiebreak() {
        let bytes = encoding_rs::GB18030.encode("中文小说测试").0.into_owned();
        let ranked = rank_multibyte_candidates(&bytes);
        assert!(
            !ranked.iter().any(|(label, _)| label == "windows-1252"),
            "single-byte encoding leaked into the candidate pool: {:?}",
            ranked
        );
        assert_eq!(
            ranked.iter().find(|(label, _)| label == "GBK").map(|(_, c)| *c),
            Some(0)
        );
        // GBK wins the tie because the pool keeps declaration order, not alphabetical.
        assert_eq!(ranked.first().map(|(l, c)| (l.as_str(), *c)), Some(("GBK", 0)));
    }

    #[test]
    fn windows_1252_scores_zero_malformed_on_chinese_bytes() {
        // Pins the reason the exclusion above is structural rather than a scoring tweak.
        let bytes = encoding_rs::GB18030.encode("中文小说测试").0.into_owned();
        let windows = encoding_for_label("windows-1252").unwrap();
        assert!(is_single_byte(windows));
        assert_eq!(count_malformed(windows, &bytes), 0);
    }

    #[test]
    fn a_single_byte_detection_needs_a_choice() {
        // Not through the detector: see `report_from_detection`.
        let bytes = encoding_rs::GB18030.encode("中文小说测试内容").0.into_owned();
        let report = report_from_detection(encoding_rs::WINDOWS_1252, &bytes);
        assert!(report.needs_choice);
        assert_eq!(report.detected_label, "windows-1252");
        // The suggestion offered instead is a multi-byte encoding that actually fits.
        assert_eq!(report.label, "GBK");
        assert!(!report.candidates.is_empty());
        assert!(report.candidates.iter().all(|c| c != "windows-1252"));
    }

    #[test]
    fn a_multibyte_detection_is_acted_on_without_asking() {
        let bytes = encoding_rs::GB18030.encode("中文小说测试内容").0.into_owned();
        let report = report_from_detection(encoding_rs::GB18030, &bytes);
        assert_eq!(report.label, "GBK");
        assert!(!report.needs_choice);
    }

    #[test]
    fn utf8_round_trips_through_detection() {
        let text = "第一章 开始\r\n\r\n第二章 继续\r\n";
        let report = detect_encoding(text.as_bytes(), true);
        assert_eq!(report.label, "UTF-8");
        assert!(!report.strictly_clean, "strictly_clean is GB-family only");
    }

    #[test]
    fn a_report_that_needs_a_choice_is_cleared_by_an_override() {
        // The end-to-end case is the corpus test below, on the real file that provokes it.
        let report = report_from_detection(
            encoding_rs::WINDOWS_1252,
            &encoding_rs::GB18030.encode("中文小说").0,
        );
        assert!(report.needs_choice);
        let overridden = report_for_override(&encoding_rs::GB18030.encode("中文小说").0, "GBK")
            .unwrap();
        assert!(!overridden.needs_choice);
    }

    #[test]
    fn an_override_decodes_without_asking() {
        let mut bytes = encoding_rs::GB18030.encode("中文小说测试内容中文小说").0.into_owned();
        bytes.insert(6, 0x80);
        match load_book(&bytes, Some("GBK")).unwrap() {
            LoadOutcome::Loaded(content) => {
                assert_eq!(content.encoding.label, "GBK");
                assert!(content.encoding.overridden);
            }
            LoadOutcome::NeedsEncodingChoice(_) => {
                panic!("an explicit override must never ask again")
            }
        }
    }

    #[test]
    fn unknown_override_labels_are_rejected() {
        assert!(load_book(b"abc", Some("definitely-not-an-encoding")).is_err());
    }

    #[test]
    fn gb_labels_collapse_onto_one_decoder() {
        for label in ["gbk", "GB2312", "gb18030"] {
            assert_eq!(
                encoding_for_label(label).map(|e| e.name()),
                Some(encoding_rs::GB18030.name()),
                "{} must resolve to the one GB decoder",
                label
            );
        }
    }

    #[test]
    fn every_corpus_book_decodes_to_readable_chinese() {
        let books = corpus_books();
        if books.is_empty() {
            return;
        }
        assert_eq!(books.len(), 57, "corpus size changed — update the expectations");

        for path in books {
            let bytes = std::fs::read(&path).expect("corpus file is readable");
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            let outcome = load_book(&bytes, None).expect("load must not error");
            match outcome {
                LoadOutcome::Loaded(content) => {
                    assert_ne!(name, MIXED_ENCODING_BOOK, "the mixed file must not open silently");
                    assert_eq!(content.encoding.label, "GBK", "{}", name);
                    assert!(content.line_count() > 1_000, "{}", name);
                    // Mojibake would be Latin-1 letters, not Han. Sample the middle of
                    // the book so a clean header cannot carry the assertion.
                    let middle = content.slice(content.line_count() / 2, content.line_count() / 2 + 200);
                    let han = middle
                        .iter()
                        .flat_map(|line| line.chars())
                        .filter(|c| ('\u{4E00}'..='\u{9FFF}').contains(c))
                        .count();
                    assert!(han > 100, "{} decoded without Chinese characters", name);
                }
                LoadOutcome::NeedsEncodingChoice(report) => {
                    assert_eq!(name, MIXED_ENCODING_BOOK, "unexpected book asking for its encoding: {}", name);
                    assert!(report.needs_choice);
                }
            }
        }
    }

    #[test]
    fn the_mixed_encoding_book_is_flagged_and_overridable() {
        let Some(bytes) = corpus_file(MIXED_ENCODING_BOOK) else {
            return;
        };
        match load_book(&bytes, None).expect("load must not error") {
            LoadOutcome::NeedsEncodingChoice(report) => {
                assert!(report.needs_choice);
                assert!(!report.candidates.is_empty(), "an override needs choices");
                assert!(report.candidates.iter().all(|c| c != "windows-1252"));
            }
            LoadOutcome::Loaded(_) => panic!("the mixed-encoding book must not open silently"),
        }
        match load_book(&bytes, Some("GBK")).expect("override must not error") {
            LoadOutcome::Loaded(content) => assert!(content.line_count() > 0),
            LoadOutcome::NeedsEncodingChoice(_) => panic!("override must decode"),
        }
    }

    #[test]
    fn a_book_reaching_outside_gbk_reports_gbk_but_not_strictly_clean() {
        let Some(bytes) = corpus_file(GB18030_BOOK) else {
            return;
        };
        // Its user-defined code points stand thousands of lines in, so the prefix alone calls the book
        // clean. Hence `load_book`, whose answer the UI gets.
        assert!(
            detect_encoding(&bytes[..PREFIX_BYTES], false).strictly_clean,
            "precondition: the prefix is clean, which is why prefix-only would be wrong"
        );
        let content = match load_book(&bytes, None).unwrap() {
            LoadOutcome::Loaded(content) => content,
            LoadOutcome::NeedsEncodingChoice(_) => panic!("this book decodes"),
        };
        assert_eq!(content.encoding.label, "GBK");
        assert!(
            !content.encoding.strictly_clean,
            "a book reaching outside GBK proper is not strictly clean"
        );
    }

    #[test]
    fn a_plain_gbk_book_is_strictly_clean() {
        let Some(bytes) = corpus_file(GBK_CRLF_BOOK) else {
            return;
        };
        let content = match load_book(&bytes, None).unwrap() {
            LoadOutcome::Loaded(content) => content,
            LoadOutcome::NeedsEncodingChoice(_) => panic!("this book decodes"),
        };
        assert_eq!(content.encoding.label, "GBK");
        assert!(content.encoding.strictly_clean);
    }

    #[test]
    fn both_line_ending_conventions_index_identically() {
        let Some(crlf_bytes) = corpus_file(GBK_CRLF_BOOK) else {
            return;
        };
        let lf_bytes = corpus_file(LF_ONLY_BOOK).expect("corpus present");

        // Without both conventions in the corpus this test would assert nothing.
        assert!(crlf_bytes.windows(2).any(|w| w == b"\r\n"));
        assert!(!lf_bytes.windows(2).any(|w| w == b"\r\n"));

        for bytes in [crlf_bytes, lf_bytes] {
            let content = match load_book(&bytes, Some("GBK")).unwrap() {
                LoadOutcome::Loaded(content) => content,
                LoadOutcome::NeedsEncodingChoice(_) => panic!("override must decode"),
            };
            let sample = content.slice(0, 5_000);
            assert!(sample.iter().all(|line| !line.contains('\r')));
            assert!(sample.iter().all(|line| !line.contains('\n')));
            assert!(
                sample.iter().any(|line| line.is_empty()),
                "blank lines must survive into the index"
            );
        }
    }

    #[test]
    fn line_numbers_match_the_files_own_numbering() {
        let Some(bytes) = corpus_file(LF_ONLY_BOOK) else {
            return;
        };
        let content = match load_book(&bytes, Some("GBK")).unwrap() {
            LoadOutcome::Loaded(content) => content,
            LoadOutcome::NeedsEncodingChoice(_) => panic!("override must decode"),
        };
        // LF-only, so its line count is its LF count, plus one for a final line with no terminator.
        let newlines = bytes.iter().filter(|b| **b == b'\n').count();
        let unterminated_tail = usize::from(*bytes.last().unwrap() != b'\n');
        assert_eq!(content.line_count(), newlines + unterminated_tail);
    }
}

