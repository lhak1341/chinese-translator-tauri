/**
 * What the Worklist's duplicate groups and the Basket's search are both built over (GLOSSARY.md
 * "Family index"). Dictionaries are read in display order, so each source's copies are in that
 * order, and sources are in the order of their first copy.
 */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import { entryFields, type EntryFields } from './EntryValue';
import { getMoveFamily, inDisplayOrder, type MoveFamily } from './DictionaryIdClassifier';

type Dictionaries = Readonly<Record<string, Record<string, DictionaryEntryValue | string>>>;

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
  /** Those in memory, in display order. */
  dictionaryIds: readonly string[];
  bySource: ReadonlyMap<string, readonly FamilyCopy[]>;
}

/** A source's key within its family: unique across both families. */
export function groupKey(family: MoveFamily, source: string): string {
  return family + '\t' + source;
}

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
