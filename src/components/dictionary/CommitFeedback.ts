import { isSaveError, isValidationError } from '../../utils/errors';
import { extractErrorMessage } from '../../utils/errorHelpers';
import type { CommitResult } from './EditCommitter';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import type { KeepOutcome } from './CrossDictionaryWorkspace';

/**
 * What the user is told when a Dictionary Edit does not land — the one place the wording
 * lives. Pure: each function turns an outcome or a thrown error into a `Feedback` (or `null`
 * for "say nothing"), and the caller toasts it, so every message is testable on plain values.
 *
 * Two kinds of caller, because a failure means different things to them:
 * - **A fresh plan** (`useDictionaryCRUD`) planned the edit a moment ago against the same
 *   dictionaries it commits to, so a `refused` outcome is a bug, not a normal event.
 * - **A replayed one** (`useDictionaryHistory`) is an old edit, which a later edit may have
 *   made stale — `refused` is expected and tells the user to edit the entry directly.
 * - **A consolidation** (the Worklist's Enter) is planned from the dictionaries its card shows,
 *   so `refused` is expected too: one of its copies changed since the card was drawn.
 */

export interface Feedback {
  level: 'error' | 'warning';
  message: string;
}

type CommitFailure = Extract<CommitResult, { status: 'refused' | 'saveFailed' }>;

/** The advice for a save that failed with its write-back, so disk may hold half an edit. One
 * sentence, shared, so the two callers cannot drift apart again. */
const HALF_APPLIED_ADVICE =
  'it could not be fully reverted — reload dictionaries before editing further';

function withHalfApplied(message: string): string {
  return `${message}, and ${HALF_APPLIED_ADVICE}`;
}

/**
 * A fresh plan's commit failed. `toast` is what the user sees; `errorMessage` is what the
 * thrown `SaveError` carries (a `refused` one names the keys, which the toast leaves out).
 */
export function describeFreshFailure(
  result: CommitFailure,
  failMessage: string
): { toast: Feedback; errorMessage: string } {
  if (result.status === 'refused') {
    return {
      toast: { level: 'error', message: failMessage },
      errorMessage: `${failMessage}: ${result.changedKeys.join(', ')} changed`,
    };
  }
  const message = result.rolledBack ? failMessage : withHalfApplied(failMessage);
  return { toast: { level: 'error', message }, errorMessage: message };
}

/**
 * A replayed edit (undo or redo) did not land. An `invalid` plan — "Nothing to undo" — says
 * nothing on purpose: the palette and buttons already gate on `canUndo`/`canRedo`, so a stray
 * Cmd+Z on an empty history is not worth a toast.
 */
export function describeReplayFailure(
  action: 'undo' | 'redo',
  result: CommitResult
): Feedback | null {
  if (result.status === 'refused') {
    return {
      level: 'warning',
      message: `Can't ${action}: ${result.changedKeys.join(', ')} changed since — edit it directly instead`,
    };
  }
  if (result.status === 'saveFailed') {
    const message = `Failed to save the ${action}`;
    return {
      level: 'error',
      message: result.rolledBack ? message : withHalfApplied(message),
    };
  }
  return null;
}

/**
 * An operation threw. A `ValidationError` is shown as it is, at its own severity; a
 * `SaveError` was already shown where it was thrown, so it says nothing here; anything else
 * is `Could not <verb>: <message>`.
 */
export function describeOperationError(error: unknown, verb: string): Feedback | null {
  if (isValidationError(error)) return { level: error.severity, message: error.message };
  if (isSaveError(error)) return null;
  return { level: 'error', message: `Could not ${verb}: ${extractErrorMessage(error)}` };
}

const copies = (n: number): string => `${n} ${n === 1 ? 'copy' : 'copies'}`;

/** A landed commit's message with what its "keep them" tick did, if it was applied. */
function withKeep(
  message: string,
  keep: KeepOutcome | null | undefined
): { level: 'success' | 'warning'; message: string } {
  if (!keep || keep.books === 0) return { level: 'success', message };
  const books = `${keep.books} ${keep.books === 1 ? 'book' : 'books'}`;
  if (keep.error !== null) {
    return {
      level: 'warning',
      message: `${message}, but ${books} ${keep.books === 1 ? 'was' : 'were'} not given ${getDictionaryLabel(keep.dictionaryId)}: ${keep.error}`,
    };
  }
  return {
    level: 'success',
    message: `${message}; ${books} ${keep.books === 1 ? 'keeps' : 'keep'} reading it`,
  };
}

/** How a move's wording names it: its past participle, its noun, and the view it was shown in. */
const MOVE_WORDS = {
  consolidation: { done: 'consolidated', noun: 'consolidation', view: 'card' },
  gather: { done: 'gathered', noun: 'gather', view: 'basket' },
} as const;

/** A consolidation's or a gather's commit that did not land. */
function describeMoveFailure(
  kind: keyof typeof MOVE_WORDS,
  result: Exclude<CommitResult, { status: 'ok' }>
): Feedback {
  const words = MOVE_WORDS[kind];
  switch (result.status) {
    case 'refused':
      return {
        level: 'error',
        message: `Not ${words.done}: ${result.changedKeys.join(', ')} changed since the ${words.view} was shown — check it again`,
      };
    case 'invalid':
      return { level: 'error', message: `Not ${words.done}: ${result.reason}` };
    case 'saveFailed': {
      const message = `Failed to save the ${words.noun}`;
      return { level: 'error', message: result.rolledBack ? message : withHalfApplied(message) };
    }
  }
}

/**
 * A consolidation's commit (`CrossDictionaryWorkspace.consolidate`), landed or not. `left` is
 * how many unticked copies stayed where they are.
 */
export function describeConsolidation(
  result: CommitResult,
  left: number,
  marking: { marked: boolean; markError: string | null; keep?: KeepOutcome | null } = {
    marked: false,
    markError: null,
  }
): { level: 'success' | Feedback['level']; message: string } {
  switch (result.status) {
    case 'ok': {
      const { outcome } = result.edit;
      const count = outcome.kind === 'gathered' ? outcome.count : 0;
      const into =
        outcome.kind === 'gathered' ? ` into ${getDictionaryLabel(outcome.targetId)}` : '';
      const rest =
        left > 0 ? `; ${copies(left)} left where ${left === 1 ? 'it is' : 'they are'}` : '';
      const message = `Consolidated ${copies(count)}${into}${rest}`;
      // What a partial consolidation left is marked intentional, so it leaves the queue.
      if (marking.markError !== null) {
        return {
          level: 'warning',
          message: `${message}, but not marked intentional: ${marking.markError}`,
        };
      }
      return withKeep(marking.marked ? `${message}, marked intentional` : message, marking.keep);
    }
    default:
      return describeMoveFailure('consolidation', result);
  }
}

/** A gather's commit (`CrossDictionaryWorkspace.gather`), landed or not. */
export function describeGather(
  result: CommitResult,
  keep: KeepOutcome | null = null
): {
  level: 'success' | Feedback['level'];
  message: string;
} {
  switch (result.status) {
    case 'ok': {
      const { outcome } = result.edit;
      const count = outcome.kind === 'gathered' ? outcome.count : 0;
      const into =
        outcome.kind === 'gathered' ? ` into ${getDictionaryLabel(outcome.targetId)}` : '';
      return withKeep(`Gathered ${copies(count)}${into}`, keep);
    }
    default:
      return describeMoveFailure('gather', result);
  }
}
