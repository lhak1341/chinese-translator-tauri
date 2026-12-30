import { useCallback } from 'react';
import toast from '../utils/toast';
import { logger } from '../utils/logger';
import { ValidationError, SaveError } from '../utils/errors';
import { entryFields, applyEntryPatch, buildEntryMetadata } from '../utils/dictionary';
import type { EntryFields, EntryPatch } from '../utils/dictionary';
import {
  planAdd,
  planAddAll,
  planUpdate,
  planDelete,
  planMove,
} from '../utils/dictionary/DictionaryEdit';
import type {
  Dictionaries,
  DictionaryEdit,
  EntryRef,
  NewEntry,
  PlanResult,
} from '../utils/dictionary/DictionaryEdit';
import type { EditCommitter } from '../components/dictionary/EditCommitter';
import {
  countEntries,
  describeFreshFailure,
  describeOperationError,
  describeWrite,
} from '../components/dictionary/CommitFeedback';
import type { DictionaryEntryMetadata, DictionaryContextInterface } from '../types/DictionaryTypes';

type RecordEdit = (edit: DictionaryEdit) => void;

export type DictionaryCRUDAPI = Pick<
  DictionaryContextInterface,
  | 'addEntry'
  | 'addEntries'
  | 'updateEntry'
  | 'patchEntry'
  | 'renameEntry'
  | 'bulkDeleteEntries'
  | 'moveEntries'
>;

/**
 * Turns every outcome but success into a typed throw: an invalid plan is a `ValidationError`
 * (never toasted here — the caller's `fail` shows it), a failed save a `SaveError` (toasted
 * here unless `quiet`, since `fail` skips it).
 */
async function commitOrThrow(
  committer: EditCommitter,
  record: RecordEdit,
  plan: (dicts: Dictionaries) => PlanResult,
  failMessage: string,
  { quiet = false }: { quiet?: boolean } = {}
): Promise<DictionaryEdit> {
  const result = await committer.commit(plan, record);
  if (result.status === 'ok') return result.edit;
  if (result.status === 'invalid') throw new ValidationError(result.reason);
  const { toast: feedback, errorMessage } = describeFreshFailure(result, failMessage);
  if (!quiet) toast.error(feedback.message);
  throw new SaveError(errorMessage);
}

function tellWritten(edit: DictionaryEdit): void {
  const { level, message } = describeWrite(edit);
  toast[level](message);
}

function fail(error: unknown, verb: string, logMessage: string): never {
  logger.error(logMessage, error);
  const feedback = describeOperationError(error, verb);
  if (feedback) toast[feedback.level](feedback.message);
  throw error;
}

/**
 * Each operation plans a Dictionary Edit (GLOSSARY.md "Dictionary Edit") and commits it through
 * the provider's `EditCommitter`; this hook adds error typing and the user-facing message. The
 * returned callbacks are stable while `committer` and `record` are.
 */
export function useDictionaryCRUD(committer: EditCommitter, record: RecordEdit): DictionaryCRUDAPI {
  const addEntry = useCallback(
    async (
      dictionaryId: string,
      source: string,
      translation: string,
      metadata: DictionaryEntryMetadata = {}
    ): Promise<boolean> => {
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => planAdd(d, dictionaryId, source, translation, metadata),
          'Failed to save dictionary changes'
        );
        tellWritten(edit);
        return edit.changes.length > 0;
      } catch (error) {
        fail(error, 'add entry', 'Error adding dictionary entry:');
      }
    },
    [committer, record]
  );

  const addEntries = useCallback(
    async (rows: NewEntry[]): Promise<void> => {
      if (rows.length === 0) return;
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => planAddAll(d, rows),
          'Failed to save dictionary changes'
        );
        tellWritten(edit);
      } catch (error) {
        fail(error, 'add entries', 'Error adding dictionary entries:');
      }
    },
    [committer, record]
  );

  const updateEntry = useCallback(
    async (
      dictionaryId: string,
      oldSource: string,
      newSource: string,
      translation: string,
      metadata: DictionaryEntryMetadata = {}
    ): Promise<void> => {
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => planUpdate(d, dictionaryId, oldSource, newSource, translation, metadata),
          'Failed to save dictionary changes'
        );
        tellWritten(edit);
      } catch (error) {
        fail(error, 'update entry', 'Error updating dictionary entry:');
      }
    },
    [committer, record]
  );

  // The current value is read inside the commit's turn, not from the caller's props, which may
  // lag the store.
  const patchEntry = useCallback(
    async (
      dictionaryId: string,
      source: string,
      patch: EntryPatch | ((current: EntryFields) => EntryPatch)
    ): Promise<void> => {
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => {
            const value = d[dictionaryId]?.[source];
            if (value === undefined) {
              return { invalid: `Entry '${source}' does not exist in '${dictionaryId}'` };
            }
            const current = entryFields(value);
            const next = applyEntryPatch(
              current,
              typeof patch === 'function' ? patch(current) : patch
            );
            return planUpdate(
              d,
              dictionaryId,
              source,
              source,
              next.translation,
              buildEntryMetadata(next)
            );
          },
          'Failed to save dictionary changes'
        );
        tellWritten(edit);
      } catch (error) {
        fail(error, 'update entry', 'Error updating dictionary entry:');
      }
    },
    [committer, record]
  );

  const renameEntry = useCallback(
    async (dictionaryId: string, oldSource: string, newSource: string): Promise<void> => {
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => {
            const value = d[dictionaryId]?.[oldSource];
            if (value === undefined) {
              return { invalid: `Entry '${oldSource}' does not exist in '${dictionaryId}'` };
            }
            const current = entryFields(value);
            return planUpdate(
              d,
              dictionaryId,
              oldSource,
              newSource,
              current.translation,
              buildEntryMetadata(current)
            );
          },
          'Failed to save dictionary changes'
        );
        tellWritten(edit);
      } catch (error) {
        fail(error, 'rename entry', 'Error renaming dictionary entry:');
      }
    },
    [committer, record]
  );

  const bulkDeleteEntries = useCallback(
    async (targets: EntryRef[]): Promise<{ count: number; missing: EntryRef[] }> => {
      if (targets.length === 0) return { count: 0, missing: [] };
      try {
        const edit = await commitOrThrow(
          committer,
          record,
          (d) => planDelete(d, targets),
          'Failed to save dictionary after bulk delete'
        );
        const { count, missing } =
          edit.outcome.kind === 'deleted' ? edit.outcome : { count: 0, missing: [] };
        const total = count + missing.length;
        if (count === 0) {
          toast.warning(
            total === 1 ? 'The entry was not found' : `None of the ${total} entries were found`
          );
        } else if (missing.length > 0) {
          toast.warning(`Deleted ${count} of ${countEntries(total)}; ${missing.length} not found`);
        } else toast.success(`Deleted ${countEntries(count)}`);
        return { count, missing };
      } catch (error) {
        fail(error, 'bulk delete entries', 'Error bulk deleting entries:');
      }
    },
    [committer, record]
  );

  // No `fail`, and `quiet`: `MoveDialog`'s banner shows every failure, nothing found included.
  const moveEntries = useCallback(
    async (
      sourceDictId: string,
      targetDictId: string,
      sources: string[],
      targetDictLabel: string
    ): Promise<void> => {
      if (sources.length === 0) return;

      const edit = await commitOrThrow(
        committer,
        record,
        (d) => {
          const planned = planMove(d, sourceDictId, targetDictId, sources);
          if ('invalid' in planned || planned.outcome.kind !== 'moved') return planned;
          if (planned.outcome.count > 0) return planned;
          return {
            invalid:
              sources.length === 1
                ? `Entry '${sources[0]}' not found in source dictionary`
                : `None of the ${sources.length} entries were found in the source dictionary`,
          };
        },
        'Failed to save dictionaries during move',
        { quiet: true }
      );
      const { count, missing } =
        edit.outcome.kind === 'moved' ? edit.outcome : { count: 0, missing: [] };
      if (missing.length > 0) {
        toast.warning(
          `Moved ${count} of ${countEntries(count + missing.length)} to ${targetDictLabel}; ${missing.length} not found`
        );
      } else toast.success(`Moved ${countEntries(count)} to ${targetDictLabel}`);
    },
    [committer, record]
  );

  return {
    addEntry,
    addEntries,
    updateEntry,
    patchEntry,
    renameEntry,
    bulkDeleteEntries,
    moveEntries,
  };
}
