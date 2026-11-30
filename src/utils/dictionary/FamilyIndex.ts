/**
 * The **family index** (GLOSSARY.md "Family index"): every copy of every source held by the
 * dictionaries of one move family, read once per Dictionary Store snapshot, family and active
 * list. The Worklist's duplicate groups (`DuplicateGroups.ts`) and the Basket's search index
 * (`BasketSearch.ts`) are both built over it. Pure: no React, no store.
 *
 * - Only dictionaries in memory count. An unread one is absent from the snapshot (ADR-053), so
 *   it is left out.
 * - Lookup tables (`characters`, `conversion`, `punctuation`) have no move family and are
 *   never read.
 * - Dictionaries are read in display order (`inDisplayOrder`, never disk order), so each
 *   source's copies are in that order, and sources are in the order of their first copy.
 */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import { entryFields, type EntryFields } from './EntryValue';
import { getMoveFamily, inDisplayOrder, type MoveFamily } from './DictionaryIdClassifier';

type Dictionaries = Readonly<Record<string, Record<string, DictionaryEntryValue | string>>>;

/** One dictionary's copy of a source. */
export interface FamilyCopy {
  dictionaryId: string;
  fields: EntryFields;
  /** Whether translations read this dictionary under the current active list. */
  active: boolean;
}

export interface FamilyIndex {
  family: MoveFamily;
  /** The snapshot the index was read from: a plan made over what it shows reads this. */
  dictionaries: Dictionaries;
  /** Dictionaries of the family in memory, in display order. */
  dictionaryIds: readonly string[];
  /** Every source of the family, to its copies in display order. */
  bySource: ReadonlyMap<string, readonly FamilyCopy[]>;
}

/** A source's key within its family: unique across both families. */
export function groupKey(family: MoveFamily, source: string): string {
  return family + '\t' + source;
}

/**
 * Every copy of every source of `family`. `isActive(id)` says whether translations read a
 * dictionary now (`isActiveDictionary`).
 */
export function buildFamilyIndex(
  dictionaries: Dictionaries,
  family: MoveFamily,
  isActive: (dictionaryId: string) => boolean
): FamilyIndex {
  const dictionaryIds = inDisplayOrder(
    Object.keys(dictionaries).filter((id) => getMoveFamily(id) === family)
  );
  const bySource = new Map<string, FamilyCopy[]>();
  for (const dictionaryId of dictionaryIds) {
    const dictionary = dictionaries[dictionaryId];
    if (!dictionary) continue;
    const active = isActive(dictionaryId);
    for (const [source, value] of Object.entries(dictionary)) {
      const copy: FamilyCopy = { dictionaryId, fields: entryFields(value), active };
      const copies = bySource.get(source);
      if (copies) copies.push(copy);
      else bySource.set(source, [copy]);
    }
  }
  return { family, dictionaries, dictionaryIds, bySource };
}
