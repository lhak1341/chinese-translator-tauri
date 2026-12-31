/**
 * Whether an entry is valid for its dictionary. The Add/Edit form and the write plans
 * (`prepareEntry` in `DictionaryEdit.ts`) share `checkEntry`, so the two cannot disagree on a rule.
 * The form shows the character and pattern messages as the user types, and the base one only on
 * submit.
 */

import { isPatternsDict, isProperNounsDict } from './DictionaryIdClassifier';
import { validatePatternVariables } from './PatternEntryRules';

/** A DoS limit, in UTF-16 units. */
export const MAX_ENTRY_LENGTH = 10000;

export const baseValidation = (source: string, translation: string): string | null => {
  if (!source.trim() || !translation.trim()) {
    return 'Both source and translation are required';
  }

  if (source.length > MAX_ENTRY_LENGTH) {
    return `Source too long (max ${MAX_ENTRY_LENGTH} characters)`;
  }

  if (translation.length > MAX_ENTRY_LENGTH) {
    return `Translation too long (max ${MAX_ENTRY_LENGTH} characters)`;
  }

  return null;
};

/** Spread counts code points, so a single supplementary-plane Han character passes. */
function checkCharacterSource(source: string): string | null {
  const { length } = [...source.trim()];
  return length > 1 ? `A Characters entry must be exactly 1 character (got ${length}).` : null;
}

const KNOWN_FIXED_DICTIONARIES = new Set(['phrases', 'characters', 'punctuation', 'conversion']);

function isKnownDictionary(dictionaryId: string): boolean {
  return (
    isProperNounsDict(dictionaryId) ||
    isPatternsDict(dictionaryId) ||
    KNOWN_FIXED_DICTIONARIES.has(dictionaryId)
  );
}

/** One error message per rule, null where it passes. The rules are independent of each other. */
export interface EntryCheck {
  base: string | null;
  character: string | null;
  pattern: string | null;
}

export const checkEntry = (
  dictionaryId: string,
  source: string,
  translation: string
): EntryCheck => ({
  base: isKnownDictionary(dictionaryId)
    ? baseValidation(source, translation)
    : 'Invalid dictionary type',
  character: dictionaryId === 'characters' ? checkCharacterSource(source) : null,
  pattern: isPatternsDict(dictionaryId) ? validatePatternVariables(source, translation) : null,
});

export const firstEntryError = (check: EntryCheck): string | null =>
  check.base ?? check.character ?? check.pattern;

export const validatePersistEntry = (
  dictionaryId: string,
  source: string,
  translation: string
): string | null => firstEntryError(checkEntry(dictionaryId, source, translation));
