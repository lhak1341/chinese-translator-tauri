import { sanitizeString } from '../configValidation';
import type { RowRun } from './ReaderHighlight';

/**
 * The hover tooltip for a run, built once per run rather than once per render.
 *
 * `sanitizeString` is a regex pass, and the tooltip needs two of them. Inline in the JSX
 * that was thousands of regex passes per render across three panels of fifty-odd rows,
 * paid on every render, for a string only ever read if the pointer comes to rest on that
 * exact span. Runs are replaced wholesale by a rebuild, so keying on a run's own identity
 * is exact rather than a heuristic, and a `WeakMap` needs no eviction rule.
 */
const titleCache = new WeakMap<RowRun, string>();

export function segmentTitle(segment: RowRun): string {
  const cached = titleCache.get(segment);
  if (cached !== undefined) return cached;
  const title = `"${sanitizeString(segment.originalText ?? '', 100)}" → "${sanitizeString(
    segment.translatedText ?? '',
    100
  )}" (${segment.source ?? 'unknown'})`;
  titleCache.set(segment, title);
  return title;
}
