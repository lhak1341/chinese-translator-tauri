/**
 * The entry filter panel's rules, one per dimension, read by the Dictionary tab's table
 * (`useDictionaryEntryFilter`) and the Basket's search (`BasketSearch.ts`), so the same chip
 * keeps the same entries in both. An empty selection keeps everything.
 */

import type { EntryFields } from './EntryValue';

export type PatternTypeFilter = 'x-only' | 'x-y' | 'no-variable';
export type VariableFilter = 'all' | 'allowed' | 'not-allowed';

/** X only, X–Y or no variable, read off the template's source. */
export function matchesPatternType(source: string, types: ReadonlySet<PatternTypeFilter>): boolean {
  if (types.size === 0) return true;
  const hasX = source.includes('X');
  const hasY = source.includes('Y');
  return (
    (types.has('x-only') && hasX && !hasY) ||
    (types.has('x-y') && hasX && hasY) ||
    (types.has('no-variable') && !hasX && !hasY)
  );
}

/** The semantic type chips; `'none'` keeps an entry with no type. */
export function matchesSemanticTypes(
  fields: Pick<EntryFields, 'semanticType'>,
  types: ReadonlySet<string>
): boolean {
  if (types.size === 0) return true;
  if (fields.semanticType === '') return types.has('none');
  return types.has(fields.semanticType);
}

/** The VAR chips, over the flag as the entry's dictionary reads it. */
export function matchesVariable(allowAsPatternVariable: boolean, filter: VariableFilter): boolean {
  if (filter === 'all') return true;
  return filter === 'allowed' ? allowAsPatternVariable : !allowAsPatternVariable;
}
