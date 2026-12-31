import {
  bareNameOf,
  isPairedPatternsId,
  isPatternsDict,
  isProperNounsDict,
  tierOf,
} from './DictionaryIdClassifier';

/**
 * What a dictionary is called on each screen. The names differ on purpose, because what stands next
 * to them differs, so each screen asks for its own (GLOSSARY.md "Dictionary labels").
 */

function capitalized(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** The short name: `f_X` for `properNouns-f_X`. A paired patterns id keeps its kind
 * (`Patterns-f_X`). */
export function getDictionaryLabel(dictionaryId: string): string {
  if (dictionaryId === 'properNouns') return 'Proper Nouns';
  if (isProperNounsDict(dictionaryId) && tierOf(dictionaryId) !== 'root') {
    return bareNameOf(dictionaryId);
  }
  return capitalized(dictionaryId);
}

/** The Move and Restore dialogs and the index banner, where the root dictionary needs "(Base)" to
 * stay apart from a novel's. */
export function getDictionaryDropdownLabel(dictionaryId: string): string {
  if (dictionaryId === 'properNouns') return 'Proper Nouns (Base)';
  if (isProperNounsDict(dictionaryId) && tierOf(dictionaryId) !== 'root') {
    return `Proper Nouns - ${bareNameOf(dictionaryId)}`;
  }
  if (isPatternsDict(dictionaryId)) {
    return isPairedPatternsId(dictionaryId)
      ? `Patterns - ${bareNameOf(dictionaryId)}`
      : 'Patterns (Base)';
  }
  return capitalized(dictionaryId);
}

/** The Dictionary tab's selector. Proper-nouns and patterns ids only: the other dictionaries carry
 * their label in `DICTIONARY_TYPES`. */
export function dictionarySelectorLabel(dictionaryId: string): string {
  if (dictionaryId === 'properNouns') return 'Proper Nouns';
  if (isPatternsDict(dictionaryId)) {
    return isPairedPatternsId(dictionaryId) ? `Patterns - ${bareNameOf(dictionaryId)}` : 'Patterns';
  }
  return `Proper Nouns - ${bareNameOf(dictionaryId)}`;
}

/** The Configuration screen. */
export function configurationDictionaryName(dictionaryId: string): string {
  return dictionaryId === 'properNouns' ? 'General Purpose Dictionary' : bareNameOf(dictionaryId);
}

/** The dictionary picker's rows, where a kind glyph and a tier tag stand beside the name, so it
 * carries neither. The words come from the id's capitals, so `DotA` reads "Dot A". */
export function readableDictionaryName(id: string): string {
  if (tierOf(id) === 'root') {
    if (id === 'properNouns') return 'Proper Nouns';
    return id.charAt(0).toUpperCase() + id.slice(1);
  }
  return bareNameOf(id)
    .replace(/^f_|^_/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim();
}
