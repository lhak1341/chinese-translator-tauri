/** The Worklist's duplicate groups (GLOSSARY.md "Worklist"). A source held as a pattern and as a
 * phrase or proper noun is one copy in each family, so it forms no group. */

import type { EntryFields } from './EntryValue';
import { entryCapabilities, tierOf, type MoveFamily } from './DictionaryIdClassifier';
import { groupKey, type FamilyCopy, type FamilyIndex } from './FamilyIndex';
import { foldForSearch } from '../text/foldForSearch';

export interface DuplicateGroup {
  key: string;
  family: MoveFamily;
  source: string;
  copies: readonly FamilyCopy[];
  differs: boolean;
  /** A copy lives in a dictionary that translations do not read now. */
  involvesInactive: boolean;
  allFiction: boolean;
}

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

export type ComparedField = keyof EntryFields;

const COMPARED_FIELDS: readonly ComparedField[] = [
  'translation',
  'allowAsPatternVariable',
  'semanticType',
  'allowedVariableTypes',
];

/**
 * A copy's fields as the comparison reads them. A proper noun's VAR flag is never read
 * (`variableFlag: 'always'`, and stored `false` on almost every entry), so it compares as on:
 * otherwise every proper noun held in `phrases` with VAR on would "differ" over a flag that changes
 * nothing.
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

/** The one rule behind *Differs*, the survivor card's "differs" marks, and which Basket conflicts
 * merge on their own. */
export function differingFields(copies: readonly FamilyCopy[]): Set<ComparedField> {
  const read = copies.map(comparable);
  return new Set(
    COMPARED_FIELDS.filter((field) => new Set(read.map((fields) => fields[field])).size > 1)
  );
}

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
 * A differing group whose copies all live in fiction dictionaries leaves *Differs* for *Per novel*:
 * a book reads one fiction dictionary, so no book sees two of its copies. One that agrees stays
 * under *Same translation*, a candidate for promotion into a generic dictionary.
 *
 * An intentional group leaves every other filter, *All* included.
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

export function matchesWorklistQuery(group: DuplicateGroup, query: string): boolean {
  const needle = foldForSearch(query.trim());
  if (!needle) return true;
  return (
    foldForSearch(group.source).includes(needle) ||
    group.copies.some((copy) => foldForSearch(copy.fields.translation).includes(needle))
  );
}
