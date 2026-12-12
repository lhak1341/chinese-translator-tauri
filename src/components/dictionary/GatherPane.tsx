import React, { useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { Table } from '@lhak/style/react';
import { useVirtualScrollRange } from '../../hooks/useVirtualScrollRange';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import { tierOf } from '../../utils/dictionary/DictionaryIdClassifier';
import { TIER_TAG } from '../../utils/dictionary/DictionaryPickerModel';
import { entryRefKey } from '../../utils/dictionary/DictionaryEdit';
import { ITEM_HEIGHT, RowShell } from './TableBuildingBlocks';
import { VirtualTableBody } from './VirtualTableBody';
import SurvivorCard, { DictionaryName } from './SurvivorCard';
import ImpactLine from './ImpactLine';
import type {
  BasketEntry,
  ConflictStatus,
  CrossDictionaryWorkspace,
  GatherConflict,
  GatherView,
} from './CrossDictionaryWorkspace';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

/** Rows a section shows before it scrolls. */
const SECTION_ROWS = 6;

const STATUS_CLASS: Record<ConflictStatus, string | undefined> = {
  open: styles.statusOpen,
  resolved: styles.statusResolved,
  merged: styles.statusMerged,
};

const STATUS_LABELS: Record<ConflictStatus, string> = {
  open: 'open',
  resolved: 'resolved',
  merged: 'identical, merged',
};

/** One section's list, virtualized: its length is the user's basket or the target's size. */
function SectionList<T>({
  label,
  items,
  getKey,
  renderRow,
  isActive,
  resetKey,
}: {
  label: string;
  items: readonly T[];
  getKey: (item: T) => string;
  renderRow: (item: T, index: number) => React.ReactNode;
  isActive?: boolean;
  resetKey: string;
}): React.ReactElement {
  const scroll = useVirtualScrollRange(items.length, {
    itemHeight: ITEM_HEIGHT,
    isActive,
    resetKey,
  });
  return (
    <Table
      aria-label={label}
      rowCount={items.length}
      className={styles.sectionTable}
      style={{ height: Math.min(items.length, SECTION_ROWS) * ITEM_HEIGHT }}
    >
      <VirtualTableBody scroll={scroll} items={items} getKey={getKey} renderRow={renderRow} />
    </Table>
  );
}

export interface GatherPaneProps {
  workspace: CrossDictionaryWorkspace;
  gather: GatherView;
  /** The snapshot's gloss. */
  gloss: (source: string) => string;
  isActive?: boolean;
  /** Gather (the button or Cmd+Enter): commits and reports the outcome. */
  onGather: () => void;
}

/**
 * The Basket's right pane once a target is chosen: the target's end state (GLOSSARY.md
 * "Gather"). *Conflicts* lists every source the gather collides on, each resolved on the same
 * survivor card the Worklist uses; *Incoming* is the rest of the basket; *Already in target*
 * (folded) is what the target holds that the search matches. Gather stays unavailable while a
 * conflict is open. Every value comes from the workspace module; only the fold is local.
 */
export default function GatherPane({
  workspace,
  gather,
  gloss,
  isActive,
  onGather,
}: GatherPaneProps): React.ReactElement {
  const [showInTarget, setShowInTarget] = useState(false);
  const { targetId, conflicts, merged, open, incoming, inTarget, card, problem } = gather;
  const busy = gather.gathering;

  const renderConflict = (conflict: GatherConflict, index: number): React.ReactNode => (
    <RowShell
      index={index}
      isSelected={card?.source === conflict.source}
      className={styles.basketRow}
    >
      <button
        type="button"
        className={styles.conflictButton}
        onClick={() =>
          workspace.openConflict(card?.source === conflict.source ? null : conflict.source)
        }
        aria-expanded={card?.source === conflict.source}
      >
        <span className={styles.resultSource}>{conflict.source}</span>
        <span className={styles.gloss}>{gloss(conflict.source)}</span>
      </button>
      <span className={styles.copyCount}>×{conflict.copies.length}</span>
      <span className={`${styles.conflictStatus} ${STATUS_CLASS[conflict.status] ?? ''}`}>
        {STATUS_LABELS[conflict.status]}
      </span>
    </RowShell>
  );

  const renderIncoming = (entry: BasketEntry, index: number): React.ReactNode => (
    <RowShell index={index} className={styles.basketRow}>
      <span className={styles.queueText}>
        <span className={styles.resultSource}>{entry.ref.key}</span>
        <span className={styles.gloss}>{gloss(entry.ref.key)}</span>
      </span>
      <DictionaryName id={entry.ref.dictionaryId} />
      <span className={styles.translation}>{entry.fields.translation}</span>
      <button
        type="button"
        className={styles.addButton}
        onClick={() => workspace.removeFromBasket(entry.ref)}
        aria-label={`Remove ${entry.ref.key} (${getDictionaryLabel(entry.ref.dictionaryId)}) from the basket`}
        title="Remove from the basket"
        disabled={busy}
      >
        <X size={14} />
      </button>
    </RowShell>
  );

  const renderInTarget = (entry: BasketEntry, index: number): React.ReactNode => (
    <RowShell index={index} className={styles.basketRow}>
      <span className={styles.queueText}>
        <span className={styles.resultSource}>{entry.ref.key}</span>
        <span className={styles.gloss}>{gloss(entry.ref.key)}</span>
      </span>
      <span className={styles.translation}>{entry.fields.translation}</span>
    </RowShell>
  );

  return (
    <div
      className={styles.gather}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.defaultPrevented) return;
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (!(e.target instanceof HTMLInputElement)) return;
        // In a field the window's hotkeys stand down: Cmd+Enter gathers, Enter accepts the card.
        e.preventDefault();
        if (e.metaKey || e.ctrlKey) {
          if (gather.canGather) onGather();
        } else if (card) {
          workspace.acceptConflict();
        }
      }}
    >
      <section className={styles.gatherSection} aria-label="Conflicts">
        <div className={styles.sectionHead}>
          Conflicts <span className={styles.basketCount}>{conflicts.length}</span>
          {merged > 0 && <span className={styles.meta}>{merged} identical, merged</span>}
          {open > 0 && <span className={styles.openCount}>{open} open</span>}
        </div>
        {conflicts.length === 0 ? (
          <p className={styles.sectionEmpty}>Nothing collides.</p>
        ) : (
          <SectionList
            label="Conflicts"
            items={conflicts}
            getKey={(conflict) => conflict.source}
            renderRow={renderConflict}
            isActive={isActive}
            resetKey={targetId}
          />
        )}
      </section>

      {card && (
        <article className={styles.conflictCard} aria-label={`Conflict ${card.source}`}>
          <div className={styles.cardHead}>
            <span className={styles.cardSource}>{card.source}</span>
            <span className={styles.cardGloss}>{gloss(card.source)}</span>
            <button
              type="button"
              className={styles.addButton}
              onClick={() => workspace.openConflict(null)}
              aria-label="Close the conflict"
            >
              <X size={14} />
            </button>
          </div>
          <SurvivorCard
            source={card.source}
            copies={card.copies}
            survivorId={card.survivorId}
            targetId={targetId}
            fields={card.fields}
            differs={card.differs}
            onToggleInclude={workspace.toggleInclude}
            onPickSurvivor={workspace.pickSurvivor}
            onEdit={workspace.editSurvivor}
            disabled={busy}
          />
          <div className={styles.cardActions}>
            <button
              type="button"
              className="primary"
              onClick={workspace.acceptConflict}
              disabled={busy}
            >
              Accept <kbd>⏎</kbd>
            </button>
            <span className={styles.meta}>
              {card.survivorId === targetId
                ? `Keeps ${getDictionaryLabel(targetId)}'s own entry; the incoming copies are deleted`
                : 'The survivor is written to the target; the ticked copies are deleted'}
            </span>
          </div>
        </article>
      )}

      <section className={styles.gatherSection} aria-label="Incoming">
        <div className={styles.sectionHead}>
          Incoming <span className={styles.basketCount}>{incoming.length}</span>
        </div>
        {incoming.length === 0 ? (
          <p className={styles.sectionEmpty}>Add entries from any search.</p>
        ) : (
          <SectionList
            label="Incoming"
            items={incoming}
            getKey={(entry) => entryRefKey(entry.ref)}
            renderRow={renderIncoming}
            isActive={isActive}
            resetKey={targetId}
          />
        )}
      </section>

      <section className={styles.gatherSection} aria-label="Already in target">
        <button
          type="button"
          className={styles.foldButton}
          onClick={() => setShowInTarget((shown) => !shown)}
          aria-expanded={showInTarget}
        >
          {showInTarget ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Already in target <span className={styles.basketCount}>{inTarget.length}</span>
          <span className={styles.meta}>matching the search</span>
        </button>
        {showInTarget && inTarget.length === 0 && (
          <p className={styles.sectionEmpty}>The target holds none of the sources found.</p>
        )}
        {showInTarget && inTarget.length > 0 && (
          <SectionList
            label="Already in target"
            items={inTarget}
            getKey={(entry) => entry.ref.key}
            renderRow={renderInTarget}
            isActive={isActive}
            resetKey={targetId}
          />
        )}
      </section>

      {problem && (
        <p className={styles.problem} role="alert">
          {problem}
        </p>
      )}

      <ImpactLine
        impact={gather.impact}
        targetId={gather.targetId}
        onKeepChange={workspace.setGatherKeepReading}
      />

      <div className={styles.gatherBar}>
        <button type="button" className="primary" onClick={onGather} disabled={!gather.canGather}>
          {busy ? 'Gathering…' : 'Gather'} <kbd>⌘⏎</kbd>
        </button>
        <span className={styles.meta}>
          {open > 0
            ? `Resolve ${open} open ${open === 1 ? 'conflict' : 'conflicts'} first`
            : gather.pending
              ? `Creates ${getDictionaryLabel(targetId)} (${TIER_TAG[tierOf(targetId)]}, inactive), then gathers into it, one undo; the dictionary stays after an undo`
              : `Into ${getDictionaryLabel(targetId)} (${TIER_TAG[tierOf(targetId)]}), one undo`}
        </span>
      </div>
    </div>
  );
}
