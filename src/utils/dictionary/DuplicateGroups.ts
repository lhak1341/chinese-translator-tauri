/**
 * The Worklist's **duplicate groups** (GLOSSARY.md "Worklist"): one source held by two or more
 * dictionaries of one move family (GLOSSARY.md "Move family"), read off the family index
 * (`FamilyIndex.ts`, which decides which dictionaries count and in what order). Pure: no
 * React, no store.
 *
 * - A source held as a pattern and as a phrase or proper noun is one copy in each family, so it
 *   forms no group: only a family holding two or more copies does.
 *
 * Each group is classified once, here, and the Worklist's filters read the classes.
 */

import type { EntryFields } from './EntryValue';
import { entryCapabilities, tierOf, type MoveFamily } from './DictionaryIdClassifier';
import { groupKey, type FamilyCopy, type FamilyIndex } from './FamilyIndex';
import { foldForSearch } from '../text/foldForSearch';

export interface DuplicateGroup {
  /** `family` + source: unique across both families. */
  key: string;
  family: MoveFamily;
  source: string;
  /** Every copy, in dictionary display order (`inDisplayOrder`). */
  copies: readonly FamilyCopy[];
  /** The translation or any metadata field differs between two copies. */
  differs: boolean;
  /** At least one copy lives in a dictionary translations do not read right now. */
  involvesInactive: boolean;
  /** Every copy lives in a fiction dictionary (GLOSSARY.md "Per-novel duplicate"). */
  allFiction: boolean;
}

/** The Worklist's filters. `perNovel` and `differs` never share a group, and an intentional
 * group shows under `intentional` alone. */
export type WorklistFilter = 'differs' | 'same' | 'inactive' | 'perNovel' | 'all' | 'intentional';

export const WORKLIST_FILTERS: readonly WorklistFilter[] = [
  'differs',
  'same',
  'inactive',
  'perNovel',
  'all',
  'intentional',
];

function sortedTypes(types: Record<string, string[]>): string {
  return JSON.stringify(
    Object.keys(types)
      .sort()
      .map((name) => [name, [...types[name]].sort()])
  );
}

/** The fields a duplicate group's copies are compared on: every field an entry stores. */
export type ComparedField = keyof EntryFields;

export const COMPARED_FIELDS: readonly ComparedField[] = [
  'translation',
  'allowAsPatternVariable',
  'semanticType',
  'allowedVariableTypes',
];

/**
 * What a copy means, field by field, as the comparison reads it. A proper noun's VAR flag is
 * never read (`variableFlag: 'always'`, and stored `false` on almost every entry), so it
 * compares as on: otherwise every proper noun held in `phrases` with VAR on would "differ"
 * over a flag that changes nothing.
 */
function comparable(copy: FamilyCopy): Record<ComparedField, string> {
  const { translation, allowAsPatternVariable, semanticType, allowedVariableTypes } = copy.fields;
  const flag = entryCapabilities(copy.dictionaryId).variableFlag;
  return {
    translation,
    allowAsPatternVariable: String(flag === 'always' ? true : allowAsPatternVariable),
    semanticType,
    allowedVariableTypes: sortedTypes(allowedVariableTypes),
  };
}

/** The fields on which two of `copies` disagree: the one rule behind *Differs* and the
 * Worklist card's "differs" marks. */
export function differingFields(copies: readonly FamilyCopy[]): Set<ComparedField> {
  const read = copies.map(comparable);
  return new Set(
    COMPARED_FIELDS.filter((field) => new Set(read.map((fields) => fields[field])).size > 1)
  );
}

/** Every duplicate group of the index's family, ordered by most copies first, then by source. */
export function buildDuplicateGroups(index: FamilyIndex): DuplicateGroup[] {
  const { family } = index;
  const groups: DuplicateGroup[] = [];
  for (const [source, copies] of index.bySource) {
    if (copies.length < 2) continue;
    groups.push({
      key: groupKey(family, source),
      family,
      source,
      copies,
      differs: differingFields(copies).size > 0,
      involvesInactive: copies.some((copy) => !copy.active),
      allFiction: copies.every((copy) => tierOf(copy.dictionaryId) === 'fiction'),
    });
  }
  return groups.sort(
    (a, b) =>
      b.copies.length - a.copies.length || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0)
  );
}

/**
 * Whether `group` shows under `filter`. A differing group whose copies all live in fiction
 * dictionaries is a per-novel duplicate: a book reads one fiction dictionary, so no book sees
 * two of its copies. It leaves *Differs* for *Per novel* without a mark. One that agrees stays
 * under *Same translation*, a candidate for promotion into a generic dictionary.
 *
 * A group the user marked intentional (`intentional`, read from the marks file by the caller)
 * leaves every other filter, *All* included, and shows under *Intentional* only.
 */
export function passesWorklistFilter(
  group: DuplicateGroup,
  filter: WorklistFilter,
  intentional: boolean
): boolean {
  if (filter === 'intentional') return intentional;
  if (intentional) return false;
  switch (filter) {
    case 'differs':
      return group.differs && !group.allFiction;
    case 'same':
      return !group.differs;
    case 'inactive':
      return group.involvesInactive;
    case 'perNovel':
      return group.differs && group.allFiction;
    case 'all':
      return true;
  }
}

/** Whether `group` matches the Worklist's text box: a case-insensitive substring of its
 * source or of any copy's translation. An empty query matches everything. */
export function matchesWorklistQuery(group: DuplicateGroup, query: string): boolean {
  const needle = foldForSearch(query.trim());
  if (!needle) return true;
  return (
    foldForSearch(group.source).includes(needle) ||
    group.copies.some((copy) => foldForSearch(copy.fields.translation).includes(needle))
  );
}
