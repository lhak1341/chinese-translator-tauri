import type { ChapterHeader, ChapterPatternId } from '../../types/ReaderTypes';

/** The override never overwrites the elected pattern, so clearing it falls back to election without
 * running it again. */
export function patternInEffect(
  manualPattern: ChapterPatternId | null,
  electedPattern: ChapterPatternId | null
): ChapterPatternId | null {
  return manualPattern ?? electedPattern;
}

/** `-1` when `line` precedes every header. `headers` must be in ascending line order, as
 * `chapter_outline.rs` returns them. */
export function currentChapterIndex(headers: ChapterHeader[], line: number): number {
  let lo = 0;
  let hi = headers.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (headers[mid].line <= line) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

/**
 * The header a `[`/`]` step jumps to, or `null` when there is none that way.
 *
 * `-1` follows a media player's previous-track button: from inside a chapter it returns to that
 * chapter's start, and from the header line itself it goes to the chapter before. Skipping straight
 * to the one before felt like a mistake deep in a long chapter.
 */
export function stepChapter(
  headers: ChapterHeader[],
  line: number,
  direction: -1 | 1
): ChapterHeader | null {
  const index = currentChapterIndex(headers, line);
  if (direction === 1) return headers[index + 1] ?? null;
  if (index >= 0 && line > headers[index].line) return headers[index];
  return headers[index - 1] ?? null;
}
