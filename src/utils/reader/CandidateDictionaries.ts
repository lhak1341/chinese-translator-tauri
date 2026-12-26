import { isProperNounsDict } from '../dictionary/DictionaryIdClassifier';
import { unreadAdvice } from '../dictionary/DictionaryLoadClassifier';
import type { InactiveProperNounDictionary } from '../../types/ReaderTypes';
import { activePatternIds, patternCoverage } from './CandidatePatternCoverage';

/**
 * What a Candidate finder run reads from the Dictionary Store, taken at the moment the run
 * starts: the `phrases` keys, the keys of the book's active proper-noun dictionaries (the
 * coverage mask), the keys of the other proper-noun dictionaries with their ids (the
 * Also-in tag, never a mask), and the pattern coverage test the run's survivors go through
 * when it lands. Pure: the caller owns the store and the active list.
 *
 * An unread dictionary is absent from `dictionaries`, so it would read as an empty one and the
 * list would fill with strings it holds. A run therefore refuses when any dictionary that
 * decides which candidates appear is unread (ADR-111 addendum 2026-12-26). An inactive one only
 * feeds the tag, so it never refuses.
 */
export type FinderDictionaries =
  | {
      ok: true;
      phrases: string[];
      activeKeys: string[];
      inactive: InactiveProperNounDictionary[];
      /** Whether an active pattern reads the whole text (`CandidatePatternCoverage`). */
      isPatternCovered: (text: string) => boolean;
    }
  | { ok: false; message: string };

export function snapshotFinderDictionaries(
  dictionaries: Readonly<Record<string, object | undefined>>,
  unreadDictionaryIds: readonly string[],
  activeProperNouns: readonly string[]
): FinderDictionaries {
  const active = [...new Set(activeProperNouns.filter(isProperNounsDict))];
  const dependsOn = ['phrases', ...active, ...activePatternIds(active)];
  const unread = dependsOn.filter((id) => unreadDictionaryIds.includes(id));
  if (unread.length > 0) {
    return {
      ok: false,
      message: `Can't run: some dictionaries this book uses couldn't be read. ${unreadAdvice(unread)}`,
    };
  }
  // Pattern coverage is handed only what was checked, so an input it gains without being listed
  // above reads as empty in every test, not just when its file is unread.
  const checked = Object.fromEntries(dependsOn.map((id) => [id, dictionaries[id]]));

  const keysOf = (id: string): string[] => Object.keys(dictionaries[id] ?? {});
  return {
    ok: true,
    phrases: keysOf('phrases'),
    activeKeys: active.flatMap(keysOf),
    inactive: Object.keys(dictionaries)
      .filter((id) => isProperNounsDict(id) && !active.includes(id))
      .map((id) => ({ id, keys: keysOf(id) })),
    isPatternCovered: patternCoverage(checked, active),
  };
}
