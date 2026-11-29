import type { DictionaryData } from '../../types/DictionaryTypes';
import type { EntryRef } from './DictionaryEdit';
import { shouldSkipKey } from './DuplicateAnalyzer';
import {
  hasPairedPatterns,
  isPatternsDict,
  isPhrasesDict,
  tierOf,
  toPatternsId,
  type MoveFamily,
} from './DictionaryIdClassifier';
import { readableDictionaryName } from './DictionaryLabels';
import { foldDiacritics } from '../text/foldDiacritics';
import { isActiveDictionary } from './QuickAddTarget';

/**
 * The dictionary picker's model (GLOSSARY.md "Dictionary picker"): what each row says about a
 * dictionary, and how a typed query matches and ranks the rows. Pure, so the Move dialog and
 * the cross-dictionary workspace share one answer.
 */

export type PickerKind = 'patterns' | 'properNouns' | 'phrases';
export type PickerTier = 'Base' | 'Generic' | 'Novel' | 'Custom';

export interface PickerTarget {
  id: string;
  kind: PickerKind;
  /** Readable: `properNouns-f_PhamNhanTuTien` reads "Pham Nhan Tu Tien". */
  name: string;
  tier: PickerTier;
  /** Entries held, or `null` for a dictionary not in memory (unread, or listed since startup). */
  count: number | null;
  active: boolean;
  /** One half of the open book's fiction dictionary pair. */
  openBook: boolean;
  /** Selected entries that live in this dictionary now. */
  lives: number;
  /** Selected sources this dictionary already holds from elsewhere: each is a collision. */
  holds: number;
}

/** Lowercase letters and digits only, diacritics folded (`foldDiacritics`). */
function folded(text: string): string {
  return foldDiacritics(text)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .map((word) => folded(word).charAt(0))
    .join('');
}

function inOrder(query: string, text: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === query[i] && ++i === query.length) return true;
  return false;
}

/**
 * How well `query` matches a readable name, lower is better: 0 the name's start, 1 its
 * initials (`pntt` for Pham Nhan Tu Tien), 2 its letters in order; `null` no match. Case,
 * spaces and diacritics are ignored. An empty query matches at 0.
 */
export function pickerMatchRank(query: string, name: string): 0 | 1 | 2 | null {
  const q = folded(query);
  if (!q) return 0;
  const n = folded(name);
  if (n.startsWith(q)) return 0;
  if (initialsOf(name).startsWith(q)) return 1;
  return inOrder(q, n) ? 2 : null;
}

/** The items `query` matches, best rank first, in their given order within a rank. */
export function rankPickerTargets<T extends { name: string }>(
  query: string,
  items: readonly T[]
): T[] {
  return items
    .map((item, index) => ({ item, index, rank: pickerMatchRank(query, item.name) }))
    .filter((x): x is { item: T; index: number; rank: 0 | 1 | 2 } => x.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.item);
}

/** The heading over the full list, naming what it holds: "63 pattern dictionaries". */
const FAMILY_NOUN: Record<MoveFamily, string> = {
  patterns: 'pattern',
  lexical: 'phrase and proper-noun',
};

export function pickerCaption(family: MoveFamily, n: number): string {
  return `${n} ${FAMILY_NOUN[family]} ${n === 1 ? 'dictionary' : 'dictionaries'}`;
}

/** A tier as the picker and the Worklist card name it. */
export const TIER_TAG: Record<ReturnType<typeof tierOf>, PickerTier> = {
  root: 'Base',
  generic: 'Generic',
  fiction: 'Novel',
  custom: 'Custom',
};

function kindOfTarget(id: string): PickerKind {
  if (isPatternsDict(id)) return 'patterns';
  if (isPhrasesDict(id)) return 'phrases';
  return 'properNouns';
}

export interface PickerTargetInputs {
  /** The dictionaries offered, already filtered by the move rule and in display order. */
  targets: readonly string[];
  dictionaries: Record<string, DictionaryData> | null | undefined;
  /** The entries being moved or gathered. */
  selection: readonly EntryRef[];
  /** The active proper-nouns dictionaries, as the open book's binding implies them. */
  activeProperNouns: readonly string[];
  boundFictionDictionary: string | null;
}

/** One row per target, in the order given. */
export function buildPickerTargets({
  targets,
  dictionaries,
  selection,
  activeProperNouns,
  boundFictionDictionary,
}: PickerTargetInputs): PickerTarget[] {
  const sources = new Set(selection.map((ref) => ref.key));
  const openBookIds = new Set<string>();
  if (boundFictionDictionary) {
    openBookIds.add(boundFictionDictionary);
    if (hasPairedPatterns(boundFictionDictionary)) {
      openBookIds.add(toPatternsId(boundFictionDictionary));
    }
  }

  return targets.map((id) => {
    const dictionary = dictionaries?.[id];
    const living = selection.filter((ref) => ref.dictionaryId === id);
    const livingKeys = new Set(living.map((ref) => ref.key));
    let holds = 0;
    if (dictionary) {
      for (const source of sources) {
        if (!livingKeys.has(source) && Object.prototype.hasOwnProperty.call(dictionary, source))
          holds++;
      }
    }
    return {
      id,
      kind: kindOfTarget(id),
      name: readableDictionaryName(id),
      tier: TIER_TAG[tierOf(id)],
      count: dictionary ? Object.keys(dictionary).filter((k) => !shouldSkipKey(k)).length : null,
      active: isActiveDictionary(activeProperNouns, id),
      openBook: openBookIds.has(id),
      lives: living.length,
      holds,
    };
  });
}
