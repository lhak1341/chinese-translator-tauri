import {
  hasPairedPatterns,
  isProperNounsDict,
  toPatternsId,
} from '../dictionary/DictionaryIdClassifier';
import { unreadAdvice } from '../dictionary/DictionaryLoadClassifier';
import type { InactiveProperNounDictionary } from '../../types/ReaderTypes';

/**
 * What a Candidate finder run reads from the Dictionary Store.
 *
 * An unread dictionary is absent from `dictionaries` and from the engine's index, so it would read
 * as an empty one and the list would fill with strings it holds. A run therefore refuses when any
 * dictionary that decides which candidates appear is unread (ADR-111 addendum 2026-12-26). An
 * inactive one only feeds the tag, so it never refuses.
 */
export type FinderDictionaries =
  | {
      ok: true;
      phrases: string[];
      /** The coverage mask. */
      activeKeys: string[];
      /** For the Also-in tag, never a mask. */
      inactive: InactiveProperNounDictionary[];
    }
  | { ok: false; message: string };

export function snapshotFinderDictionaries(
  dictionaries: Readonly<Record<string, object | undefined>>,
  unreadDictionaryIds: readonly string[],
  activeProperNouns: readonly string[]
): FinderDictionaries {
  const active = [...new Set(activeProperNouns.filter(isProperNounsDict))];
  const pairs = active.filter(hasPairedPatterns).map(toPatternsId);
  const dependsOn = ['phrases', ...active, 'patterns', ...pairs];
  const unread = dependsOn.filter((id) => unreadDictionaryIds.includes(id));
  if (unread.length > 0) {
    return {
      ok: false,
      message: `Can't run: some dictionaries this book uses couldn't be read. ${unreadAdvice(unread)}`,
    };
  }

  const keysOf = (id: string): string[] => Object.keys(dictionaries[id] ?? {});
  return {
    ok: true,
    phrases: keysOf('phrases'),
    activeKeys: active.flatMap(keysOf),
    inactive: Object.keys(dictionaries)
      .filter((id) => isProperNounsDict(id) && !active.includes(id))
      .map((id) => ({ id, keys: keysOf(id) })),
  };
}
