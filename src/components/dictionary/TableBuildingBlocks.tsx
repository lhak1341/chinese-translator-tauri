import React from 'react';
import { textOnFill } from '../../utils/ui/textOnFill';
import { extractPatternVariables } from '../../utils/dictionary/PatternEntryRules';
import { TableCell, TableHeaderCell, TableRow } from '@lhak/style/react';
import {
  SEMANTIC_TYPE_COLORS,
  SEMANTIC_TYPE_ABBREVIATIONS,
  SEMANTIC_TYPE_LABELS,
  SEMANTIC_TYPE_LIST,
  PATTERN_SEMANTIC_TYPE_REF_LIST,
} from '../../constants/SemanticTypes';
import type { SemanticType } from '../../constants/SemanticTypes';
import styles from '../../styles/EnhancedVirtualizedDictionaryTable.module.css';

/** Height of each table row in pixels: `RowShell` draws it, `VirtualTableBody` places rows by it. */
export const ITEM_HEIGHT = 40;

interface BadgeProps {
  type: 'variable';
  active: boolean;
  onClick: () => void;
}

export const MetadataBadge: React.FC<BadgeProps> = ({ active, onClick }) => {
  const config = {
    label: 'VAR',
    title: active ? 'Click to disallow as variable' : 'Click to allow as variable',
    activeColor: 'var(--lk-green)',
    inactiveColor: 'var(--lk-text-muted)',
  };

  return (
    <span
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title={config.title}
      className={styles.metadataBadge}
      style={{
        background: active ? config.activeColor : 'transparent',
        color: active ? textOnFill(config.activeColor) : config.inactiveColor,
        border: `1px solid ${active ? config.activeColor : config.inactiveColor}`,
      }}
    >
      {active && '✓ '}
      {config.label}
    </span>
  );
};

interface BadgeChipProps {
  label: string;
  active: boolean;
  activeColor: string;
  onClick: () => void;
  title?: string;
  ariaLabel?: string;
  fontSize?: string;
  padding?: string;
  borderRadius?: string;
}

/** The one active/inactive look of a per-row toggle chip. Apart from it on purpose:
 * `MetadataBadge` (VAR) and `SemanticTypeToggleCell`'s dashed `$X`/`$Y` chips, whose type is
 * inherited rather than selected. */
export const BadgeChip: React.FC<BadgeChipProps> = ({
  label,
  active,
  activeColor,
  onClick,
  title,
  ariaLabel,
  fontSize = '0.6rem',
  padding = '2px 3px',
  borderRadius,
}) => (
  <span
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    className={styles.metadataBadge}
    title={title}
    {...(ariaLabel && { 'aria-label': ariaLabel })}
    style={{
      background: active ? activeColor : 'transparent',
      color: active ? textOnFill(activeColor) : 'var(--lk-text-faint)',
      border: `1px solid ${active ? activeColor : 'var(--lk-border)'}`,
      fontSize,
      padding,
      cursor: 'pointer',
      ...(borderRadius && { borderRadius }),
    }}
  >
    {label}
  </span>
);

interface BinaryToggleOption<T> {
  value: T;
  abbrev: string;
  title: string;
}

/** A 2-state field rendered as a pair of `BadgeChip`s instead of a `<select>` (which crops in
 * a narrow table cell). Each option's `title` is worded into both the tooltip and the
 * accessible name ("Set {title} for {label}"). */
export function BinaryToggleChips<T>({
  value,
  options,
  onSelect,
  label,
}: {
  value: T;
  options: BinaryToggleOption<T>[];
  onSelect: (value: T) => void;
  label: string;
}) {
  return (
    <div style={{ display: 'flex', gap: '2px', alignItems: 'center', justifyContent: 'center' }}>
      {options.map((option) => {
        const isActive = value === option.value;
        return (
          <BadgeChip
            key={String(option.value)}
            label={option.abbrev}
            active={isActive}
            activeColor="var(--lk-accent)"
            onClick={() => !isActive && onSelect(option.value)}
            title={isActive ? option.title : `Set: ${option.title}`}
            ariaLabel={`Set ${option.title} for ${label}`}
          />
        );
      })}
    </div>
  );
}

interface FilterChipButtonProps {
  active: boolean;
  activeColor: string;
  inactiveColor?: string;
  label: string;
  onClick: () => void;
  ariaLabel?: string;
  style?: React.CSSProperties;
}

/** A filter bar's toggle chip. `style` wins over the computed defaults. */
export const FilterChipButton: React.FC<FilterChipButtonProps> = ({
  active,
  activeColor,
  inactiveColor = 'var(--text-color)',
  label,
  onClick,
  ariaLabel,
  style,
}) => (
  <button
    onClick={onClick}
    aria-label={ariaLabel}
    style={{
      padding: '0.2rem 0.5rem',
      fontSize: '0.75rem',
      borderRadius: '4px',
      border: `1px solid ${active ? activeColor : 'var(--border-color)'}`,
      cursor: 'pointer',
      backgroundColor: active ? activeColor : 'transparent',
      color: active ? textOnFill(activeColor) : inactiveColor,
      fontWeight: active ? 600 : 400,
      ...style,
    }}
  >
    {label}
  </button>
);

/**
 * One entry's semantic type, as a chip per type.
 *
 * - `clearable={false}` is for a field that must have a type: clicking the active chip does
 *   nothing, instead of calling `onSelect('')`.
 * - `size="form"` is larger, for the survivor card; `"panel"` is that with the app's control
 *   radius, for the Candidate finder.
 * - `rowLabel` names the row in each chip's `aria-label` ("Set Object for City suffix"). Without
 *   it every row's "Object" chip has the same accessible name.
 */
export const SemanticTypeToggleCell: React.FC<{
  activeType: string;
  onSelect: (type: string) => void;
  width?: string;
  patternSource?: string;
  clearable?: boolean;
  size?: 'table' | 'form' | 'panel';
  align?: 'center' | 'left';
  rowLabel?: string;
  /** Render as a kit table cell (`role="cell"`), for a table row. Off in forms and panels. */
  cell?: boolean;
}> = ({
  activeType,
  onSelect,
  width = '15%',
  patternSource,
  clearable = true,
  size = 'table',
  align = 'center',
  rowLabel,
  cell = false,
}) => {
  const badgeSize: { fontSize: string; padding: string; borderRadius?: string } =
    size === 'panel'
      ? { fontSize: '0.7rem', padding: '2px 6px', borderRadius: 'var(--radius-md)' }
      : size === 'form'
        ? { fontSize: '0.7rem', padding: '2px 6px' }
        : { fontSize: '0.6rem', padding: '2px 3px' };
  const Container = cell ? TableCell : 'div';
  const variables = extractPatternVariables(patternSource ?? '');
  return (
    <Container
      style={{
        width,
        padding: '0 0.25rem',
        display: 'flex',
        alignItems: 'center',
        justifyContent: align === 'left' ? 'flex-start' : 'center',
        gap: '2px',
        flexWrap: 'nowrap',
      }}
    >
      {SEMANTIC_TYPE_LIST.map((type) => {
        const isActive = activeType === type;
        return (
          <BadgeChip
            key={type}
            label={SEMANTIC_TYPE_ABBREVIATIONS[type]}
            active={isActive}
            activeColor={SEMANTIC_TYPE_COLORS[type as SemanticType]}
            onClick={() => {
              if (isActive) {
                if (clearable) onSelect('');
                return;
              }
              onSelect(type);
            }}
            title={isActive ? (clearable ? `${type} (click to remove)` : type) : `Set as ${type}`}
            ariaLabel={
              rowLabel
                ? `Set ${SEMANTIC_TYPE_LABELS[type as SemanticType]} for ${rowLabel}`
                : undefined
            }
            fontSize={badgeSize.fontSize}
            padding={badgeSize.padding}
            borderRadius={badgeSize.borderRadius}
          />
        );
      })}
      {PATTERN_SEMANTIC_TYPE_REF_LIST.filter((r) => variables.has(r[1])).map((typeRef) => {
        const isActive = activeType === typeRef;
        return (
          <span
            key={typeRef}
            onClick={(e) => {
              e.stopPropagation();
              onSelect(isActive ? '' : typeRef);
            }}
            className={styles.metadataBadge}
            title={isActive ? `${typeRef} (click to remove)` : `Inherit type from ${typeRef[1]}`}
            style={{
              background: isActive ? 'var(--lk-purple)' : 'transparent',
              color: isActive ? textOnFill('var(--lk-purple)') : 'var(--lk-purple)',
              border: isActive ? '1px solid var(--lk-purple)' : '1px dashed var(--lk-purple)',
              fontSize: '0.6rem',
              cursor: 'pointer',
              padding: '2px 3px',
            }}
          >
            {typeRef}
          </span>
        );
      })}
    </Container>
  );
};

/** A filter bar's chips, one per semantic type, several on at once. A bare fragment: the caller's
 * row adds its own label and extra options ("No Type"). */
export const SemanticTypeFilterChips: React.FC<{
  /** Not `Set<SemanticType>`: the entry filters' set also holds `'none'`. */
  activeTypes: Set<string>;
  onToggle: (type: SemanticType) => void;
}> = ({ activeTypes, onToggle }) => (
  <>
    {SEMANTIC_TYPE_LIST.map((type) => (
      <FilterChipButton
        key={type}
        active={activeTypes.has(type)}
        activeColor={SEMANTIC_TYPE_COLORS[type]}
        label={SEMANTIC_TYPE_ABBREVIATIONS[type]}
        onClick={() => onToggle(type)}
        ariaLabel={`Filter by ${SEMANTIC_TYPE_LABELS[type]}`}
        style={{ fontWeight: 600 }}
      />
    ))}
  </>
);

/** Fixed-height row shell: the kit's `TableRow` (@lhak/style, kit issue 15) at the canonical
 * Dictionary row rhythm (`ITEM_HEIGHT`). The kit paints the row's opaque band, its stripe and
 * its selection (`--lk-accent-soft`), and gives it `role="row"` and the kit's `ROW_CLASS`, so
 * its hover and focus reveal `RowActions`.
 *
 * `index` is the row's place in the whole list (not the rendered slice): it sets
 * `aria-rowindex` and stripes odd rows. Every row paints its own band: a
 * stripe gradient on a virtualised list's spacer painted for short dictionaries but not for
 * characters, phrases and patterns, whose spacers are 165k-660k px tall (user report
 * 2026-11-14; a WebKit limit on painting so tall a background is inferred, not probed). */
export const RowShell: React.FC<{
  onContextMenu?: (e: React.MouseEvent) => void;
  isSelected?: boolean;
  index?: number;
  className?: string;
  children: React.ReactNode;
}> = ({ onContextMenu, isSelected = false, index, className, children }) => (
  <TableRow
    index={index}
    selected={isSelected}
    onContextMenu={onContextMenu}
    className={className}
    style={{ height: ITEM_HEIGHT }}
  >
    {children}
  </TableRow>
);

export const CheckboxCell: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}> = ({ checked, onChange, label }) => (
  <TableCell align="center" className={styles.checkboxCell}>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className={`lk-checkbox ${styles.checkboxInput}`}
      title={label}
      aria-label={label}
    />
  </TableCell>
);

/** Not `CheckboxCell`: that one's classes are a row's. */
export const SelectAllCheckboxHeaderCell: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
}> = ({ checked, onChange }) => (
  <TableHeaderCell align="center" className={styles.headerCheckboxCol}>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="lk-checkbox"
      title="Select all"
      aria-label="Select all entries"
    />
  </TableHeaderCell>
);
