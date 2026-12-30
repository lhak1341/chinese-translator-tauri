import toast from '../../utils/toast';
import { TOAST_DURATIONS, TOAST_IDS } from '../../constants/toastConfig';
import { dictionarySelectorLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  listFictionPatternDictionaryIds,
  listProperNounsDictionaryIds,
} from '../../utils/dictionary/DictionaryBackend';

interface DictionaryTypeDefinition {
  id: string;
  label: string;
  description: string;
}

const baseDictionaryTypes: Record<string, DictionaryTypeDefinition> = {
  patterns: {
    id: 'patterns',
    label: 'Pattern',
    description: 'Pattern-based structural translations',
  },
  phrases: {
    id: 'phrases',
    label: 'Common Phrases',
    description: 'Multi-character phrase translations',
  },
  characters: {
    id: 'characters',
    label: 'Characters',
    description: 'Individual character translations',
  },
  punctuation: {
    id: 'punctuation',
    label: 'Punctuation',
    description: 'Punctuation mark conversions',
  },
  conversion: {
    id: 'conversion',
    label: 'Character Conversion',
    description: 'Traditional to simplified character mappings',
  },
};

/** A dropdown label that says when the dictionary's file failed to load (GLOSSARY.md "Unread
 * dictionary") — its table is empty and its edits are refused, which would otherwise read as
 * a wiped dictionary. */
export function dictionaryOptionLabel(
  id: string,
  label: string,
  unreadDictionaryIds: readonly string[]
): string {
  return unreadDictionaryIds.includes(id) ? `${label} — couldn't read` : label;
}

/**
 * Every dictionary that exists. Throws when a list command fails: a shorter list would read as
 * dictionaries that are gone, and a reload would then drop them from memory and from the engine.
 */
export const getDictionaryTypes = async (): Promise<Record<string, DictionaryTypeDefinition>> => {
  const [allProperNouns, allFictionPatterns] = await Promise.all([
    listProperNounsDictionaryIds(),
    listFictionPatternDictionaryIds(),
  ]);

  const properNounsTypes: Record<string, DictionaryTypeDefinition> = {};
  for (const dictId of allProperNouns) {
    properNounsTypes[dictId] = {
      id: dictId,
      label: dictionarySelectorLabel(dictId),
      description: 'Context-specific translations for names and titles',
    };
  }

  const fictionPatternTypes: Record<string, DictionaryTypeDefinition> = {};
  for (const patternsId of allFictionPatterns) {
    fictionPatternTypes[patternsId] = {
      id: patternsId,
      label: dictionarySelectorLabel(patternsId),
      description: 'Fiction- or theme-specific structural pattern translations',
    };
  }

  return {
    ...properNounsTypes,
    ...fictionPatternTypes,
    ...baseDictionaryTypes,
  };
};

export const DICTIONARY_TYPES: Record<string, DictionaryTypeDefinition> = {
  properNouns: {
    id: 'properNouns',
    label: 'Proper Nouns',
    description: 'Context-specific translations for names and titles',
  },
  ...baseDictionaryTypes,
};

/** What startup opens with when the listing fails, said out loud: without the toast the missing
 * novel dictionaries would look deleted. The set includes the general `properNouns`. */
export function builtInDictionaryTypes(): Record<string, DictionaryTypeDefinition> {
  toast.warning(
    'Could not list custom proper-noun dictionaries. Only the built-in set is available.',
    {
      duration: TOAST_DURATIONS.LOAD_FAILURE,
      id: TOAST_IDS.DICT_LOAD_FAILED,
    }
  );
  return DICTIONARY_TYPES;
}
