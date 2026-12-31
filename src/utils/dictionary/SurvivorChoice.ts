/** One rule for both users of `SurvivorCard.tsx`, the Worklist card and a Gather conflict (GLOSSARY.md
 * "Survivor choice"). */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import { movedValue } from './DictionaryEdit';
import { renamedId, type DictionaryRename } from './DictionaryIdClassifier';
import { differingFields, type ComparedField } from './DuplicateGroups';
import type { FamilyCopy } from './FamilyIndex';
import {
  applyEntryPatch,
  buildEntryMetadata,
  entryFields,
  type EntryFields,
  type EntryPatch,
} from './EntryValue';

export interface SurvivorChoice {
  /** Unticked copies: they stay where they are. */
  excluded: ReadonlySet<string>;
  /** The copy the survivor starts from, or `null` for the default. */
  survivorId: string | null;
  edits: EntryPatch;
}

export const NO_CHOICE: SurvivorChoice = { excluded: new Set(), survivorId: null, edits: {} };

export function choiceAfterRename<T extends SurvivorChoice>(
  choice: T,
  renames: readonly DictionaryRename[]
): T {
  return {
    ...choice,
    excluded: new Set([...choice.excluded].map((id) => renamedId(id, renames))),
    survivorId: choice.survivorId === null ? null : renamedId(choice.survivorId, renames),
  };
}

export interface CardCopy extends FamilyCopy {
  included: boolean;
  /** The target's own copy: always included, since the survivor replaces it. */
  locked: boolean;
}

export interface DerivedSurvivor {
  copies: readonly CardCopy[];
  /** The picked copy if it is ticked, else the target's copy, else the first ticked one. */
  survivor: CardCopy | null;
  /** What will be written, as the target's kind treats it (`movedValue`), with the edits. */
  fields: EntryFields;
  /** Fields that differ between the ticked copies. */
  differs: ReadonlySet<ComparedField>;
}

function asValue(fields: EntryFields): DictionaryEntryValue {
  return { translation: fields.translation, ...buildEntryMetadata(fields) };
}

/** `copies` are one source's, at least one. */
export function deriveSurvivor(
  copies: readonly FamilyCopy[],
  choice: SurvivorChoice,
  targetId: string
): DerivedSurvivor {
  const cardCopies: CardCopy[] = copies.map((copy) => {
    const locked = copy.dictionaryId === targetId;
    return { ...copy, locked, included: locked || !choice.excluded.has(copy.dictionaryId) };
  });
  const ticked = cardCopies.filter((copy) => copy.included);
  const survivor =
    ticked.find((copy) => copy.dictionaryId === choice.survivorId) ??
    ticked.find((copy) => copy.locked) ??
    ticked[0] ??
    null;
  const base = survivor
    ? entryFields(movedValue(survivor.dictionaryId, targetId, asValue(survivor.fields)))
    : copies[0].fields;
  return {
    copies: cardCopies,
    survivor,
    fields: applyEntryPatch(base, choice.edits),
    differs: differingFields(ticked),
  };
}

export function toggleCopy<T extends SurvivorChoice>(
  choice: T,
  copies: readonly CardCopy[],
  dictionaryId: string
): T {
  const copy = copies.find((c) => c.dictionaryId === dictionaryId);
  if (!copy || copy.locked) return choice;
  const excluded = new Set(choice.excluded);
  if (excluded.has(dictionaryId)) excluded.delete(dictionaryId);
  else excluded.add(dictionaryId);
  return { ...choice, excluded };
}

/** Drops the edits. Returns `choice` itself for a copy that is not ticked, so a caller can tell
 * nothing was picked. */
export function pickCopy<T extends SurvivorChoice>(
  choice: T,
  copies: readonly CardCopy[],
  dictionaryId: string
): T {
  return copies.some((copy) => copy.dictionaryId === dictionaryId && copy.included)
    ? { ...choice, survivorId: dictionaryId, edits: {} }
    : choice;
}

export function editChoice<T extends SurvivorChoice>(choice: T, patch: EntryPatch): T {
  return { ...choice, edits: { ...choice.edits, ...patch } };
}
