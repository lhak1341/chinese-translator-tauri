import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Check, X } from 'lucide-react';
import { Table } from '@lhak/style/react';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';
import { useThrottledValue } from '../../hooks/useThrottledValue';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import { tierOf } from '../../utils/dictionary/DictionaryIdClassifier';
import { TIER_TAG } from '../../utils/dictionary/DictionaryPickerModel';
import { entryRefKey } from '../../utils/dictionary/DictionaryEdit';
import {
  FAMILY_FILTERS,
  NO_BASKET_FILTERS,
  type SearchCopy,
  type SearchGroup,
} from '../../utils/dictionary/BasketSearch';
import { toggled } from '../../utils/ui/toggled';
import { SearchFilterHeader, FilterPanel, FilterDimensionRow } from '../SearchFilterHeader';
import { FilterChipButton, ITEM_HEIGHT, RowShell } from './TableBuildingBlocks';
import { EntryFilterRows } from './EntryFilterRows';
import { VirtualTableBody } from './VirtualTableBody';
import { CopyMetadata } from './SurvivorCard';
import type {
  BasketEntry,
  CrossDictionaryWorkspace,
  WorkspaceSnapshot,
} from './CrossDictionaryWorkspace';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

/** The search's debounce, the Dictionary tab's own (`useDictionaryEntryFilter`). */
const SEARCH_DEBOUNCE_MS = 150;

/** A result group as rows: its head, then one row per copy, each at `ITEM_HEIGHT`, so the
 * uncapped list virtualizes through `VirtualTableBody`. */
type ResultRow =
  | { kind: 'group'; group: SearchGroup; groupIndex: number }
  | { kind: 'copy'; group: SearchGroup; groupIndex: number; copy: SearchCopy };

function resultRows(groups: readonly SearchGroup[]): { rows: ResultRow[]; headRow: number[] } {
  const rows: ResultRow[] = [];
  const headRow: number[] = [];
  groups.forEach((group, groupIndex) => {
    headRow.push(rows.length);
    rows.push({ kind: 'group', group, groupIndex });
    for (const copy of group.copies) rows.push({ kind: 'copy', group, groupIndex, copy });
  });
  return { rows, headRow };
}

function rowKey(row: ResultRow): string {
  return row.kind === 'group' ? row.group.key : row.group.key + '\t' + row.copy.dictionaryId;
}

function DictionaryName({ id }: { id: string }): React.ReactElement {
  return (
    <span className={styles.dictionary} title={id}>
      <span className={styles.dictionaryName}>{getDictionaryLabel(id)}</span>
      <span className={styles.tier}>{TIER_TAG[tierOf(id)]}</span>
    </span>
  );
}

export interface BasketViewProps {
  workspace: CrossDictionaryWorkspace;
  snapshot: WorkspaceSnapshot;
  /** Whether the Dictionary tab is showing (`useVirtualScrollRange` remeasures on show). */
  isActive?: boolean;
  /** Cmd+L focuses the Basket's search while it shows. */
  searchRef?: React.RefObject<HTMLInputElement>;
}

/**
 * The cross-dictionary workspace on its Basket (GLOSSARY.md "Basket"): the live search over the
 * family on the left, its results grouped by source with every copy (virtualized, uncapped),
 * and the family's basket on the right. Every state but the search box's text (debounced into
 * the workspace) and whether the filter panel is open lives in the workspace module.
 */
export default function BasketView({
  workspace,
  snapshot,
  isActive,
  searchRef,
}: BasketViewProps): React.ReactElement {
  const { family, basket } = snapshot;
  const { results, cursor, filters, dictionaryCounts, entries } = basket;

  // The box's text, debounced into the workspace's query. It starts from the workspace's, so
  // the query survives a trip to the Worklist (this view unmounts there).
  const [text, setText] = useState(basket.query);
  const debounced = useThrottledValue(text, SEARCH_DEBOUNCE_MS);
  useEffect(() => {
    workspace.setSearchQuery(debounced);
  }, [workspace, debounced]);
  const [filterOpen, setFilterOpen] = useState(false);

  const { rows, headRow } = useMemo(() => resultRows(results), [results]);
  const scroll = useVirtualScrollRange(rows.length, {
    itemHeight: ITEM_HEIGHT,
    isActive,
    resetKey: `${family}\t${basket.query}`,
  });
  const resultsNode = useRef<HTMLDivElement | null>(null);

  // Keep the cursor's group head in view as J/K move it.
  useEffect(() => {
    const node = resultsNode.current;
    if (!node || cursor < 0) return;
    const top = headRow[cursor] * ITEM_HEIGHT;
    if (top < node.scrollTop) node.scrollTop = top;
    else if (top + ITEM_HEIGHT > node.scrollTop + node.clientHeight && node.clientHeight > 0) {
      node.scrollTop = top + ITEM_HEIGHT - node.clientHeight;
    }
  }, [cursor, headRow]);

  const basketScroll = useVirtualScrollRange(entries.length, {
    itemHeight: ITEM_HEIGHT,
    isActive,
    resetKey: family,
  });

  // ↓ in the search box moves into the results, where J/K and A take over. The query is
  // applied at once, so the cursor lands on what was typed, not on the debounce's last value.
  const onSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'ArrowDown' || !(e.target instanceof HTMLInputElement)) return;
      e.preventDefault();
      workspace.setSearchQuery(text);
      resultsNode.current?.focus();
    },
    [workspace, text]
  );

  const setFilters = workspace.setBasketFilters;
  const hasActiveFilter =
    filters.dictionaries.size > 0 ||
    filters.activity !== 'all' ||
    filters.semanticTypes.size > 0 ||
    filters.variable !== 'all' ||
    filters.patternTypes.size > 0;
  // A chip for every dictionary something matches in, and for any chip that is on.
  const chips = [...dictionaryCounts].filter(
    ([id, count]) => count > 0 || filters.dictionaries.has(id)
  );

  const renderResult = (row: ResultRow, index: number): React.ReactNode => {
    const on = row.groupIndex === cursor;
    if (row.kind === 'group') {
      const { group } = row;
      const all = group.copies.every((copy) =>
        workspace.isInBasket({ dictionaryId: copy.dictionaryId, key: group.source })
      );
      return (
        <RowShell index={index} isSelected={on} className={styles.resultGroup}>
          <span className={styles.queueText} onClick={() => workspace.selectResult(row.groupIndex)}>
            <span className={styles.resultSource}>{group.source}</span>
            <span className={styles.gloss}>{workspace.gloss(group.source)}</span>
          </span>
          {group.copies.length > 1 && (
            <span className={styles.dupBadge}>×{group.copies.length} dictionaries</span>
          )}
          <button
            type="button"
            className={styles.addButton}
            disabled={all}
            onClick={() => workspace.addGroup(group)}
            aria-label={`Add every copy of ${group.source}`}
            title={all ? 'Every copy is in the basket' : 'Add every copy (A)'}
          >
            {all ? <Check size={14} /> : <Plus size={14} />} all
          </button>
        </RowShell>
      );
    }
    const { group, copy } = row;
    const ref = { dictionaryId: copy.dictionaryId, key: group.source };
    const label = getDictionaryLabel(copy.dictionaryId);
    const added = workspace.isInBasket(ref);
    return (
      <RowShell index={index} isSelected={on} className={styles.resultCopy}>
        <button
          type="button"
          className={styles.addButton}
          onClick={() => (added ? workspace.removeFromBasket(ref) : workspace.addCopy(ref))}
          aria-pressed={added}
          aria-label={`${added ? 'Remove' : 'Add'} ${group.source} from ${label}`}
          title={added ? 'In the basket: click to remove' : 'Add this copy'}
        >
          {added ? <Check size={14} /> : <Plus size={14} />}
        </button>
        <DictionaryName id={copy.dictionaryId} />
        {!copy.active && <span className={styles.inactiveMark}>inactive</span>}
        <span className={styles.translation}>{copy.fields.translation}</span>
        <CopyMetadata copy={copy} />
      </RowShell>
    );
  };

  const renderEntry = (entry: BasketEntry, index: number): React.ReactNode => {
    const { ref, fields } = entry;
    return (
      <RowShell index={index} className={styles.basketRow}>
        <span className={styles.queueText}>
          <span className={styles.resultSource}>{ref.key}</span>
          <span className={styles.gloss}>{workspace.gloss(ref.key)}</span>
        </span>
        <DictionaryName id={ref.dictionaryId} />
        <span className={styles.translation}>{fields.translation}</span>
        <button
          type="button"
          className={styles.addButton}
          onClick={() => workspace.removeFromBasket(ref)}
          aria-label={`Remove ${ref.key} (${getDictionaryLabel(ref.dictionaryId)}) from the basket`}
          title="Remove from the basket"
        >
          <X size={14} />
        </button>
      </RowShell>
    );
  };

  return (
    <div className={styles.split}>
      <section className={styles.resultsPane} aria-label="Search" onKeyDown={onSearchKeyDown}>
        <SearchFilterHeader
          searchValue={text}
          onSearchChange={setText}
          searchPlaceholder="Search every dictionary: source or translation…"
          searchAriaLabel="Search every dictionary"
          searchRef={searchRef}
          showFilterButton
          filterOpen={filterOpen}
          filterActive={hasActiveFilter}
          onToggleFilter={() => setFilterOpen((open) => !open)}
          filterButtonLabel="Filter results"
        />
        <FilterPanel open={filterOpen}>
          <FilterDimensionRow label="Dictionary:">
            <span className={styles.chipWrap}>
              {chips.map(([id, count]) => (
                <FilterChipButton
                  key={id}
                  active={filters.dictionaries.has(id)}
                  activeColor="var(--lk-accent)"
                  label={`${getDictionaryLabel(id)} ${count}`}
                  onClick={() => setFilters({ dictionaries: toggled(filters.dictionaries, id) })}
                />
              ))}
            </span>
          </FilterDimensionRow>
          <FilterDimensionRow label="Read:">
            {(['all', 'active', 'inactive'] as const).map((opt) => (
              <FilterChipButton
                key={opt}
                active={filters.activity === opt}
                activeColor="var(--lk-accent)"
                label={opt === 'all' ? 'All' : opt === 'active' ? 'Active' : 'Inactive'}
                onClick={() => setFilters({ activity: opt })}
              />
            ))}
          </FilterDimensionRow>
          <EntryFilterRows
            show={FAMILY_FILTERS[family]}
            patternTypes={filters.patternTypes}
            variable={filters.variable}
            semanticTypes={filters.semanticTypes}
            onTogglePatternType={(type) =>
              setFilters({ patternTypes: toggled(filters.patternTypes, type) })
            }
            onSetVariable={(variable) => setFilters({ variable })}
            onToggleSemanticType={(type) =>
              setFilters({ semanticTypes: toggled(filters.semanticTypes, type) })
            }
            onClear={hasActiveFilter ? () => setFilters(NO_BASKET_FILTERS) : undefined}
          />
        </FilterPanel>
        <div className={styles.resultsMeta}>
          {results.length === 0
            ? 'Nothing matches.'
            : `${results.length} ${results.length === 1 ? 'source' : 'sources'} · J / K move · A adds the group · Shift+A its first copy`}
        </div>
        <Table aria-label="Search results" rowCount={rows.length} className={styles.resultTable}>
          <VirtualTableBody
            scroll={scroll}
            items={rows}
            getKey={rowKey}
            renderRow={renderResult}
            ref={resultsNode}
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                workspace.moveResultCursor(e.key === 'ArrowDown' ? 1 : -1);
              }
            }}
          />
        </Table>
      </section>

      <aside className={styles.basketPane} aria-label="Basket">
        <div className={styles.basketHead}>
          Basket <span className={styles.basketCount}>{entries.length}</span>
        </div>
        {entries.length === 0 ? (
          <p className={styles.empty}>
            Add entries from any search. They stay here while you search again.
          </p>
        ) : (
          <Table
            aria-label="Basket entries"
            rowCount={entries.length}
            className={styles.resultTable}
          >
            <VirtualTableBody
              scroll={basketScroll}
              items={entries}
              getKey={(entry) => entryRefKey(entry.ref)}
              renderRow={renderEntry}
            />
          </Table>
        )}
      </aside>
    </div>
  );
}
