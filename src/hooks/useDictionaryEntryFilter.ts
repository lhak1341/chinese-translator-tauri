import { useState, useCallback, useMemo, type Dispatch, type SetStateAction } from 'react';
import { useThrottledValue } from './useThrottledValue';
import type { DictionaryData, DictionaryEntryValue } from '../types/DictionaryTypes';
import { entryCapabilities, entryFields } from '../utils/dictionary';
import { foldForSearch } from '../utils/text/foldForSearch';
import { toggled } from '../utils/ui/toggled';
import {
  matchesPatternType,
  matchesSemanticTypes,
  matchesVariable,
  type PatternTypeFilter,
} from '../utils/dictionary/EntryFilters';

const SEARCH_DEBOUNCE_MS = 150;

/** Which filter dimensions apply to a dictionary — derived from its entry capabilities, so the
 * filter panel and the reset on a dictionary switch read the same fact. */
export interface AvailableFilters {
  /** X only / X–Y / with # / no variable: pattern templates. */
  patternType: boolean;
  /** All / allowed / not allowed: kinds whose VAR flag is a per-entry toggle. */
  variable: boolean;
  /** Semantic types: kinds whose entries can carry one. */
  semantic: boolean;
}

export function availableFiltersFor(id: string): AvailableFilters {
  const caps = entryCapabilities(id);
  return {
    patternType: caps.variableTypes,
    variable: caps.variableFlag === 'toggle',
    semantic: caps.semantic !== 'none',
  };
}

export function useDictionaryEntryFilter(
  dictionaries: Record<string, DictionaryData>,
  selectedDictionary: string
): {
  filteredEntries: [string, DictionaryEntryValue][];
  hasActiveFilter: boolean;
  searchTerm: string;
  setSearchTerm: Dispatch<SetStateAction<string>>;
  debouncedSearchTerm: string;
  showFilterPanel: boolean;
  setShowFilterPanel: Dispatch<SetStateAction<boolean>>;
  filterVariable: 'all' | 'allowed' | 'not-allowed';
  filterSemanticTypes: Set<string>;
  filterPatternType: Set<PatternTypeFilter>;
  availableFilters: AvailableFilters;
  toggleSemanticType: (type: string) => void;
  togglePatternType: (type: PatternTypeFilter) => void;
  setVariable: (v: 'all' | 'allowed' | 'not-allowed') => void;
  clearFilters: () => void;
} {
  const [searchTerm, setSearchTerm] = useState('');
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [filterVariable, setFilterVariable] = useState<'all' | 'allowed' | 'not-allowed'>('all');
  const [filterSemanticTypes, setFilterSemanticTypes] = useState<Set<string>>(new Set());
  const [filterPatternType, setFilterPatternType] = useState<Set<PatternTypeFilter>>(new Set());

  const debouncedSearchTerm = useThrottledValue(searchTerm, SEARCH_DEBOUNCE_MS);

  // On a dictionary switch, clear only the filters the new dictionary does not support; the
  // search term and the rest carry over. Adjusted during render, not in an effect, so the
  // first render of the new dictionary already filters with the cleared state.
  const [filtersFor, setFiltersFor] = useState(selectedDictionary);
  if (filtersFor !== selectedDictionary) {
    setFiltersFor(selectedDictionary);
    const available = availableFiltersFor(selectedDictionary);
    if (!available.patternType) setFilterPatternType(new Set());
    if (!available.variable) setFilterVariable('all');
    if (!available.semantic) setFilterSemanticTypes(new Set());
    if (!available.patternType && !available.variable && !available.semantic) {
      setShowFilterPanel(false);
    }
  }

  const hasActiveFilter =
    filterVariable !== 'all' || filterSemanticTypes.size > 0 || filterPatternType.size > 0;

  const filteredEntries = useMemo((): [string, DictionaryEntryValue][] => {
    const dictionary = dictionaries[selectedDictionary];
    if (!dictionary) return [];

    let entries = Object.entries(dictionary) as [string, DictionaryEntryValue][];

    if (debouncedSearchTerm) {
      const needle = foldForSearch(debouncedSearchTerm);
      entries = entries.filter(([source, translation]) => {
        const translationText = entryFields(translation).translation;
        return (
          foldForSearch(source).includes(needle) || foldForSearch(translationText).includes(needle)
        );
      });
    }

    // The rules are `EntryFilters.ts`'s, shared with the Basket's search.
    if (filterVariable !== 'all') {
      entries = entries.filter(([, translation]) =>
        matchesVariable(entryFields(translation).allowAsPatternVariable, filterVariable)
      );
    }

    if (filterPatternType.size > 0) {
      entries = entries.filter(([source]) => matchesPatternType(source, filterPatternType));
    }

    if (filterSemanticTypes.size > 0) {
      entries = entries.filter(([, translation]) =>
        matchesSemanticTypes(entryFields(translation), filterSemanticTypes)
      );
    }

    return entries;
  }, [
    dictionaries,
    selectedDictionary,
    debouncedSearchTerm,
    filterVariable,
    filterSemanticTypes,
    filterPatternType,
  ]);

  const availableFilters = useMemo(
    () => availableFiltersFor(selectedDictionary),
    [selectedDictionary]
  );

  const toggleSemanticType = useCallback((type: string): void => {
    setFilterSemanticTypes((prev) => toggled(prev, type));
  }, []);

  const togglePatternType = useCallback((type: PatternTypeFilter): void => {
    setFilterPatternType((prev) => toggled(prev, type));
  }, []);

  const setVariable = useCallback((v: 'all' | 'allowed' | 'not-allowed'): void => {
    setFilterVariable(v);
  }, []);

  const clearFilters = useCallback((): void => {
    setFilterVariable('all');
    setFilterSemanticTypes(new Set());
    setFilterPatternType(new Set());
  }, []);

  return {
    filteredEntries,
    hasActiveFilter,
    searchTerm,
    setSearchTerm,
    debouncedSearchTerm,
    showFilterPanel,
    setShowFilterPanel,
    filterVariable,
    filterSemanticTypes,
    filterPatternType,
    availableFilters,
    toggleSemanticType,
    togglePatternType,
    setVariable,
    clearFilters,
  };
}
