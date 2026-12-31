import type { DictionaryData, DictionaryEntryValue } from '../../types/DictionaryTypes';
import { sanitizeDictionaryEntry } from './DictionaryEntrySanitizer';
import { inDisplayOrder } from './DictionaryIdClassifier';
import { entryFields } from './EntryValue';

/** The entry the Add form's notice names (GLOSSARY.md "Existing entry"). */
export interface ExistingEntry {
  dictionaryId: string;
  translation: string;
  /** The match is in the target, so saving overwrites it. */
  inTarget: boolean;
}

/**
 * The existing entry that matters for adding `source` to `target`: the target's own when it
 * holds the source (saving would overwrite it), else the first holder in the dictionary display
 * order. Disk order never decides, since a holder listed before the target would hide the
 * overwrite. Lookup tables count as holders. `editedSource` is the entry being edited, which is
 * not "existing" for itself.
 */
export function findExistingEntry(
  dictionaries: Readonly<Record<string, DictionaryData | undefined>>,
  source: string,
  target: string,
  editedSource?: string
): ExistingEntry | null {
  const key = sanitizeDictionaryEntry(source, '').source;
  if (!key || key === editedSource) return null;
  for (const dictionaryId of inDisplayOrder(Object.keys(dictionaries), target)) {
    const dictionary = dictionaries[dictionaryId];
    if (!dictionary || !Object.prototype.hasOwnProperty.call(dictionary, key)) continue;
    const value = dictionary[key];
    if (!value) continue;
    return {
      dictionaryId,
      translation: entryFields(value as DictionaryEntryValue).translation,
      inTarget: dictionaryId === target,
    };
  }
  return null;
}
