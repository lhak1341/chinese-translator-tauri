import React from 'react';
import { FilterDimensionRow } from '../SearchFilterHeader';
import { FilterChipButton, SemanticTypeFilterChips } from './TableBuildingBlocks';
import type { PatternTypeFilter, VariableFilter } from '../../utils/dictionary/EntryFilters';

const PATTERN_TYPES: readonly (readonly [PatternTypeFilter, string])[] = [
  ['x-only', 'X only'],
  ['x-y', 'X–Y'],
  ['with-number', 'With #'],
  ['no-variable', 'No variable'],
];

const VARIABLE_LABELS: Record<VariableFilter, string> = {
  all: 'All',
  allowed: 'Allowed',
  'not-allowed': 'Not Allowed',
};

export interface EntryFilterRowsProps {
  /** Which dimensions show (`availableFiltersFor`, `FAMILY_FILTERS`). */
  show: { patternType: boolean; variable: boolean; semantic: boolean };
  patternTypes: ReadonlySet<PatternTypeFilter>;
  variable: VariableFilter;
  /** Semantic types, with `'none'` for No Type. */
  semanticTypes: ReadonlySet<string>;
  onTogglePatternType: (type: PatternTypeFilter) => void;
  onSetVariable: (variable: VariableFilter) => void;
  onToggleSemanticType: (type: string) => void;
  /** Shows "Clear filters" at the row's end when set. */
  onClear?: () => void;
}

/**
 * The entry filter panel's Pattern, Variable and Type rows and its Clear chip, inside a
 * `FilterPanel`: the Dictionary tab's table and the Basket render this one copy, over the
 * rules in `EntryFilters.ts`. The caller owns the values.
 */
export function EntryFilterRows({
  show,
  patternTypes,
  variable,
  semanticTypes,
  onTogglePatternType,
  onSetVariable,
  onToggleSemanticType,
  onClear,
}: EntryFilterRowsProps): React.ReactElement {
  return (
    <>
      {show.patternType && (
        <FilterDimensionRow label="Pattern:">
          {PATTERN_TYPES.map(([key, label]) => (
            <FilterChipButton
              key={key}
              active={patternTypes.has(key)}
              activeColor="var(--lk-accent)"
              label={label}
              onClick={() => onTogglePatternType(key)}
            />
          ))}
        </FilterDimensionRow>
      )}
      {show.variable && (
        <FilterDimensionRow label="Variable:">
          {(Object.keys(VARIABLE_LABELS) as VariableFilter[]).map((opt) => (
            <FilterChipButton
              key={opt}
              active={variable === opt}
              activeColor="var(--lk-accent)"
              label={VARIABLE_LABELS[opt]}
              onClick={() => onSetVariable(opt)}
            />
          ))}
        </FilterDimensionRow>
      )}
      {show.semantic && (
        <FilterDimensionRow label="Type:">
          <SemanticTypeFilterChips
            activeTypes={semanticTypes as Set<string>}
            onToggle={onToggleSemanticType}
          />
          <FilterChipButton
            active={semanticTypes.has('none')}
            activeColor="var(--lk-accent)"
            label="No Type"
            onClick={() => onToggleSemanticType('none')}
          />
        </FilterDimensionRow>
      )}
      {onClear && (
        <FilterChipButton
          active={false}
          activeColor="var(--lk-accent)"
          inactiveColor="var(--lk-text-muted)"
          label="Clear filters"
          onClick={onClear}
          style={{ marginLeft: 'auto' }}
        />
      )}
    </>
  );
}
