/** The Basket's search, over the family index: what matches and how it ranks is in GLOSSARY.md
 * "Basket". */

import { entryCapabilities, type MoveFamily } from './DictionaryIdClassifier';
import { groupKey, type FamilyCopy, type FamilyIndex } from './FamilyIndex';
import {
  matchesPatternType,
  matchesSemanticTypes,
  matchesVariable,
  type PatternTypeFilter,
  type VariableFilter,
} from './EntryFilters';
import { foldForSearch } from '../text/foldForSearch';

export interface SearchGroup {
  key: string;
  source: string;
  /** All of them, matched or not, in dictionary display order. */
  copies: readonly FamilyCopy[];
}

interface IndexedGroup extends SearchGroup {
  /** Position of the group's first copy in display order: the last tie-break. */
  order: number;
  sourceText: string;
  translationTexts: readonly string[];
}

export interface SearchIndex {
  family: MoveFamily;
  dictionaryIds: readonly string[];
  groups: readonly IndexedGroup[];
}

/** An empty set filters nothing. */
export interface BasketFilters {
  dictionaries: ReadonlySet<string>;
  activity: 'all' | 'active' | 'inactive';
  /** `'none'` is an entry with no type. */
  semanticTypes: ReadonlySet<string>;
  variable: VariableFilter;
  patternTypes: ReadonlySet<PatternTypeFilter>;
}

/** Which filter dimensions each family's panel shows; one that is not shown never filters. */
export const FAMILY_FILTERS: Readonly<
  Record<MoveFamily, { patternType: boolean; variable: boolean; semantic: boolean }>
> = {
  lexical: { patternType: false, variable: true, semantic: true },
  patterns: { patternType: true, variable: false, semantic: false },
};

export const NO_BASKET_FILTERS: BasketFilters = {
  dictionaries: new Set(),
  activity: 'all',
  semanticTypes: new Set(),
  variable: 'all',
  patternTypes: new Set(),
};

/** Read field by field off `NO_BASKET_FILTERS`, so a new filter needs no line here. */
export function isFiltering(filters: BasketFilters): boolean {
  return (Object.keys(NO_BASKET_FILTERS) as (keyof BasketFilters)[]).some((key) => {
    const value = filters[key];
    return value instanceof Set ? value.size > 0 : value !== NO_BASKET_FILTERS[key];
  });
}

export interface SearchResult {
  groups: readonly SearchGroup[];
  /** The number on each dictionary chip: its copies that the query and every other filter keep, so it
   * does not depend on which chips are on. */
  dictionaryCounts: ReadonlyMap<string, number>;
}

export function buildSearchIndex(index: FamilyIndex): SearchIndex {
  const { family, dictionaryIds } = index;
  const groups: IndexedGroup[] = [];
  for (const [source, copies] of index.bySource) {
    groups.push({
      key: groupKey(family, source),
      source,
      copies,
      order: groups.length,
      sourceText: foldForSearch(source),
      translationTexts: copies.map((copy) => foldForSearch(copy.fields.translation)),
    });
  }
  return { family, dictionaryIds, groups };
}

const HAN_ONLY = /^\p{Script=Han}+$/u;

function isHanQuery(query: string): boolean {
  return HAN_ONLY.test(query);
}

/** 0 exact, 1 prefix, 2 contains, `null` no match. */
function sourceTier(sourceText: string, needle: string): number | null {
  if (needle === '') return 0;
  const at = sourceText.indexOf(needle);
  if (at === -1) return null;
  if (at === 0) return sourceText.length === needle.length ? 0 : 1;
  return 2;
}

/** The filters but the dictionary chips: what a chip's count is taken over. */
function passesEntryFilters(
  copy: FamilyCopy,
  source: string,
  filters: BasketFilters,
  family: MoveFamily
): boolean {
  if (filters.activity !== 'all' && copy.active !== (filters.activity === 'active')) {
    return false;
  }
  const shown = FAMILY_FILTERS[family];
  if (shown.patternType && !matchesPatternType(source, filters.patternTypes)) return false;
  // A proper noun's VAR flag is never read (`variableFlag: 'always'`): it counts as on.
  const variable =
    entryCapabilities(copy.dictionaryId).variableFlag === 'always' ||
    copy.fields.allowAsPatternVariable;
  if (shown.variable && !matchesVariable(variable, filters.variable)) return false;
  return !shown.semantic || matchesSemanticTypes(copy.fields, filters.semanticTypes);
}

/** A group shows when a copy that the filters keep matches, by the source or by that copy's own
 * translation. It then shows every copy. */
export function searchBasket(
  index: SearchIndex,
  query: string,
  filters: BasketFilters
): SearchResult {
  const needle = foldForSearch(query.trim());
  const sourcesOnly = isHanQuery(needle);
  const chips = filters.dictionaries;
  const counts = new Map(index.dictionaryIds.map((id) => [id, 0]));
  const hits: { group: IndexedGroup; tier: number }[] = [];
  for (const group of index.groups) {
    const bySource = sourceTier(group.sourceText, needle);
    if (bySource === null && sourcesOnly) continue;
    let shown = false;
    group.copies.forEach((copy, i) => {
      if (bySource === null && !group.translationTexts[i].includes(needle)) return;
      if (!passesEntryFilters(copy, group.source, filters, index.family)) return;
      counts.set(copy.dictionaryId, (counts.get(copy.dictionaryId) ?? 0) + 1);
      if (chips.size === 0 || chips.has(copy.dictionaryId)) shown = true;
    });
    if (shown) hits.push({ group, tier: bySource ?? 3 });
  }
  hits.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.group.source.length - b.group.source.length ||
      a.group.order - b.group.order
  );
  return { groups: hits.map(({ group }) => group), dictionaryCounts: counts };
}
