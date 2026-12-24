/**
 * Carries a dictionary's new id into every saved file of ours that names it (GLOSSARY.md
 * "Dictionary id holder"): the book records, the intentional marks and the presets. Called by
 * the Book Binding Store's rename and tier move, on its queue, once Rust has moved the files and
 * rewritten `config.json`'s own keys (ADR-060). A new saved holder is one more field here.
 *
 * What holds an id in memory (the Basket, the selection, undo history, the open book's binding)
 * is not here: it follows the Dictionary Store's `onRename`, in the turn that drops the old id
 * (ADR-067 addendum). The binding's rule is here all the same (`bindingAfterRename`), since it
 * reads the tiers as the records' rewrite does.
 */

import { transformAppConfig } from '../appConfig';
import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import {
  dropFromDictionarySets,
  renameBoundDictionary,
  unbindDictionary,
} from '../reader/records/BookRecordsBackend';
import { tierOf, type DictionaryRename } from './DictionaryIdClassifier';
import type { BookBinding } from '../../types/ReaderTypes';
import { presetsAfterRename } from './DictionaryPresets';
import { renameMarkedDictionary } from './IntentionalMarksBackend';

/** Per holder: `null` once it names the new id, else why it does not, worded for the reader. */
export interface CarryResult {
  bookRecords: string | null;
  marks: string | null;
  presets: string | null;
}

/** What the two ids' tiers make of a change of id: a promotion (fiction to generic), a demotion
 * (generic to fiction), or a rename within one tier. */
export type RenameKind = 'rename' | 'promote' | 'demote';

export function renameKind(oldId: string, newId: string): RenameKind {
  const wasFiction = tierOf(oldId) === 'fiction';
  const isFiction = tierOf(newId) === 'fiction';
  if (wasFiction && !isFiction) return 'promote';
  if (!wasFiction && isFiction) return 'demote';
  return 'rename';
}

/** The records, by `renameKind`. A book binds only to fiction, so a promoted dictionary leaves
 * every binding for its books' sets, and a demoted one leaves every set. */
function carryIntoBookRecords(oldId: string, newId: string): Promise<void> {
  const carry: Record<RenameKind, () => Promise<void>> = {
    promote: () => unbindDictionary(oldId, newId),
    demote: () => dropFromDictionarySets(oldId),
    rename: () => renameBoundDictionary(oldId, newId),
  };
  return carry[renameKind(oldId, newId)]();
}

/**
 * The open book's binding after `renames` (one Dictionary Store `onRename`): it follows its
 * dictionary's new id, and is answered "none" when that dictionary was promoted, as its record
 * will be. `binding` itself, the same object, when no rename names its dictionary: a demotion
 * never can, since a binding never names a generic dictionary.
 */
export function bindingAfterRename(
  binding: BookBinding | null,
  renames: readonly DictionaryRename[]
): BookBinding | null {
  const bound = binding?.fictionDictionary;
  if (!bound) return binding;
  const rename = renames.find(([from]) => from === bound);
  if (!rename) return binding;
  const [, to] = rename;
  return { fictionDictionary: renameKind(bound, to) === 'promote' ? null : to };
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
