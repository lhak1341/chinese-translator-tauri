/**
 * Carries a dictionary's new id into every saved file of ours that names it (GLOSSARY.md
 * "Dictionary id holder"): the book records, the intentional marks and the presets. Called by
 * the Book Binding Store's rename and tier move, on its queue, once Rust has moved the files and
 * rewritten `config.json`'s own keys (ADR-060). A new saved holder is one more field here.
 *
 * What holds an id in memory (the Basket, the selection, undo history) is not here: it follows
 * the Dictionary Store's `onRename`, in the turn that drops the old id (ADR-067 addendum).
 */

import { transformAppConfig } from '../appConfig';
import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import {
  dropFromDictionarySets,
  renameBoundDictionary,
  unbindDictionary,
} from '../reader/BookRecordsBackend';
import { tierOf } from './DictionaryIdClassifier';
import { presetsAfterRename } from './DictionaryPresets';
import { renameMarkedDictionary } from './IntentionalMarksBackend';

/** Per holder: `null` once it names the new id, else why it does not, worded for the reader. */
export interface CarryResult {
  bookRecords: string | null;
  marks: string | null;
  presets: string | null;
}

/** The records, by what the two ids' tiers make of the change. A book binds only to fiction, so
 * a promoted dictionary leaves every binding for its books' sets, and a demoted one leaves
 * every set. */
function carryIntoBookRecords(oldId: string, newId: string): Promise<void> {
  const wasFiction = tierOf(oldId) === 'fiction';
  const isFiction = tierOf(newId) === 'fiction';
  if (wasFiction && !isFiction) return unbindDictionary(oldId, newId);
  if (!wasFiction && isFiction) return dropFromDictionarySets(oldId);
  return renameBoundDictionary(oldId, newId);
}

/** A preset never holds fiction, so a demoted dictionary leaves it (`presetsAfterRename`). */
function carryIntoPresets(oldId: string, newId: string): Promise<void> {
  return transformAppConfig((config) => {
    const presets = presetsAfterRename(config.ui.dictionaryPresets, oldId, newId);
    return {
      value:
        presets === config.ui.dictionaryPresets
          ? config
          : { ...config, ui: { ...config.ui, dictionaryPresets: presets } },
      result: undefined,
    };
  });
}

async function outcome(holder: string, carry: () => Promise<void>): Promise<string | null> {
  try {
    await carry();
    return null;
  } catch (cause) {
    logger.error(`Failed to carry a dictionary's new id: ${holder}`, cause);
    return `${holder} still name the old dictionary: ${extractErrorMessage(cause)}`;
  }
}

/**
 * Carries `oldId` → `newId`, a rename, a promotion or a demotion: which one is read off the two
 * ids. Every holder is tried whatever happens to the others. Never rejects, and rolls nothing
 * back: the files did move, so each failure is reported instead.
 */
export async function carryDictionaryId(oldId: string, newId: string): Promise<CarryResult> {
  return {
    bookRecords: await outcome('books that use it', () => carryIntoBookRecords(oldId, newId)),
    marks: await outcome('intentional duplicates', () => renameMarkedDictionary(oldId, newId)),
    presets: await outcome('presets', () => carryIntoPresets(oldId, newId)),
  };
}
