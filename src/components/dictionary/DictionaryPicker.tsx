import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BookOpen, Check, Search } from 'lucide-react';
import { useDictionary } from './DictionaryContext';
import { useBookBinding } from '../BookBindingContext';
import { useAppConfig } from '../../hooks/useAppConfig';
import { quickAddViewForBinding } from '../../utils/reader/BindingActivation';
import type { EntryRef } from '../../utils/dictionary/DictionaryEdit';
import type { MoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import {
  buildPickerTargets,
  pickerCaption,
  rankPickerTargets,
  type PickerKind,
  type PickerTarget,
} from '../../utils/dictionary/DictionaryPickerModel';
import {
  getRecentMoveTargets,
  subscribeRecentMoveTargets,
} from '../../utils/dictionary/RecentMoveTargets';
import styles from '../../styles/DictionaryPicker.module.css';

export interface DictionaryPickerProps {
  /** The dictionaries offered, already filtered by `canMoveBetween` and in display order. */
  targets: readonly string[];
  /** The move family every target belongs to; names the list's heading. */
  family: MoveFamily;
  /** The entries being moved, for the "N from here" and "has N" markers. */
  selection: readonly EntryRef[];
  /** The picked dictionary id, or '' for none. */
  value: string;
  onChange: (id: string) => void;
  /** The field's id, for a `<label htmlFor>`. */
  inputId?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  disabled?: boolean;
}

const KIND: Record<PickerKind, { glyph: string; label: string; className: string }> = {
  patterns: { glyph: '式', label: 'Patterns', className: styles.kindPatterns },
  properNouns: { glyph: '名', label: 'Proper nouns', className: styles.kindProperNouns },
  phrases: { glyph: '词', label: 'Phrases', className: styles.kindPhrases },
};

interface Row {
  target: PickerTarget;
  /** A heading drawn above this row. */
  heading?: string;
  key: string;
}

/**
 * The dictionary picker (GLOSSARY.md "Dictionary picker"): a text field over every dictionary
 * the entries can move to. It matches a name's start, its initials or its letters in order;
 * an empty field lists recent targets first, then every target. ↑↓ move through the rows and
 * Enter picks one; Enter on the picked row is left to the caller (the Move dialog moves).
 */
export default function DictionaryPicker({
  targets,
  family,
  selection,
  value,
  onChange,
  inputId,
  inputRef,
  disabled,
}: DictionaryPickerProps): React.ReactElement {
  const { dictionaries } = useDictionary();
  const { isBookOpen, boundFictionDictionary } = useBookBinding();
  const { config } = useAppConfig();
  const recent = useSyncExternalStore(subscribeRecentMoveTargets, getRecentMoveTargets);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  // Active as every Add sees it: config as the open book's binding implies it.
  const activeProperNouns = useMemo(
    () =>
      quickAddViewForBinding(
        {
          activeProperNouns: config.engine.activeProperNouns,
          defaultQuickAddDictionary: config.ui.defaultQuickAddDictionary,
        },
        isBookOpen ? { bound: boundFictionDictionary } : null
      ).activeProperNouns,
    [config, isBookOpen, boundFictionDictionary]
  );

  const pickerTargets = useMemo(
    () =>
      buildPickerTargets({
        targets,
        dictionaries,
        selection,
        activeProperNouns,
        boundFictionDictionary,
      }),
    [targets, dictionaries, selection, activeProperNouns, boundFictionDictionary]
  );

  const rows = useMemo<Row[]>(() => {
    if (query.trim() === '') {
      const byId = new Map(pickerTargets.map((t) => [t.id, t]));
      const recentRows = recent
        .map((id) => byId.get(id))
        .filter((t): t is PickerTarget => t !== undefined)
        .map((target, i) => ({
          target,
          key: 'recent:' + target.id,
          heading: i === 0 ? 'Recent' : undefined,
        }));
      const allRows = pickerTargets.map((target, i) => ({
        target,
        key: 'all:' + target.id,
        heading: i === 0 ? pickerCaption(family, pickerTargets.length) : undefined,
      }));
      return [...recentRows, ...allRows];
    }
    return rankPickerTargets(query, pickerTargets).map((target) => ({
      target,
      key: 'match:' + target.id,
    }));
  }, [query, pickerTargets, recent, family]);

  useEffect(() => setHighlight(0), [query]);
  const active = Math.min(highlight, rows.length - 1);
  useEffect(() => {
    // jsdom has no scrollIntoView.
    listRef.current
      ?.querySelector('[data-highlighted="true"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight(Math.min(rows.length - 1, active + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight(Math.max(0, active - 1));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      const row = rows[active];
      // Enter on the picked row goes on to the caller (the Move dialog moves). Any other Enter
      // stops here: it picks the highlighted row, or, with no row to highlight, does nothing,
      // so a filtered-out pick is never moved to unseen.
      if (row?.target.id === value) return;
      e.preventDefault();
      e.stopPropagation();
      if (row) onChange(row.target.id);
    }
  };

  const optionId = (key: string): string => listId + key;

  return (
    <div className={styles.root}>
      <div className={styles.field}>
        <Search size={15} aria-hidden />
        <input
          id={inputId}
          ref={inputRef}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={rows[active] ? optionId(rows[active].key) : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Type a name or its initials (pntt)"
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className={styles.list} ref={listRef} role="listbox" id={listId}>
        {rows.length === 0 && (
          <div className={styles.empty}>No dictionary matches. Clear the field to see all.</div>
        )}
        {rows.map((row, i) => (
          <React.Fragment key={row.key}>
            {row.heading && (
              <div className={styles.heading} role="presentation">
                {row.heading}
              </div>
            )}
            <PickerRow
              id={optionId(row.key)}
              target={row.target}
              picked={row.target.id === value}
              highlighted={i === active}
              onHover={() => setHighlight(i)}
              onPick={() => !disabled && onChange(row.target.id)}
            />
          </React.Fragment>
        ))}
      </div>
      <div className={styles.hint}>↑↓ to move · Enter picks · Enter again moves</div>
    </div>
  );
}

function PickerRow({
  id,
  target,
  picked,
  highlighted,
  onHover,
  onPick,
}: {
  id: string;
  target: PickerTarget;
  picked: boolean;
  highlighted: boolean;
  onHover: () => void;
  onPick: () => void;
}): React.ReactElement {
  const kind = KIND[target.kind];
  return (
    <div
      id={id}
      role="option"
      aria-selected={picked}
      data-dictionary-id={target.id}
      data-highlighted={highlighted}
      className={`${styles.row} ${highlighted ? styles.rowHighlighted : ''} ${picked ? styles.rowPicked : ''}`}
      onMouseMove={onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
    >
      <span className={styles.check}>{picked && <Check size={14} aria-hidden />}</span>
      <span
        className={`${styles.kind} ${kind.className}`}
        title={kind.label}
        aria-label={kind.label}
      >
        {kind.glyph}
      </span>
      <span className={styles.name}>{target.name}</span>
      <span className={styles.tier}>{target.tier}</span>
      <span className={styles.markers}>
        {target.openBook && (
          <span className={styles.openBook} title="Bound to the open book">
            <BookOpen size={11} aria-hidden /> open book
          </span>
        )}
        {target.lives > 0 && (
          <span className={styles.lives} title="Selected entries that live here now">
            {target.lives} from here
          </span>
        )}
        {target.holds > 0 && (
          <span
            className={styles.holds}
            title="Selected sources this dictionary already has: each is a collision"
          >
            has {target.holds}
          </span>
        )}
        {!target.active && <span className={styles.inactive}>inactive</span>}
      </span>
      <span className={styles.count}>
        {target.count === null ? 'unread' : target.count.toLocaleString('en-US')}
      </span>
    </div>
  );
}
