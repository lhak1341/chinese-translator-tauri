import React, { useCallback, useEffect, useRef } from 'react';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  entryCapabilities,
  showsSemanticType,
  tierOf,
  type MoveFamily,
} from '../../utils/dictionary/DictionaryIdClassifier';
import type {
  DuplicateCopy,
  DuplicateGroup,
  WorklistFilter,
} from '../../utils/dictionary/DuplicateGroups';
import { WORKLIST_FILTERS } from '../../utils/dictionary/DuplicateGroups';
import { TIER_TAG } from '../../utils/dictionary/DictionaryPickerModel';
import { SEMANTIC_TYPE_ABBREVIATIONS, type SemanticType } from '../../constants/SemanticTypes';
import {
  MOVE_FAMILIES,
  type CrossDictionaryWorkspace,
  type WorkspaceSnapshot,
} from './CrossDictionaryWorkspace';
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
};

function semanticLabel(type: string): string {
  return SEMANTIC_TYPE_ABBREVIATIONS[type as SemanticType] ?? type;
}

/**
 * What a copy carries, read-only. Fields its dictionary's kind shows (`entryCapabilities`) are
 * plain; a field stored but not shown there (a type on a phrase with VAR off) is muted rather
 * than dropped, because the Worklist compares every stored field and a group must never sit
 * under *Differs* with copies that look the same.
 */
function CopyMetadata({ copy }: { copy: DuplicateCopy }): React.ReactElement {
  const { dictionaryId, fields } = copy;
  const capabilities = entryCapabilities(dictionaryId);
  const chips: { label: string; hidden: boolean }[] = [];
  if (capabilities.variableFlag === 'toggle') {
    chips.push({ label: fields.allowAsPatternVariable ? 'VAR' : 'no VAR', hidden: false });
  }
  if (fields.semanticType) {
    chips.push({
      label: semanticLabel(fields.semanticType),
      hidden: !showsSemanticType(dictionaryId, fields.allowAsPatternVariable),
    });
  }
  for (const [name, types] of Object.entries(fields.allowedVariableTypes)) {
    if (types.length > 0) {
      chips.push({
        label: `${name}: ${types.map(semanticLabel).join(', ')}`,
        hidden: !capabilities.variableTypes,
      });
    }
  }
  return (
    <span className={styles.metadata}>
      {chips.map(({ label, hidden }) => (
        <span
          key={label}
          className={`${styles.metaChip} ${hidden ? styles.metaChipHidden : ''}`}
          title={hidden ? 'Saved, but not read in this dictionary' : undefined}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

function GroupCard({
  group,
  gloss,
  skipped,
  onSkip,
}: {
  group: DuplicateGroup;
  gloss: string;
  skipped: boolean;
  onSkip: () => void;
}): React.ReactElement {
  const translations = new Set(group.copies.map((copy) => copy.fields.translation)).size;
  return (
    <article className={styles.card} aria-label={`Duplicate group ${group.source}`}>
      <div className={styles.cardHead}>
        <span className={styles.cardSource}>{group.source}</span>
        <span className={styles.cardGloss}>{gloss}</span>
      </div>
      <div className={styles.meta}>
        {group.copies.length} copies · {translations}{' '}
        {translations === 1 ? 'translation' : 'distinct translations'}
        {skipped && ' · skipped'}
      </div>
      <div className={styles.copies} role="list">
        {group.copies.map((copy) => (
          <div key={copy.dictionaryId} className={styles.copy} role="listitem">
            <span className={styles.dictionary} title={copy.dictionaryId}>
              <span className={styles.dictionaryName}>{getDictionaryLabel(copy.dictionaryId)}</span>
              <span className={styles.tier}>{TIER_TAG[tierOf(copy.dictionaryId)]}</span>
              {!copy.active && <span className={styles.inactiveMark}>inactive</span>}
            </span>
            <span className={styles.translation}>{copy.fields.translation}</span>
            <CopyMetadata copy={copy} />
          </div>
        ))}
      </div>
      <div className={styles.cardActions}>
        <button type="button" className="secondary" onClick={onSkip}>
          Skip <kbd>S</kbd>
        </button>
        <span className={styles.meta}>J / K move through the queue</span>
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
}

/**
 * The cross-dictionary workspace on its Worklist: the family switch on top, the queue of
 * duplicate groups on the left (virtualized), the card for the group under the cursor on the
 * right. Read-only. Every state lives in the workspace module; this only renders it.
 */
export default function WorklistView({
  workspace,
  snapshot,
  isActive,
  searchRef,
}: WorklistViewProps): React.ReactElement {
  const { family, filter, query, queue, counts, cursor, current, skipped } = snapshot;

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
          {current ? (
            <GroupCard
              group={current}
              gloss={workspace.gloss(current.source)}
              skipped={skipped.has(current.key)}
              onSkip={workspace.skip}
            />
          ) : (
            <p className={styles.empty}>Nothing in this queue.</p>
          )}
        </section>
      </div>
    </div>
  );
}
