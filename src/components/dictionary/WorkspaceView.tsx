import React from 'react';
import type { MoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import {
  MOVE_FAMILIES,
  type CrossDictionaryWorkspace,
  type WorkspaceMode,
  type WorkspaceSnapshot,
} from './CrossDictionaryWorkspace';
import WorklistView from './WorklistView';
import BasketView from './BasketView';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

const FAMILY_LABELS: Record<MoveFamily, string> = {
  lexical: 'Names & phrases',
  patterns: 'Patterns',
};

const MODE_LABELS: Record<WorkspaceMode, string> = {
  worklist: 'Worklist',
  basket: 'Basket',
};

const MODES: readonly WorkspaceMode[] = ['worklist', 'basket'];

export interface WorkspaceViewProps {
  workspace: CrossDictionaryWorkspace;
  snapshot: WorkspaceSnapshot;
  isActive?: boolean;
  /** Cmd+L: the shown mode's search box. */
  searchRef?: React.RefObject<HTMLInputElement>;
  onConsolidate: () => void;
  onToggleIntentional: () => void;
  onGather: () => void;
}

/**
 * The cross-dictionary workspace's frame: the family switch (each family with its basket's
 * size, "Names & phrases · 34") and the mode switch (Tab) on top, then the mode's own view.
 */
export default function WorkspaceView({
  workspace,
  snapshot,
  isActive,
  searchRef,
  onConsolidate,
  onToggleIntentional,
  onGather,
}: WorkspaceViewProps): React.ReactElement {
  const { family, mode, basketCounts } = snapshot;
  return (
    <div className={styles.workspace}>
      <div className={styles.familyBar}>
        <div className={styles.familySwitch} role="group" aria-label="Workspace mode">
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === mode}
              className={`${styles.familyButton} ${m === mode ? styles.familyButtonOn : ''}`}
              onClick={() => workspace.setMode(m)}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>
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
              {basketCounts[f] > 0 && ` · ${basketCounts[f]}`}
            </button>
          ))}
        </div>
        <span className={styles.hint}>
          <kbd>Tab</kbd> Worklist / Basket · <kbd>⌘[</kbd> <kbd>⌘]</kbd> family · <kbd>⌘1</kbd>–
          <kbd>⌘6</kbd> leave for a dictionary
        </span>
      </div>

      {mode === 'worklist' ? (
        <WorklistView
          workspace={workspace}
          snapshot={snapshot}
          isActive={isActive}
          searchRef={searchRef}
          onConsolidate={onConsolidate}
          onToggleIntentional={onToggleIntentional}
        />
      ) : (
        <BasketView
          workspace={workspace}
          snapshot={snapshot}
          isActive={isActive}
          searchRef={searchRef}
          onGather={onGather}
        />
      )}
    </div>
  );
}
