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

/** Its own flex row, so `FilterPanel`'s wrap never parts the label from its chips. */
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
