/**
 * The **gloss** (GLOSSARY.md "Gloss"): a one-line character-only reading of a source, shown
 * beside it in the cross-dictionary workspace. One lookup per code point in the `characters`
 * dictionary, as the engine's character-only pass reads it (ADR-087), but over the Dictionary
 * Store's copy, so a `characters` edit shows at once and no engine is needed. A non-Han
 * character stays as written, and so does a Han character `characters` lacks.
 *
 * Han readings are separated by spaces. A run of non-Han characters stays one word
 * (`X的Y` → `X đích Y`, `A3` stays `A3`).
 */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import { entryFields } from './EntryValue';

type Characters = Readonly<Record<string, DictionaryEntryValue | string>>;

const HAN = /\p{Script=Han}/u;

export function glossOf(source: string, characters: Characters | undefined): string {
  const words: string[] = [];
  let run = '';
  for (const ch of source) {
    if (!HAN.test(ch)) {
      run += ch;
      continue;
    }
    if (run) words.push(run);
    run = '';
    const value = characters?.[ch];
    const reading = value === undefined ? '' : entryFields(value).translation;
    words.push(reading || ch);
  }
  if (run) words.push(run);
  return words
    .map((word) => word.trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * `glossOf` cached per source. The cache holds while `characters` is the same object and is
 * dropped when it changes: the Dictionary Store hands out a new object for a dictionary only
 * when that dictionary is written.
 */
export function createGlossCache(): (source: string, characters: Characters | undefined) => string {
  let cachedFor: Characters | undefined;
  let cache = new Map<string, string>();
  return (source, characters) => {
    if (characters !== cachedFor) {
      cachedFor = characters;
      cache = new Map();
    }
    let gloss = cache.get(source);
    if (gloss === undefined) {
      gloss = glossOf(source, characters);
      cache.set(source, gloss);
    }
    return gloss;
  };
}
