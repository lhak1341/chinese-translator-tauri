import type { ReactNode, RefObject } from 'react';
import { SearchBar } from '@lhak/style/react';

interface SearchFilterHeaderProps {
  searchValue: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  searchAriaLabel?: string;
  searchRef?: RefObject<HTMLInputElement>;
  showFilterButton: boolean;
  filterOpen: boolean;
  filterActive: boolean;
  onToggleFilter: () => void;
  filterButtonLabel: string;
  trailingActions?: ReactNode;
}

/** Search box + filter-toggle button, shared shell between RulesManager and
 * EnhancedVirtualizedDictionaryTable — see src/components/CLAUDE.md. Presentational only;
 * search/filter-open state stays owned by the caller. The bar itself is the kit's `SearchBar`
 * (clear button, Escape clears, filter toggle pressed while the panel is open). */
export function SearchFilterHeader({
  searchValue,
  onSearchChange,
  searchPlaceholder,
  searchAriaLabel,
  searchRef,
  showFilterButton,
  filterOpen,
  filterActive,
  onToggleFilter,
  filterButtonLabel,
  trailingActions,
}: SearchFilterHeaderProps) {
  return (
    <div
      style={{
        padding: '1rem',
        borderBottom: '1px solid var(--border-color)',
        background: 'var(--background-color)',
        flexShrink: 0,
      }}
    >
      <SearchBar
        label={searchAriaLabel ?? searchPlaceholder}
        placeholder={searchPlaceholder}
        value={searchValue}
        onValueChange={onSearchChange}
        inputRef={searchRef}
        filter={
          showFilterButton
            ? {
                label: filterButtonLabel,
                open: filterOpen,
                onOpenChange: onToggleFilter,
                active: filterActive,
              }
            : undefined
        }
      >
        {trailingActions}
      </SearchBar>
    </div>
  );
}

interface FilterPanelProps {
  open: boolean;
  children: ReactNode;
}

/** Filter-dimension panel shown below SearchFilterHeader. Owns only the shared wrapper
 * shell and open/close gate — filter dimensions themselves are caller-supplied children. */
export function FilterPanel({ open, children }: FilterPanelProps) {
  if (!open) return null;
  return (
    <div
      style={{
        padding: '0.5rem 1rem',
        borderBottom: '1px solid var(--border-color)',
        display: 'flex',
        flexWrap: 'wrap',
        gap: '0.75rem',
        alignItems: 'center',
        backgroundColor: 'color-mix(in srgb, var(--accent-color) 5%, var(--background-color))',
      }}
    >
      {children}
    </div>
  );
}

interface FilterDimensionRowProps {
  label: string;
  children: ReactNode;
}

/** One labeled filter dimension inside a `FilterPanel` (e.g. "Pattern:", "Type:") — a label
 * span plus its chips, grouped in their own flex row so `FilterPanel`'s own `flexWrap` never
 * separates a dimension's label from its chips onto different lines. Was hand-copied 4 times
 * in `EnhancedVirtualizedDictionaryTable.tsx` and once (label style only, no dimensions to
 * wrap-group with a single filter) in `RulesManager.tsx` — the 6th confirmed instance of the
 * table-toolbar duplication this file's own doc comment tracks (architecture review 2026-09-09,
 * candidate #5 grilling). */
export function FilterDimensionRow({ label, children }: FilterDimensionRowProps) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
      <span style={{ fontSize: '0.75rem', color: 'var(--lk-text-muted)', fontWeight: 600 }}>
        {label}
      </span>
      {children}
    </div>
  );
}
