import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Check, X } from 'lucide-react';
import { Table } from '@lhak/style/react';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';
import { useThrottledValue } from '../../hooks/useThrottledValue';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import { entryRefKey } from '../../utils/dictionary/DictionaryEdit';
import {
  FAMILY_FILTERS,
  NO_BASKET_FILTERS,
  type SearchGroup,
} from '../../utils/dictionary/BasketSearch';
import type { FamilyCopy } from '../../utils/dictionary/FamilyIndex';
import { toggled } from '../../utils/ui/toggled';
import { SearchFilterHeader, FilterPanel, FilterDimensionRow } from '../SearchFilterHeader';
import { FilterChipButton, ITEM_HEIGHT, RowShell } from './TableBuildingBlocks';
import { EntryFilterRows } from './EntryFilterRows';
import { VirtualTableBody } from './VirtualTableBody';
import { CopyMetadata, DictionaryName } from './SurvivorCard';
import DictionaryPicker from './DictionaryPicker';
import GatherPane from './GatherPane';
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
  | { kind: 'copy'; group: SearchGroup; groupIndex: number; copy: FamilyCopy };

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

export interface BasketViewProps {
  workspace: CrossDictionaryWorkspace;
  snapshot: WorkspaceSnapshot;
  /** Whether the Dictionary tab is showing (`useVirtualScrollRange` remeasures on show). */
  isActive?: boolean;
  /** Cmd+L focuses the Basket's search while it shows. */
  searchRef?: React.RefObject<HTMLInputElement>;
  /** Gather (the button or Cmd+Enter in a field): commits and reports the outcome. */
  onGather: () => void;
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
  onGather,
}: BasketViewProps): React.ReactElement {
  const { family, basket } = snapshot;
  const { results, cursor, filters, dictionaryCounts, entries, targetId, gather } = basket;

  // T opens the picker with its field focused; Escape there closes it.
  const pickerInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (basket.choosingTarget) pickerInput.current?.focus();
  }, [basket.choosingTarget]);
  const selection = useMemo(() => entries.map((entry) => entry.ref), [entries]);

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

  // Keep the cursor's group head in view as J/K move it. Keyed on where that head sits, not on
  // the rows: with a target the results are refiltered on every publish (a new array), so a
  // click that adds a copy scrolled back to a cursor the user had scrolled away from.
  const cursorTop = cursor < 0 ? -1 : (headRow[cursor] ?? 0) * ITEM_HEIGHT;
  useEffect(() => {
    const node = resultsNode.current;
    if (!node || cursorTop < 0) return;
    if (cursorTop < node.scrollTop) node.scrollTop = cursorTop;
    else if (
      cursorTop + ITEM_HEIGHT > node.scrollTop + node.clientHeight &&
      node.clientHeight > 0
    ) {
      node.scrollTop = cursorTop + ITEM_HEIGHT - node.clientHeight;
    }
  }, [cursorTop]);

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
    basket.notInTarget ||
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
      const all = group.copies.every(
        (copy) =>
          copy.dictionaryId === targetId ||
          workspace.isInBasket({ dictionaryId: copy.dictionaryId, key: group.source })
      );
      const inTarget = workspace.holdsInTarget(group.source);
      return (
        <RowShell index={index} isSelected={on} className={styles.resultGroup}>
          <span className={styles.queueText} onClick={() => workspace.selectResult(row.groupIndex)}>
            <span className={styles.resultSource}>{group.source}</span>
            <span className={styles.gloss}>{workspace.gloss(group.source)}</span>
          </span>
          {group.copies.length > 1 && (
            <span className={styles.dupBadge}>×{group.copies.length} dictionaries</span>
          )}
          {inTarget && (
            <span className={styles.inTargetTag} title="The target already holds this source">
              in target
            </span>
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
    // A copy living in the target cannot be gathered onto itself.
    const isTarget = copy.dictionaryId === targetId;
    return (
      <RowShell index={index} isSelected={on} className={styles.resultCopy}>
        <button
          type="button"
          className={styles.addButton}
          onClick={() => (added ? workspace.removeFromBasket(ref) : workspace.addCopy(ref))}
          aria-pressed={added}
          aria-label={`${added ? 'Remove' : 'Add'} ${group.source} from ${label}`}
          title={
            isTarget && !added
              ? 'This copy lives in the target'
              : added
                ? 'In the basket: click to remove'
                : 'Add this copy'
          }
          disabled={isTarget && !added}
        >
          {added ? <Check size={14} /> : <Plus size={14} />}
        </button>
        <DictionaryName id={copy.dictionaryId} />
        {isTarget && <span className={styles.inTargetTag}>target</span>}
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
          {targetId !== null && (
            <FilterDimensionRow label="Target:">
              <FilterChipButton
                active={basket.notInTarget}
                activeColor="var(--lk-accent)"
                label="Not in target"
                onClick={() => workspace.setNotInTarget(!basket.notInTarget)}
              />
            </FilterDimensionRow>
          )}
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
            onClear={
              hasActiveFilter
                ? () => {
                    setFilters(NO_BASKET_FILTERS);
                    workspace.setNotInTarget(false);
                  }
                : undefined
            }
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
          <span className={styles.targetLabel}>
            {targetId === null ? (
              'No target'
            ) : (
              <>
                into <DictionaryName id={targetId} />
                {gather?.pending && (
                  <span className={styles.inTargetTag} title="Created, inactive, when you gather">
                    new
                  </span>
                )}
              </>
            )}
          </span>
          <button
            type="button"
            className="secondary"
            onClick={() => workspace.setChoosingTarget(!basket.choosingTarget)}
            aria-expanded={basket.choosingTarget}
          >
            {basket.choosingTarget ? 'Done' : targetId === null ? 'Choose target…' : 'Change…'}{' '}
            <kbd>T</kbd>
          </button>
        </div>
        {basket.choosingTarget && (
          <div
            className={styles.targetPicker}
            onKeyDown={(e) => {
              // Escape, or Enter on the row already picked (the picker leaves that one to us),
              // closes the picker.
              if (e.defaultPrevented || (e.key !== 'Escape' && e.key !== 'Enter')) return;
              e.preventDefault();
              workspace.setChoosingTarget(false);
            }}
          >
            <DictionaryPicker
              targets={basket.targets}
              family={family}
              selection={selection}
              value={targetId ?? ''}
              onChange={workspace.pickBasketTarget}
              onCreate={workspace.pickNewBasketTarget}
              inputRef={pickerInput}
            />
          </div>
        )}
        {gather ? (
          <GatherPane
            workspace={workspace}
            gather={gather}
            isActive={isActive}
            onGather={onGather}
          />
        ) : entries.length === 0 ? (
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
