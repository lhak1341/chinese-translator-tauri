/**
 * A stored value is a plain string (lookup tables, and legacy entries elsewhere) or a
 * `DictionaryEntryValue` object. `entryFields` answers every field for both shapes.
 *
 * To change one field, call `patchEntry` (useDictionaryCRUD.ts), which reads the stored entry
 * itself: callers pass only what changed, never a snapshot of the rest.
 *
 * `buildEntryMetadata` does not ask which dictionary the entry is for: `prepareEntry` in
 * `DictionaryEdit.ts` drops the metadata for lookup tables.
 */

import type { DictionaryEntryMetadata, DictionaryEntryValue } from '../../types/DictionaryTypes';
import type { SemanticType, PatternSemanticTypeRef } from '../../constants/SemanticTypes';

export interface EntryMetadataFields {
  allowAsPatternVariable: boolean;
  semanticType?: string;
  allowedVariableTypes?: Record<string, string[]>;
}

/** Every field of an entry, whichever shape it is stored in. Absent metadata reads as its
 * empty value: `false`, `''`, `{}`. */
export interface EntryFields {
  translation: string;
  allowAsPatternVariable: boolean;
  semanticType: string;
  allowedVariableTypes: Record<string, string[]>;
}

/** The fields to change. An empty `semanticType` (`''`) or `allowedVariableTypes` (`{}`)
 * removes the key from the stored value. */
export type EntryPatch = Partial<EntryFields>;

export function buildEntryMetadata({
  allowAsPatternVariable,
  semanticType,
  allowedVariableTypes,
}: EntryMetadataFields): DictionaryEntryMetadata {
  const metadata: DictionaryEntryMetadata = { allowAsPatternVariable };
  if (semanticType) metadata.semanticType = semanticType as SemanticType | PatternSemanticTypeRef;
  if (allowedVariableTypes && Object.keys(allowedVariableTypes).length > 0) {
    metadata.allowedVariableTypes = allowedVariableTypes;
  }
  return metadata;
}

export function entryFields(value: DictionaryEntryValue | string): EntryFields {
  if (typeof value === 'string') {
    return {
      translation: value,
      allowAsPatternVariable: false,
      semanticType: '',
      allowedVariableTypes: {},
    };
  }
  return {
    translation: value.translation,
    allowAsPatternVariable: value.allowAsPatternVariable === true,
    semanticType: value.semanticType ?? '',
    allowedVariableTypes: value.allowedVariableTypes ?? {},
  };
}

/** An emptied field stays in the result; `buildEntryMetadata` is what drops `''` and `{}`. */
export function applyEntryPatch(fields: EntryFields, patch: EntryPatch): EntryFields {
  return { ...fields, ...patch };
}

/** A variable left with no allowed type loses its key, so an unconstrained variable is stored as
 * absent, not as `[]`. */
export function toggleVariableType(
  current: Record<string, string[]>,
  varName: string,
  type: string
): Record<string, string[]> {
  const types = current[varName] ?? [];
  const next = { ...current };
  if (types.includes(type)) {
    const remaining = types.filter((t) => t !== type);
    if (remaining.length > 0) next[varName] = remaining;
    else delete next[varName];
  } else {
    next[varName] = [...types, type];
  }
  return next;
}
