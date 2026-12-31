import { sanitizeString } from '../configValidation';
import type { NativeRun } from './NativeLines';

/**
 * A tooltip takes two regex passes (`sanitizeString`) and is read only if the pointer rests on its
 * run, while lighting an entry in the Reader re-renders every run on screen. A line's runs are
 * replaced whole when it is translated again, so a run's identity is an exact key.
 */
const titleCache = new WeakMap<NativeRun, string>();

export function segmentTitle(segment: NativeRun): string {
  const cached = titleCache.get(segment);
  if (cached !== undefined) return cached;
  const title = `"${sanitizeString(segment.originalText ?? '', 100)}" → "${sanitizeString(
    segment.translatedText ?? '',
    100
  )}" (${segment.source ?? 'unknown'})`;
  titleCache.set(segment, title);
  return title;
}
