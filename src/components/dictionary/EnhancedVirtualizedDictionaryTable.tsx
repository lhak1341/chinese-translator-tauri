import React, { useMemo } from 'react';
import { Loader, ChevronsUp, ChevronsDown } from 'lucide-react';
import { EmptyState } from '@lhak/style/react';
import { useDictionary } from './DictionaryContext';
import DictionaryTableView from './DictionaryTableView';
import { ITEM_HEIGHT } from './TableBuildingBlocks';
import { SearchFilterHeader, FilterPanel } from '../SearchFilterHeader';
import { EntryFilterRows } from './EntryFilterRows';
import { useDictionaryEntryFilter } from '../../hooks/useDictionaryEntryFilter';
import type { SelectionState } from '../../hooks/useEntrySelection';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';

interface EnhancedVirtualizedDictionaryTableProps {
  selectedDictionary: string;
  searchRef?: React.RefObject<HTMLInputElement>;
  onSelectionChange?: (state: SelectionState) => void;
  isActive?: boolean;
}

const numberFormat = new Intl.NumberFormat();

/**
 * The Dictionary tab's table, with its search box and filters.
 *
 * Holds what survives a dictionary switch: the search term, the filters, and the scroll state
 * (which returns to the top on its own `resetKey`). One dictionary's rows, selection, edit/move
 * and context menu are `DictionaryTableView`, keyed by the dictionary, so a switch remounts
 * them fresh — see GLOSSARY.md "Dictionary table view".
 */
const EnhancedVirtualizedDictionaryTable: React.FC<EnhancedVirtualizedDictionaryTableProps> = ({
  selectedDictionary,
  searchRef,
  onSelectionChange,
  isActive,
}) => {
  const { dictionaries, isLoading } = useDictionary();

  const {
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
  } = useDictionaryEntryFilter(dictionaries, selectedDictionary);

  const totalItems = filteredEntries.length;

  const scroll = useVirtualScrollRange(totalItems, {
    itemHeight: ITEM_HEIGHT,
    isActive,
    resetKey: [
      selectedDictionary,
      debouncedSearchTerm,
      filterVariable,
      [...filterSemanticTypes].sort().join(','),
      [...filterPatternType].sort().join(','),
    ].join('\u0000'),
  });

  const {
    patternType: showPatternFilter,
    variable: showVariableFilter,
    semantic: showSemanticTypeFilter,
  } = availableFilters;

  const hasFilterOptions = showPatternFilter || showVariableFilter || showSemanticTypeFilter;

  // From the visible rows, not `startIndex`/`endIndex`, which count the rows rendered off screen.
  const positionLabel = useMemo(() => {
    if (totalItems === 0) return '0 entries';
    const first = Math.min(scroll.visibleRange.firstVisibleIndex + 1, totalItems);
    const last = Math.min(first + scroll.visibleRange.visibleCount - 1, totalItems);
    return `Rows ${numberFormat.format(first)}–${numberFormat.format(last)} of ${numberFormat.format(totalItems)} entries`;
  }, [totalItems, scroll.visibleRange.firstVisibleIndex, scroll.visibleRange.visibleCount]);

  const emptyState =
    filteredEntries.length === 0 ? (
      searchTerm || hasActiveFilter ? (
        <EmptyState
          title={
            searchTerm
              ? `No entries matching "${searchTerm}"`
              : 'No entries match the active filters'
          }
          description={
            searchTerm && hasActiveFilter
              ? 'Try a different search term or adjust the filters'
              : searchTerm
                ? 'Try a different search term'
                : 'Try adjusting or clearing the filters'
          }
        />
      ) : (
        <EmptyState
          title="Dictionary is empty"
          description="Use Add Entry above, or select text in the Translator or Reader tab and press Cmd/Ctrl+1–6"
        />
      )
    ) : null;

  if (isLoading) {
    return (
      <div
        style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '200px' }}
      >
        <Loader className="animate-spin" size={24} />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <SearchFilterHeader
        searchValue={searchTerm}
        onSearchChange={setSearchTerm}
        searchPlaceholder="Search dictionary entries..."
        searchRef={searchRef}
        showFilterButton={hasFilterOptions}
        filterOpen={showFilterPanel}
        filterActive={hasActiveFilter}
        onToggleFilter={() => setShowFilterPanel((v) => !v)}
        filterButtonLabel="Filter entries"
        trailingActions={
          <div style={{ display: 'flex', gap: '0.25rem' }}>
            <button
              onClick={scroll.scrollToTop}
              className="icon"
              title="Scroll to top"
              aria-label="Scroll to top"
              style={{ padding: '0.5rem' }}
            >
              <ChevronsUp size={16} />
            </button>
            <button
              onClick={scroll.scrollToBottom}
              className="icon"
              title="Scroll to bottom"
              aria-label="Scroll to bottom"
              style={{ padding: '0.5rem' }}
            >
              <ChevronsDown size={16} />
            </button>
          </div>
        }
      />

      <FilterPanel open={showFilterPanel && hasFilterOptions}>
        <EntryFilterRows
          show={availableFilters}
          patternTypes={filterPatternType}
          variable={filterVariable}
          semanticTypes={filterSemanticTypes}
          onTogglePatternType={togglePatternType}
          onSetVariable={setVariable}
          onToggleSemanticType={toggleSemanticType}
          onClear={hasActiveFilter ? clearFilters : undefined}
        />
      </FilterPanel>

      <div
        style={{
          padding: '0.5rem 1rem',
          fontSize: '0.875rem',
          color: 'var(--lk-text-muted)',
          borderBottom: '1px solid var(--border-color)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <span>{positionLabel}</span>
      </div>

      <DictionaryTableView
        key={selectedDictionary}
        selectedDictionary={selectedDictionary}
        filteredEntries={filteredEntries}
        scroll={scroll}
        emptyState={emptyState}
        onSelectionChange={onSelectionChange}
      />
    </div>
  );
};

export default EnhancedVirtualizedDictionaryTable;
