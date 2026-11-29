/**
 * The Basket's **search** (GLOSSARY.md "Basket"): a live search over every dictionary of one
 * move family, grouped by source. Pure: no React, no store.
 *
 * - Matching is a case-insensitive substring of the source or of any copy's translation, with
 *   diacritics significant (`thai` does not find `thái`; both sides are NFC, so a decomposed
 *   query still finds a composed translation). A query made only of Han characters matches
 *   sources only. No regex.
 * - Ranking: exact source, then a source starting with the query, then one containing it,
 *   then a translation-only match; within a tier shorter sources first, then the display order
 *   of the group's first copy (`inDisplayOrder`, never disk order).
 * - No index beyond the lowercased text, which `buildSearchIndex` computes once per snapshot.
 */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import { entryFields, type EntryFields } from './EntryValue';
import {
  entryCapabilities,
  getMoveFamily,
  inDisplayOrder,
  type MoveFamily,
} from './DictionaryIdClassifier';
import {
  matchesPatternType,
  matchesSemanticTypes,
  matchesVariable,
  type PatternTypeFilter,
  type VariableFilter,
} from './EntryFilters';

type Dictionaries = Readonly<Record<string, Record<string, DictionaryEntryValue | string>>>;

export interface SearchCopy {
  dictionaryId: string;
  fields: EntryFields;
  /** Whether translations read this dictionary under the current active list. */
  active: boolean;
}

export interface SearchGroup {
  /** `family` + source, as a duplicate group's key. */
  key: string;
  source: string;
  /** Every copy of the source in the family, in dictionary display order. */
  copies: readonly SearchCopy[];
}

interface IndexedGroup extends SearchGroup {
  /** Position of the group's first copy in display order: the last tie-break. */
  order: number;
  sourceText: string;
  translationTexts: readonly string[];
}

export interface SearchIndex {
  family: MoveFamily;
  /** Dictionaries of the family in memory, in display order. */
  dictionaryIds: readonly string[];
  groups: readonly IndexedGroup[];
}

/** The Basket's filters (the filter panel's controls). An empty set filters nothing. */
export interface BasketFilters {
  /** Dictionary chips: only copies in these dictionaries. */
  dictionaries: ReadonlySet<string>;
  activity: 'all' | 'active' | 'inactive';
  /** Semantic types (names & phrases); `'none'` is an entry with no type. */
  semanticTypes: ReadonlySet<string>;
  /** VAR (names & phrases). */
  variable: VariableFilter;
  /** Pattern type (patterns). */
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

export interface SearchResult {
  groups: readonly SearchGroup[];
  /**
   * Per dictionary of the family, in display order: its copies the query and every filter but
   * the dictionary chips keep (a chip's count does not depend on which chips are on).
   */
  dictionaryCounts: ReadonlyMap<string, number>;
}

function folded(text: string): string {
  return text.normalize('NFC').toLowerCase();
}

/** Every copy of every source of `family`, with its lowercased text, once per snapshot. */
export function buildSearchIndex(
  dictionaries: Dictionaries,
  family: MoveFamily,
  isActive: (dictionaryId: string) => boolean
): SearchIndex {
  const dictionaryIds = inDisplayOrder(
    Object.keys(dictionaries).filter((id) => getMoveFamily(id) === family)
  );
  const bySource = new Map<string, SearchCopy[]>();
  for (const dictionaryId of dictionaryIds) {
    const dictionary = dictionaries[dictionaryId];
    if (!dictionary) continue;
    const active = isActive(dictionaryId);
    for (const [source, value] of Object.entries(dictionary)) {
      const copy: SearchCopy = { dictionaryId, fields: entryFields(value), active };
      const copies = bySource.get(source);
      if (copies) copies.push(copy);
      else bySource.set(source, [copy]);
    }
  }
  const groups: IndexedGroup[] = [];
  for (const [source, copies] of bySource) {
    groups.push({
      key: family + '\t' + source,
      source,
      copies,
      order: groups.length,
      sourceText: folded(source),
      translationTexts: copies.map((copy) => folded(copy.fields.translation)),
    });
  }
  return { family, dictionaryIds, groups };
}

const HAN_ONLY = /^\p{Script=Han}+$/u;

/** A query of Han characters only: it matches sources, never translations. */
export function isHanQuery(query: string): boolean {
  return HAN_ONLY.test(query);
}

/** 0 exact, 1 prefix, 2 contains, or `null`: how the source matches. */
function sourceTier(sourceText: string, needle: string): number | null {
  if (needle === '') return 0;
  const at = sourceText.indexOf(needle);
  if (at === -1) return null;
  if (at === 0) return sourceText.length === needle.length ? 0 : 1;
  return 2;
}

/** The filters but the dictionary chips: what a chip's count is taken over. */
function passesEntryFilters(
  copy: SearchCopy,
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

/**
 * The groups matching `query` under `filters`, ranked. A group shows when a copy the filters
 * keep matches: by the source, or by that copy's own translation. It shows every copy.
 */
export function searchBasket(
  index: SearchIndex,
  query: string,
  filters: BasketFilters
): SearchResult {
  const needle = folded(query.trim());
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
