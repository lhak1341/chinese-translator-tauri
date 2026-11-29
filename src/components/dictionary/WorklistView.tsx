import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import { tierOf, type MoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import type { DuplicateGroup, WorklistFilter } from '../../utils/dictionary/DuplicateGroups';
import { WORKLIST_FILTERS } from '../../utils/dictionary/DuplicateGroups';
import { TIER_TAG } from '../../utils/dictionary/DictionaryPickerModel';
import {
  MOVE_FAMILIES,
  type CrossDictionaryWorkspace,
  type WorklistCard,
  type WorkspaceSnapshot,
} from './CrossDictionaryWorkspace';
import SurvivorCard from './SurvivorCard';
import DictionaryPicker from './DictionaryPicker';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

const QUEUE_ITEM_HEIGHT = 36;

const FAMILY_LABELS: Record<MoveFamily, string> = {
  lexical: 'Names & phrases',
  patterns: 'Patterns',
};

const FILTER_LABELS: Record<WorklistFilter, string> = {
  differs: 'Differs',
  same: 'Same translation',
  inactive: 'Involves inactive',
  perNovel: 'Per novel',
  all: 'All',
  intentional: 'Intentional',
};

function GroupCard({
  group,
  card,
  gloss,
  skipped,
  onSkip,
  workspace,
  onConsolidate,
  intentional,
  onToggleIntentional,
}: {
  group: DuplicateGroup;
  card: WorklistCard;
  gloss: string;
  skipped: boolean;
  onSkip: () => void;
  workspace: CrossDictionaryWorkspace;
  onConsolidate: () => void;
  intentional: boolean;
  onToggleIntentional: () => void;
}): React.ReactElement {
  // Keyed by group (`WorklistView`), so a new group starts with the picker closed.
  const [choosingHome, setChoosingHome] = useState(false);
  const translations = new Set(group.copies.map((copy) => copy.fields.translation)).size;
  const selection = useMemo(
    () =>
      card.copies
        .filter((copy) => copy.included)
        .map((copy) => ({ dictionaryId: copy.dictionaryId, key: group.source })),
    [card.copies, group.source]
  );
  const left = card.copies.filter((copy) => !copy.included).length;
  const busy = card.consolidating;
  return (
    <article
      className={styles.card}
      aria-label={`Duplicate group ${group.source}`}
      // Enter in one of the card's own fields (a tick, a survivor pick, the translation, the
      // picker on its picked row) consolidates. The window's Enter hotkey stands down while a
      // field has focus, and a focused button answers Enter by clicking.
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.defaultPrevented) return;
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (!(e.target instanceof HTMLInputElement)) return;
        e.preventDefault();
        if (card.canConsolidate) onConsolidate();
      }}
    >
      <div className={styles.cardHead}>
        <span className={styles.cardSource}>{group.source}</span>
        <span className={styles.cardGloss}>{gloss}</span>
      </div>
      <div className={styles.meta}>
        {group.copies.length} copies · {translations}{' '}
        {translations === 1 ? 'translation' : 'distinct translations'}
        {skipped && ' · skipped'}
        {intentional && ' · intentional'}
      </div>

      <SurvivorCard
        source={group.source}
        copies={card.copies}
        survivorId={card.survivorId}
        targetId={card.targetId}
        fields={card.fields}
        differs={card.differs}
        onToggleInclude={workspace.toggleInclude}
        onPickSurvivor={workspace.pickSurvivor}
        onEdit={workspace.editSurvivor}
        disabled={busy}
      />

      <div className={styles.keepIn}>
        <div className={styles.keepInRow}>
          <span className={styles.fieldLabel}>Keep in</span>
          <span className={styles.keepInName} title={card.targetId}>
            {getDictionaryLabel(card.targetId)}
          </span>
          <span className={styles.tier}>{TIER_TAG[tierOf(card.targetId)]}</span>
          {card.targetId === card.suggestedTargetId && (
            <span className={styles.meta}>suggested</span>
          )}
          <button
            type="button"
            className="secondary"
            onClick={() => setChoosingHome((open) => !open)}
            aria-expanded={choosingHome}
            disabled={busy}
          >
            {choosingHome ? 'Done' : 'Change…'}
          </button>
        </div>
        {/* Enter on the picked row is left to the card: it consolidates. */}
        {choosingHome && (
          <DictionaryPicker
            targets={card.targets}
            family={group.family}
            selection={selection}
            value={card.targetId}
            onChange={workspace.pickTarget}
            disabled={busy}
          />
        )}
      </div>

      {card.problem && (
        <p className={styles.problem} role="alert">
          {card.problem}
        </p>
      )}

      <div className={styles.cardActions}>
        <button
          type="button"
          className="primary"
          onClick={onConsolidate}
          disabled={!card.canConsolidate}
        >
          Consolidate <kbd>⏎</kbd>
        </button>
        <button type="button" className="secondary" onClick={onSkip} disabled={busy}>
          Skip <kbd>S</kbd>
        </button>
        <button type="button" className="secondary" onClick={onToggleIntentional} disabled={busy}>
          {intentional ? 'Unmark' : 'Intentional'} <kbd>I</kbd>
        </button>
        <span className={styles.meta}>
          {left > 0
            ? `${left} unticked ${left === 1 ? 'copy stays' : 'copies stay'} where ${left === 1 ? 'it is' : 'they are'}, and what is left is marked intentional`
            : 'J / K move through the queue'}
        </span>
      </div>
    </article>
  );
}

export interface WorklistViewProps {
  workspace: CrossDictionaryWorkspace;
  snapshot: WorkspaceSnapshot;
  /** Whether the Dictionary tab is showing (`useVirtualScrollRange` remeasures on show). */
  isActive?: boolean;
  /** Cmd+L focuses the Worklist's text box while the workspace shows. */
  searchRef?: React.RefObject<HTMLInputElement>;
  /** Enter or the Consolidate button: commits the card and reports the outcome. */
  onConsolidate: () => void;
  /** I or the card's button: marks the card's group intentional, or unmarks it. */
  onToggleIntentional: () => void;
}

/**
 * The cross-dictionary workspace on its Worklist: the family switch on top, the queue of
 * duplicate groups on the left (virtualized), the card for the group under the cursor on the
 * right, where the group is consolidated. Every state but whether the "Keep in" picker is open
 * lives in the workspace module; this only renders it.
 */
export default function WorklistView({
  workspace,
  snapshot,
  isActive,
  searchRef,
  onConsolidate,
  onToggleIntentional,
}: WorklistViewProps): React.ReactElement {
  const { family, filter, query, queue, counts, cursor, current, skipped, card } = snapshot;

  const scroll = useVirtualScrollRange(queue.length, {
    itemHeight: QUEUE_ITEM_HEIGHT,
    isActive,
    resetKey: `${family}\t${filter}\t${query}`,
  });
  const scrollNode = useRef<HTMLDivElement | null>(null);
  const { scrollRefCallback } = scroll;
  const setScrollNode = useCallback(
    (node: HTMLDivElement | null) => {
      scrollNode.current = node;
      scrollRefCallback(node);
    },
    [scrollRefCallback]
  );

  // Keep the cursor's row in view as J/K move it.
  useEffect(() => {
    const node = scrollNode.current;
    if (!node || cursor < 0) return;
    const top = cursor * QUEUE_ITEM_HEIGHT;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (
      top + QUEUE_ITEM_HEIGHT > node.scrollTop + node.clientHeight &&
      node.clientHeight > 0
    ) {
      node.scrollTop = top + QUEUE_ITEM_HEIGHT - node.clientHeight;
    }
  }, [cursor]);

  const { startIndex, endIndex } = scroll.visibleRange;

  return (
    <div className={styles.workspace}>
      <div className={styles.familyBar}>
        <div className={styles.familySwitch} role="group" aria-label="Move family">
          {MOVE_FAMILIES.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={f === family}
              className={`${styles.familyButton} ${f === family ? styles.familyButtonOn : ''}`}
              onClick={() => workspace.setFamily(f)}
            >
              {FAMILY_LABELS[f]}
            </button>
          ))}
        </div>
        <span className={styles.hint}>
          <kbd>⌘[</kbd> <kbd>⌘]</kbd> switch · <kbd>⌘1</kbd>–<kbd>⌘6</kbd> leave for a dictionary
        </span>
      </div>

      <div className={styles.split}>
        <aside className={styles.queue} aria-label="Worklist">
          <div className={styles.queueTools}>
            <input
              ref={searchRef}
              type="search"
              className={styles.queueSearch}
              placeholder="Narrow the queue…"
              aria-label="Narrow the queue"
              value={query}
              onChange={(e) => workspace.setQuery(e.target.value)}
            />
            <div className={styles.filters} role="group" aria-label="Worklist filter">
              {WORKLIST_FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={f === filter}
                  className={`${styles.filterChip} ${f === filter ? styles.filterChipOn : ''}`}
                  onClick={() => workspace.setFilter(f)}
                >
                  {FILTER_LABELS[f]} ({counts[f]})
                </button>
              ))}
            </div>
            <div className={styles.queueMeta}>
              {queue.length === 0
                ? 'No duplicate groups here.'
                : `${cursor + 1} of ${queue.length}`}
            </div>
          </div>
          <div
            ref={setScrollNode}
            className={styles.queueScroll}
            onScroll={scroll.handleScroll}
            role="listbox"
            aria-label="Duplicate groups"
          >
            <div style={{ height: queue.length * QUEUE_ITEM_HEIGHT, position: 'relative' }}>
              {queue.slice(startIndex, endIndex).map((group, offset) => {
                const index = startIndex + offset;
                const on = index === cursor;
                return (
                  <button
                    key={group.key}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={`${styles.queueItem} ${on ? styles.queueItemOn : ''}`}
                    style={{ top: index * QUEUE_ITEM_HEIGHT, height: QUEUE_ITEM_HEIGHT }}
                    onClick={() => workspace.selectIndex(index)}
                  >
                    <span className={styles.queueText}>
                      <span className={styles.source}>{group.source}</span>
                      <span className={styles.gloss}>{workspace.gloss(group.source)}</span>
                    </span>
                    {skipped.has(group.key) && <span className={styles.skippedTag}>skipped</span>}
                    <span className={styles.copyCount}>×{group.copies.length}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        <section className={styles.cardPane}>
          {current && card ? (
            <GroupCard
              key={current.key}
              group={current}
              card={card}
              gloss={workspace.gloss(current.source)}
              skipped={skipped.has(current.key)}
              onSkip={workspace.skip}
              workspace={workspace}
              onConsolidate={onConsolidate}
              intentional={snapshot.currentIntentional}
              onToggleIntentional={onToggleIntentional}
            />
          ) : (
            <p className={styles.empty}>Nothing in this queue.</p>
          )}
        </section>
      </div>
    </div>
  );
}
