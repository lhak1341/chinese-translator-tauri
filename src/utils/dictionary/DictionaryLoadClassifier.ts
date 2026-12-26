/**
 * Pure classifier for dictionary batch-load outcomes.
 *
 * The boundary rule: all-fail → engine initialises with empty tries → garbage
 * translations → surface as a load error. Partial-fail → degraded coverage but
 * translation still works → surface as a warning only. This rule is the domain
 * logic that was previously embedded in DictionaryContext's useEffect.
 */

import { isValidDictionaryId } from './DictionaryIdClassifier';

export type LoadOutcome =
  | { severity: 'ok' }
  | { severity: 'warning'; message: string; failedIds: string[]; total: number }
  | { severity: 'critical'; message: string };

/** File names for a sentence: the first three, then how many more. */
function fileList(ids: readonly string[]): string {
  const names = ids.slice(0, 3).map((id) => `${id}.json`);
  if (ids.length > 3) return `${names.join(', ')} and ${ids.length - 3} more`;
  return names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    : names[0];
}

/**
 * What to do about unread dictionaries, naming their files. A file whose name the app refuses
 * (`isValidDictionaryId`; Rust still lists it, ADR-060) needs a new name: reading it again
 * never helps, and Cmd-R is what lists the folder again.
 */
export function unreadAdvice(ids: readonly string[]): string {
  const misnamed = ids.filter((id) => !isValidDictionaryId(id));
  const unreadable = ids.filter(isValidDictionaryId);
  const advice: string[] = [];
  if (unreadable.length > 0) {
    advice.push(`Reload ${fileList(unreadable)}; if that fails, fix the file first.`);
  }
  if (misnamed.length > 0) {
    advice.push(
      `Rename ${fileList(misnamed)} in Finder, using only letters A-Z (no accents), digits and _ . -, then press Cmd-R.`
    );
  }
  return advice.join(' ');
}

/**
 * Classify the result of a parallel dictionary batch load.
 *
 * @param stillFailedIds - IDs that failed even after serial retry
 * @param total - Total number of dictionaries attempted
 */
export function classifyLoadResult(stillFailedIds: string[], total: number): LoadOutcome {
  const successful = total - stillFailedIds.length;

  if (successful === 0 && total > 0) {
    return {
      severity: 'critical',
      message: `All ${total} dictionaries failed to load. Translation unavailable.`,
    };
  }

  if (stillFailedIds.length > 0) {
    return {
      severity: 'warning',
      message: `${stillFailedIds.length} of ${total} dictionaries failed to load. ${unreadAdvice(stillFailedIds)}`,
      failedIds: stillFailedIds,
      total,
    };
  }

  return { severity: 'ok' };
}
