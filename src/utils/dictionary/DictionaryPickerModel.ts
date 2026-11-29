import type { DictionaryData } from '../../types/DictionaryTypes';
import type { EntryRef } from './DictionaryEdit';
import {
  dictionaryNameProblem,
  hasPairedPatterns,
  toProperNounsDictionaryId,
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
 * Whether `query` holds anything a name can match: a letter or digit once diacritics are
 * folded. Names are ASCII (dictionary ids are), so Han characters and punctuation never match.
 */
export function hasMatchableText(query: string): boolean {
  return folded(query) !== '';
}

/**
 * How well `query` matches a readable name, lower is better: 0 the name's start, 1 its
 * initials (`pntt` for Pham Nhan Tu Tien), 2 its letters in order; `null` no match. Case,
 * spaces and diacritics are ignored. A blank query matches at 0; one with no letter or digit
 * (`修仙`, `-`) names nothing and matches nothing.
 */
export function pickerMatchRank(query: string, name: string): 0 | 1 | 2 | null {
  const q = folded(query);
  if (!q) return query.trim() === '' ? 0 : null;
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

/** A dictionary the picker offers to create: "Create generic `_X`" or "Create custom `X`". */
export interface PickerCreate {
  kind: 'generic' | 'custom';
  /** As the row shows it: `_X` or `X`. */
  name: string;
  /** What is created (a generic one with its patterns half). */
  properNounsId: string;
}

/** A custom dictionary has no patterns half, so the pattern family cannot gather into one. */
const OFFERS_CUSTOM: Record<MoveFamily, boolean> = { lexical: true, patterns: false };

/**
 * What the picker offers to create for a typed name (GLOSSARY.md "Dictionary picker"): a
 * generic dictionary and, outside the pattern family (a custom dictionary has no patterns
 * half), a custom one. The name loses its spaces and diacritics (`Tu Tiên` → `TuTien`); a
 * typed leading `_` is the generic marker. A dictionary that exists, or either half of a
 * pair that does, is not offered; a name no id can hold offers nothing and `problem` says
 * why. Whether to show these at all (nothing matched) is the caller's.
 */
export function pickerCreateOptions(
  query: string,
  family: MoveFamily,
  exists: (dictionaryId: string) => boolean
): { options: PickerCreate[]; problem: string | null } {
  const typed = foldDiacritics(query).replace(/\s+/g, '');
  const base = typed.replace(/^_+/, '');
  if (base === '') return { options: [], problem: null };
  const candidates: PickerCreate[] = [
    { kind: 'generic', name: '_' + base, properNounsId: toProperNounsDictionaryId('_' + base) },
  ];
  if (OFFERS_CUSTOM[family] && typed === base) {
    candidates.push({ kind: 'custom', name: base, properNounsId: toProperNounsDictionaryId(base) });
  }
  const problem = dictionaryNameProblem(candidates[0].name);
  if (problem) return { options: [], problem };
  // A valid id made of `_ . -` alone (`_-`) is never a name anyone meant.
  if (!hasMatchableText(base)) return { options: [], problem: null };
  const options = candidates.filter((option) => {
    // A custom name such as `f_X` would be a novel's dictionary: not this row's to make.
    if (option.kind === 'custom' && tierOf(option.properNounsId) !== 'custom') return false;
    const halves = hasPairedPatterns(option.properNounsId)
      ? [option.properNounsId, toPatternsId(option.properNounsId)]
      : [option.properNounsId];
    return !halves.some(exists);
  });
  return { options, problem: null };
}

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
      count: dictionary ? Object.keys(dictionary).length : null,
      active: isActiveDictionary(activeProperNouns, id),
      openBook: openBookIds.has(id),
      lives: living.length,
      holds,
    };
  });
}
