//! Chapter-outline IPC over the open book, reached through `open_book_handle`: `BookCache`'s internals
//! stay private to `book_commands.rs`.

use tauri::State;

use crate::book_commands::{self, BookCache};
use crate::chapter_outline::{self, ChapterHeader, ChapterOutline, PatternId};

fn detect_chapter_outline_impl(cache: &BookCache, fingerprint: &str) -> Result<ChapterOutline, String> {
    let book = book_commands::open_book_handle(cache, fingerprint)?;
    Ok(chapter_outline::elect(&book.line_slices()))
}

fn chapter_headers_for_pattern_impl(
    cache: &BookCache,
    fingerprint: &str,
    pattern: PatternId,
) -> Result<Vec<ChapterHeader>, String> {
    let book = book_commands::open_book_handle(cache, fingerprint)?;
    Ok(chapter_outline::headers_for_pattern(&book.line_slices(), pattern))
}

/// Called when the book record holds no outline: on the first open, or after an open that decoded the
/// book differently (`refreshBookRecord`). The record keeps the winner and every candidate's stats, and
/// later opens call `chapter_headers_for_pattern` instead.
#[tauri::command]
pub async fn detect_chapter_outline(
    cache: State<'_, BookCache>,
    fingerprint: String,
) -> Result<ChapterOutline, String> {
    detect_chapter_outline_impl(&cache, &fingerprint)
}

/// Bypasses election: for a later open of a book already elected, and for a pattern the user picks.
#[tauri::command]
pub async fn chapter_headers_for_pattern(
    cache: State<'_, BookCache>,
    fingerprint: String,
    pattern: PatternId,
) -> Result<Vec<ChapterHeader>, String> {
    chapter_headers_for_pattern_impl(&cache, &fingerprint, pattern)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book_commands::tests::cache_with_open_book;

    fn eight_chapter_book() -> String {
        let mut text = String::new();
        for n in 1..=8 {
            text.push_str(&format!("第{n}章 标题{n}\r\n"));
            for _ in 0..10 {
                text.push_str("正文正文正文\r\n");
            }
        }
        text
    }

    #[test]
    fn detect_chapter_outline_elects_over_the_open_book() {
        let (cache, fingerprint) = cache_with_open_book(&eight_chapter_book());
        let outline = detect_chapter_outline_impl(&cache, &fingerprint).expect("election succeeds");
        assert_eq!(outline.elected, Some(PatternId::Chapter));
        assert_eq!(outline.headers.len(), 8);
    }

    #[test]
    fn detect_chapter_outline_rejects_a_fingerprint_mismatch() {
        let (cache, _) = cache_with_open_book(&eight_chapter_book());
        let error = detect_chapter_outline_impl(&cache, "some-other-fingerprint").unwrap_err();
        assert_eq!(error, "A different book is open");
    }

    #[test]
    fn detect_chapter_outline_reports_no_open_book() {
        let cache = BookCache::new();
        let error = detect_chapter_outline_impl(&cache, "anything").unwrap_err();
        assert_eq!(error, "No book is open");
    }

    #[test]
    fn chapter_headers_for_pattern_bypasses_election() {
        let mut text = eight_chapter_book();
        text.push_str("第1卷 卷标题\r\n");
        let (cache, fingerprint) = cache_with_open_book(&text);

        let headers =
            chapter_headers_for_pattern_impl(&cache, &fingerprint, PatternId::Volume)
                .expect("headers succeed");
        assert_eq!(headers.len(), 1);
        assert_eq!(headers[0].title, "第1卷 卷标题");
    }

    #[test]
    fn chapter_headers_for_pattern_rejects_a_fingerprint_mismatch() {
        let (cache, _) = cache_with_open_book(&eight_chapter_book());
        let error =
            chapter_headers_for_pattern_impl(&cache, "some-other-fingerprint", PatternId::Chapter)
                .unwrap_err();
        assert_eq!(error, "A different book is open");
    }
}
