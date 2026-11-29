/**
 * **Intentional marks** (GLOSSARY.md "Intentional duplicate"): the duplicate groups the user
 * keeps on purpose, as `intentional-duplicates.json` stores them. Pure: the App File around
 * it is `IntentionalMarksBackend.ts`.
 *
 * A mark names a group by its move family, its source and the sorted set of dictionaries
 * holding a copy. Editing a copy changes none of the three, so it keeps the mark; a copy
 * added, deleted or moved changes the set, so the mark no longer matches the group and lapses
 * (it is ignored, and pruned the next time a mark for that source is written).
 */

import {
  getMoveFamily,
  hasPairedPatterns,
  toPatternsId,
  type MoveFamily,
} from './DictionaryIdClassifier';

export interface IntentionalMark {
  family: MoveFamily;
  source: string;
  /** Sorted, no repeats: every dictionary holding a copy when the mark was written. */
  dictionaryIds: readonly string[];
}

/** The file's value. Replaced, never mutated. */
export interface IntentionalMarks {
  marks: readonly IntentionalMark[];
}

export const NO_INTENTIONAL_MARKS: IntentionalMarks = Object.freeze({ marks: [] });

/** The mark for a group of `family` holding `source` in `dictionaryIds` (any order). */
export function intentionalMark(
  family: MoveFamily,
  source: string,
  dictionaryIds: readonly string[]
): IntentionalMark {
  return { family, source, dictionaryIds: [...new Set(dictionaryIds)].sort() };
}

/** One string per mark: equal for two marks naming the same group. */
export function intentionalMarkKey(mark: IntentionalMark): string {
  return JSON.stringify([mark.family, mark.source, mark.dictionaryIds]);
}

function sameSource(a: IntentionalMark, b: IntentionalMark): boolean {
  return a.family === b.family && a.source === b.source;
}

/** `marks` with `mark` in it. Any other mark for the same source has lapsed (a source has
 * one set of holders at a time) and is dropped. `marks` itself when it already holds it. */
export function withIntentionalMark(
  marks: IntentionalMarks,
  mark: IntentionalMark
): IntentionalMarks {
  const forSource = marks.marks.filter((m) => sameSource(m, mark));
  if (forSource.length === 1 && intentionalMarkKey(forSource[0]) === intentionalMarkKey(mark)) {
    return marks;
  }
  return { marks: [...marks.marks.filter((m) => !sameSource(m, mark)), mark] };
}

/** `marks` without `mark`; `marks` itself when it never held it. */
export function withoutIntentionalMark(
  marks: IntentionalMarks,
  mark: IntentionalMark
): IntentionalMarks {
  const key = intentionalMarkKey(mark);
  const kept = marks.marks.filter((m) => intentionalMarkKey(m) !== key);
  return kept.length === marks.marks.length ? marks : { marks: kept };
}

/**
 * `marks` after a dictionary rename: every mark holding `oldId` holds `newId` instead. A
 * fiction or generic proper-noun dictionary is one half of a pair, and Rust renames its
 * patterns half with it, so that id is carried too. `marks` itself when no mark names either.
 */
export function intentionalMarksAfterRename(
  marks: IntentionalMarks,
  oldId: string,
  newId: string
): IntentionalMarks {
  const renames = new Map([[oldId, newId]]);
  if (hasPairedPatterns(oldId) && hasPairedPatterns(newId)) {
    renames.set(toPatternsId(oldId), toPatternsId(newId));
  }
  let changed = false;
  const next = marks.marks.map((mark) => {
    if (!mark.dictionaryIds.some((id) => renames.has(id))) return mark;
    changed = true;
    return intentionalMark(
      mark.family,
      mark.source,
      mark.dictionaryIds.map((id) => renames.get(id) ?? id)
    );
  });
  return changed ? { marks: next } : marks;
}

/** Every move family a stored mark may name (a `Record`, so a new family fails to compile). */
const STORED_FAMILIES: Record<MoveFamily, true> = { lexical: true, patterns: true };

function isMoveFamily(value: unknown): value is MoveFamily {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STORED_FAMILIES, value);
}

/** One stored mark, or `null` for anything that is not one. Ids of another family than the
 * mark's are not a group, nor is a set of fewer than two. */
function parseMark(raw: unknown): IntentionalMark | null {
  if (!raw || typeof raw !== 'object') return null;
  const { family, source, dictionaryIds } = raw as Record<string, unknown>;
  if (!isMoveFamily(family)) return null;
  if (typeof source !== 'string' || source.length === 0) return null;
  if (!Array.isArray(dictionaryIds)) return null;
  if (!dictionaryIds.every((id): id is string => typeof id === 'string')) return null;
  const mark = intentionalMark(family, source, dictionaryIds);
  if (mark.dictionaryIds.length < 2) return null;
  if (!mark.dictionaryIds.every((id) => getMoveFamily(id) === family)) return null;
  return mark;
}

/** The file's `data` as marks: an absent or empty file (`{}`, Rust's empty value) is no
 * marks; a malformed mark is dropped and counted. Never throws. */
export function parseIntentionalMarks(data: unknown): { value: IntentionalMarks; dropped: number } {
  const raw = data && typeof data === 'object' ? (data as { marks?: unknown }).marks : undefined;
  if (!Array.isArray(raw)) return { value: { marks: [] }, dropped: 0 };
  const marks: IntentionalMark[] = [];
  let dropped = 0;
  for (const item of raw) {
    const mark = parseMark(item);
    if (mark) marks.push(mark);
    else dropped++;
  }
  return { value: { marks }, dropped };
}
