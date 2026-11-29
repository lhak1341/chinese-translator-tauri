import { useState, useRef, useCallback } from 'react';
import toast from '../../utils/toast';
import { invert } from '../../utils/dictionary/DictionaryEdit';
import type { DictionaryEdit } from '../../utils/dictionary/DictionaryEdit';
import type { EditCommitter, CommitResult } from './EditCommitter';
import { describeReplayFailure } from './CommitFeedback';

const MAX_HISTORY = 100;

/**
 * What undoing and redoing one entry also does, outside the dictionaries: a partial
 * consolidation's intentional mark is removed by its undo and written again by its redo. Each
 * runs inside the replay's commit turn, after it succeeded, and must not throw.
 */
export interface HistoryEffects {
  undone: () => void;
  redone: () => void;
}

interface HistoryEntry {
  edit: DictionaryEdit;
  effects?: HistoryEffects;
}

export interface DictionaryHistoryAPI {
  /** Records a committed edit, with what replaying it also does; a new edit drops anything
   * that could still be redone. */
  record: (edit: DictionaryEdit, effects?: HistoryEffects) => void;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
  /** Forgets every edit — after something outside history rewrote or renamed dictionaries. */
  clear: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

function reportFailure(action: 'undo' | 'redo', result: CommitResult): void {
  const feedback = describeReplayFailure(action, result);
  if (feedback) toast[feedback.level](feedback.message);
}

/**
 * Dictionary undo/redo: a list of committed Dictionary Edits and a cursor. Undo commits the
 * inverse of the edit at the cursor, redo the edit after it — both through the same
 * `EditCommitter` queue as every other edit, which refuses one whose keys changed since.
 *
 * The list and cursor live in a ref, not state, so the edit an undo picks and the cursor move
 * after it both happen inside its turn in the queue — a queued edit never records itself
 * between them. `version` only makes `canUndo`/`canRedo` re-render.
 */
export function useDictionaryHistory(committer: EditCommitter): DictionaryHistoryAPI {
  const historyRef = useRef<{ edits: HistoryEntry[]; cursor: number }>({
    edits: [],
    cursor: -1,
  });
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const record = useCallback(
    (edit: DictionaryEdit, effects?: HistoryEffects): void => {
      const h = historyRef.current;
      const edits = h.edits.slice(0, h.cursor + 1);
      edits.push({ edit, effects });
      if (edits.length > MAX_HISTORY) edits.shift();
      historyRef.current = { edits, cursor: edits.length - 1 };
      bump();
    },
    [bump]
  );

  const clear = useCallback((): void => {
    historyRef.current = { edits: [], cursor: -1 };
    bump();
  }, [bump]);

  const undo = useCallback(async (): Promise<boolean> => {
    const result = await committer.commit(
      () => {
        const { edits, cursor } = historyRef.current;
        return cursor >= 0 ? invert(edits[cursor].edit) : { invalid: 'Nothing to undo' };
      },
      () => {
        const { edits, cursor } = historyRef.current;
        historyRef.current = { edits, cursor: cursor - 1 };
        bump();
        edits[cursor].effects?.undone();
      }
    );
    reportFailure('undo', result);
    return result.status === 'ok';
  }, [committer, bump]);

  const redo = useCallback(async (): Promise<boolean> => {
    const result = await committer.commit(
      () => {
        const { edits, cursor } = historyRef.current;
        return cursor < edits.length - 1 ? edits[cursor + 1].edit : { invalid: 'Nothing to redo' };
      },
      () => {
        const { edits, cursor } = historyRef.current;
        historyRef.current = { edits, cursor: cursor + 1 };
        bump();
        edits[cursor + 1].effects?.redone();
      }
    );
    reportFailure('redo', result);
    return result.status === 'ok';
  }, [committer, bump]);

  const { edits, cursor } = historyRef.current;
  return {
    record,
    undo,
    redo,
    clear,
    canUndo: cursor >= 0,
    canRedo: cursor < edits.length - 1,
  };
}
