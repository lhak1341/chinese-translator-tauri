/** Anything not listed here is imported from its own file. */

export { sortDictionaryEntries } from './sortDictionaryEntries';

export type { EntryFields, EntryPatch } from './EntryValue';
export { buildEntryMetadata, entryFields, applyEntryPatch, toggleVariableType } from './EntryValue';

export {
  isPatternsDict,
  toProperNounsDictionaryId,
  dictionaryNameProblem,
  getMoveFamily,
  canMoveBetween,
  entryCapabilities,
  showsSemanticType,
} from './DictionaryIdClassifier';

export { registerDictionaryReload, requestDictionaryReload } from './DictionaryReloadRegistry';
