/**
 * The entry filter panel's rules, one per dimension, read by the Dictionary tab's table
 * (`useDictionaryEntryFilter`) and the Basket's search (`BasketSearch.ts`), so the same chip
 * keeps the same entries in both. An empty selection keeps everything.
 */

import type { EntryFields } from './EntryValue';
import { extractPatternVariables } from './PatternEntryRules';

export type PatternTypeFilter = 'x-only' | 'x-y' | 'with-number' | 'no-variable';
export type VariableFilter = 'all' | 'allowed' | 'not-allowed';

/** The one chip a template belongs under. `#` decides first, so the X chips hold none. */
function patternTypeOf(source: string): PatternTypeFilter {
  const variables = extractPatternVariables(source);
  if (variables.size === 0) return 'no-variable';
  if (variables.has('#')) return 'with-number';
  return variables.has('Y') ? 'x-y' : 'x-only';
}

/** X only, X–Y, with `#` or no variable, read off the template's source. */
export function matchesPatternType(source: string, types: ReadonlySet<PatternTypeFilter>): boolean {
  return types.size === 0 || types.has(patternTypeOf(source));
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
