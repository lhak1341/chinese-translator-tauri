/**
 * The gloss (GLOSSARY.md "Gloss"). It reads the Dictionary Store's `characters`, not the engine, so
 * an edit there shows at once. A run of non-Han characters stays one word (`X的Y` → `X đích Y`).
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

/** The Dictionary Store replaces a dictionary's object when it changes, so the cache holds while
 * `characters` is the same object. */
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
