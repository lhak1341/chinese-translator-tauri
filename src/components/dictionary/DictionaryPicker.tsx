import React, { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BookOpen, Check, Plus, Search } from 'lucide-react';
import { useDictionary } from './DictionaryContext';
import { useBookBindingSelector } from '../BookBindingContext';
import { selectBoundFictionDictionary } from '../BookBindingStore';
import { useActiveView } from '../../hooks/useActiveView';
import type { EntryRef } from '../../utils/dictionary/DictionaryEdit';
import type { MoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import {
  buildPickerTargets,
  pickerCaption,
  pickerCreateOptions,
  hasMatchableText,
  rankPickerTargets,
  type PickerCreate,
  type PickerKind,
  type PickerTarget,
} from '../../utils/dictionary/DictionaryPickerModel';
import {
  getRecentMoveTargets,
  subscribeRecentMoveTargets,
} from '../../utils/dictionary/RecentMoveTargets';
import styles from '../../styles/DictionaryPicker.module.css';
import { isSubmitEnter } from '../../utils/ui/SubmitEnter';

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
  /**
   * Offers "Create generic `_X`" (and, outside the pattern family, "Create custom `X`")
   * when nothing matches the typed name; picking one calls this with its proper-nouns id. A
   * caller without it (the Move dialog) is offered no such rows. The picker writes nothing.
   */
  onCreate?: (properNounsId: string) => void;
  inputId?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  disabled?: boolean;
  /** What Enter on the picked row does, for the key hint ("Enter again …"). Absent when picking
   * closes the list. */
  enterAgain?: string;
}

const KIND: Record<PickerKind, { glyph: string; label: string; className: string }> = {
  patterns: { glyph: '式', label: 'Patterns', className: styles.kindPatterns },
  properNouns: { glyph: '名', label: 'Proper nouns', className: styles.kindProperNouns },
  phrases: { glyph: '词', label: 'Phrases', className: styles.kindPhrases },
};

/** Before config has loaded: no proper-nouns dictionary, nor its pattern half, reads as active. */
const NONE_ACTIVE: readonly string[] = [];

type Row = {
  heading?: string;
  key: string;
} & ({ target: PickerTarget; create?: undefined } | { create: PickerCreate; target?: undefined });

/** The kind of dictionary a Create row makes the target: a proper-nouns one, or a pair's
 * patterns half. */
const CREATED_KIND: Record<MoveFamily, PickerKind> = {
  lexical: 'properNouns',
  patterns: 'patterns',
};

/**
 * The dictionary picker (GLOSSARY.md "Dictionary picker"): a text field over every dictionary
 * the entries can move to. It matches a name's start, its initials or its letters in order;
 * an empty field lists recent targets first, then every target. ↑↓ move through the rows and
 * Enter picks one; Enter on the picked row is left to the caller.
 *
 * Hand-rolled rather than the kit `Combobox` (`@lhak/style/react`): that one shows a label and
 * one icon per item in a popup, and this list stays open with headings ("Recent", "63 pattern
 * dictionaries") and rows carrying a kind glyph, tier tag, markers and a count.
 */
export default function DictionaryPicker({
  targets,
  family,
  selection,
  value,
  onChange,
  onCreate,
  inputId,
  inputRef,
  disabled,
  enterAgain,
}: DictionaryPickerProps): React.ReactElement {
  const { dictionaries, dictionaryTypes } = useDictionary();
  const boundFictionDictionary = useBookBindingSelector(selectBoundFictionDictionary);
  const activeView = useActiveView();
  const recent = useSyncExternalStore(subscribeRecentMoveTargets, getRecentMoveTargets);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const activeProperNouns = activeView?.activeProperNouns ?? NONE_ACTIVE;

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

  // What a name nothing matches offers to create, and why it offers nothing.
  const created = useMemo(() => {
    if (!onCreate || query.trim() === '' || rankPickerTargets(query, pickerTargets).length > 0) {
      return { options: [], problem: null };
    }
    return pickerCreateOptions(
      query,
      family,
      (id) => id in (dictionaryTypes ?? {}) || id in (dictionaries ?? {})
    );
  }, [onCreate, query, pickerTargets, family, dictionaryTypes, dictionaries]);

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
    const matched: Row[] = rankPickerTargets(query, pickerTargets).map((target) => ({
      target,
      key: 'match:' + target.id,
    }));
    if (matched.length > 0) return matched;
    return created.options.map((create, i) => ({
      create,
      key: 'create:' + create.properNounsId,
      heading: i === 0 ? 'Created when you gather' : undefined,
    }));
  }, [query, pickerTargets, recent, family, created]);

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
    } else if (isSubmitEnter(e)) {
      const row = rows[active];
      // Enter on the picked row goes on to the caller, which may commit on it. Any other Enter
      // stops here, even with no row to pick, so a filtered-out pick is never moved to unseen.
      if (row?.target && row.target.id === value) return;
      e.preventDefault();
      e.stopPropagation();
      if (row?.target) onChange(row.target.id);
      else if (row?.create) onCreate?.(row.create.properNounsId);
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
          <div className={styles.empty}>
            {created.problem
              ? `No dictionary matches, and none can be created: ${created.problem}.`
              : hasMatchableText(query)
                ? 'No dictionary matches. Clear the field to see all.'
                : 'No dictionary matches: dictionary names use Latin letters; type a name or its initials (pntt).'}
          </div>
        )}
        {rows.map((row, i) => (
          <React.Fragment key={row.key}>
            {row.heading && (
              <div className={styles.heading} role="presentation">
                {row.heading}
              </div>
            )}
            {row.target ? (
              <PickerRow
                id={optionId(row.key)}
                target={row.target}
                picked={row.target.id === value}
                highlighted={i === active}
                onHover={() => setHighlight(i)}
                onPick={() => !disabled && onChange(row.target.id)}
              />
            ) : (
              <CreateRow
                id={optionId(row.key)}
                create={row.create}
                kind={CREATED_KIND[family]}
                highlighted={i === active}
                onHover={() => setHighlight(i)}
                onPick={() => !disabled && onCreate?.(row.create.properNounsId)}
              />
            )}
          </React.Fragment>
        ))}
      </div>
      <div className={styles.hint}>
        ↑↓ to move · Enter picks{enterAgain && ` · Enter again ${enterAgain}`}
      </div>
    </div>
  );
}

/** "Create generic `_X`": a dictionary that does not exist yet, made when the user gathers. */
function CreateRow({
  id,
  create,
  kind,
  highlighted,
  onHover,
  onPick,
}: {
  id: string;
  create: PickerCreate;
  kind: PickerKind;
  highlighted: boolean;
  onHover: () => void;
  onPick: () => void;
}): React.ReactElement {
  const mark = KIND[kind];
  return (
    <div
      id={id}
      role="option"
      aria-selected={false}
      data-create={create.properNounsId}
      data-highlighted={highlighted}
      className={`${styles.row} ${highlighted ? styles.rowHighlighted : ''}`}
      onMouseMove={onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
    >
      <span className={styles.check}>
        <Plus size={14} aria-hidden />
      </span>
      <span
        className={`${styles.kind} ${mark.className}`}
        title={mark.label}
        aria-label={mark.label}
      >
        {mark.glyph}
      </span>
      <span className={styles.name}>
        Create {create.kind} <code>{create.name}</code>
      </span>
      <span className={styles.tier}>{create.kind === 'generic' ? 'Generic' : 'Custom'}</span>
      <span className={styles.markers}>
        <span className={styles.inactive} title="Created inactive, bound to no book">
          new · inactive
        </span>
      </span>
      <span className={styles.count} />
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
