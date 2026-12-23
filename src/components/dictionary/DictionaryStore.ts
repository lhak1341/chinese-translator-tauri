/**
 * The Dictionary Store (GLOSSARY.md "Dictionary Store", ADR-055): the user dictionaries in
 * memory, the ones whose file failed to load, and the list of dictionaries that exist — with
 * one queue for every write to them.
 *
 * Every write is an operation on that queue: the startup load, a commit (CRUD, undo, redo),
 * a reload of one dictionary, a rename, a reload of all of them (force reload), and an import
 * (the files are rewritten and then every dictionary is re-read, in one turn). An operation starts only after the one before
 * it finished, so a reload never lands in the middle of a commit's save, and a commit always
 * plans against what the previous operation left.
 *
 * Before this, edits went through a queue (ADR-052) but reloads, removes and import wrote
 * the same state around it, and import reloaded only the selected dictionary — the next edit
 * to any other one saved its stale copy over the imported file.
 *
 * No React: the provider reads it through `useSyncExternalStore`, and tests run it against a
 * fake disk.
 */

import { sortDictionaryEntries } from '../../utils/dictionary';
import type { BatchLoadResult } from '../../utils/dictionary/DictionaryBackend';
import type {
  Dictionaries,
  DictionaryEdit,
  PlanResult,
} from '../../utils/dictionary/DictionaryEdit';
import type { DictionaryTypesCollection } from '../../types/ComponentTypes';
import type { DictionaryData } from '../../types/DictionaryTypes';
import type { DictionaryOperationResult } from '../../types/ElectronTypes';
import type { DictionaryRename } from '../../utils/dictionary/DictionaryIdClassifier';
import { classifyLoadResult } from '../../utils/dictionary/DictionaryLoadClassifier';
import type { LoadOutcome } from '../../utils/dictionary/DictionaryLoadClassifier';
import { extractErrorMessage } from '../../utils/errorHelpers';
import { logger } from '../../utils/logger';
import { commitEdit } from './EditCommitter';
import type { CommitResult, EditCommitter } from './EditCommitter';

export interface DictionarySnapshot {
  /** Every dictionary that loaded, sorted. An unread one is absent, never `{}` (ADR-053). */
  dictionaries: Dictionaries;
  /** Dictionaries whose file failed to load (GLOSSARY.md "Unread dictionary"). */
  unreadDictionaryIds: string[];
  /** Every dictionary that exists, with its label — what the dropdowns list. */
  dictionaryTypes: DictionaryTypesCollection;
  /**
   * How the last full load went — startup, force reload or an import's re-read — or `null`
   * before the first. A load that threw is `critical`. Reloading or renaming one dictionary
   * leaves it alone: `unreadDictionaryIds` already says which one failed.
   */
  lastLoad: LoadOutcome | null;
}

export interface DictionaryStoreDeps {
  /** Every dictionary that exists (`getDictionaryTypes`). */
  listDictionaries: () => Promise<DictionaryTypesCollection>;
  /** The load protocol (`loadAllDictionaries`, ADR-014). */
  load: (dictionaryIds: string[]) => Promise<BatchLoadResult>;
  save: (dictionaryId: string, entries: DictionaryData) => Promise<{ success: boolean }>;
  /** Asks for a file and rewrites every dictionary file from it (`importDictionaries`). */
  importFiles: () => Promise<DictionaryOperationResult>;
}

export interface LoadAllOptions {
  /** Runs inside the operation's turn, after memory holds the result — import clears
   * history here, so no undo queued before it can run after it. */
  onApplied?: () => void;
}

/** What an import did. `reload-failed`: the files were rewritten but memory could not be re-read. */
export type ImportOutcome =
  | { status: 'imported'; message?: string }
  | { status: 'reload-failed'; message?: string }
  | { status: 'failed'; error?: string };

export interface LoadAllResult {
  /** Ids that failed to load; each is now unread. */
  stillFailedIds: string[];
  /** Ids the load asked for. */
  total: number;
  /** The dictionaries in memory once the operation finished. */
  dictionaries: Dictionaries;
  /** The load classified, as `lastLoad` now holds it. */
  outcome: LoadOutcome;
}

export type SavedListener = (added: string[]) => void | Promise<void>;

export interface DictionaryStore extends EditCommitter {
  getSnapshot: () => DictionarySnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Lists and loads every dictionary, replacing memory with what is on disk. */
  loadAll: (options?: LoadAllOptions) => Promise<LoadAllResult>;
  /**
   * Imports dictionary files and re-reads every dictionary, as one operation: no edit can save
   * between the files being rewritten and memory being replaced, so none saves a stale copy
   * over the import. `onApplied` runs inside the
   * turn once memory holds the result (import clears history there). Never rejects.
   */
  importAll: (onApplied?: () => void) => Promise<ImportOutcome>;
  /**
   * Reads one dictionary from disk. A clean read replaces memory and lifts an unread mark; a
   * failed one drops the in-memory copy and marks it unread, so nothing saves over the file
   * (ADR-053). A dictionary not listed yet — one just created — is listed. History is kept:
   * an undo whose keys the reload changed is refused like any other stale undo.
   */
  reload: (dictionaryId: string) => Promise<void>;
  /** Applies renames Rust already made on disk, in one turn and one publish: each new id loaded,
   * each old one dropped, the list read again. A new id that fails to load is unread. */
  rename: (renames: readonly DictionaryRename[]) => Promise<void>;
  /**
   * Calls `listener` once per `rename`, inside its turn, with every renamed id (a pair's patterns
   * half included): how everything in memory that holds a dictionary id follows it. Called with
   * the snapshot already holding the new ids and before any subscriber hears of it, so none
   * reads the new dictionaries through an old id. Returns the unsubscribe.
   */
  onRename: (listener: (renames: readonly DictionaryRename[]) => void) => () => void;
  /**
   * Calls `listener` once after each operation that left new files for the native engine to read:
   * a saved commit however many dictionaries it touched, an import, a load, a reload, a rename. A
   * commit that saved nothing, or rolled back, calls nothing. The operation's caller does not wait
   * for the listener, but the next operation does: until its promise settles, the files hold what
   * was saved and no half of the next edit. A failure is logged. Returns the unsubscribe.
   *
   * `added` lists the keys that are new in some dictionary: what the engine has to count. A changed
   * translation or type adds none, nor does the first load or a file that is readable again.
   */
  onSaved: (listener: SavedListener) => () => void;
  /** Runs `read` in a turn of its own, for a reader of the files that no save set off (a
   * dictionary turned on): it never sees half of an edit, or one that then rolls back. */
  betweenWrites: <T>(read: () => Promise<T>) => Promise<T>;
}

function sorted(data: DictionaryData): DictionaryData {
  return Object.keys(data).length > 0 ? sortDictionaryEntries(data) : data;
}

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

/** Every key that some dictionary holds now and did not before. */
function addedKeys(before: DictionarySnapshot, after: DictionarySnapshot): string[] {
  // Nothing was known yet, so nothing is new.
  if (Object.keys(before.dictionaryTypes).length === 0) return [];
  const added = new Set<string>();
  for (const [id, data] of Object.entries(after.dictionaries)) {
    const old = before.dictionaries[id];
    if (old === data || before.unreadDictionaryIds.includes(id)) continue;
    for (const key of Object.keys(data)) {
      if (!old || !Object.prototype.hasOwnProperty.call(old, key)) added.add(key);
    }
  }
  return [...added];
}

export function createDictionaryStore(deps: DictionaryStoreDeps): DictionaryStore {
  let snapshot: DictionarySnapshot = {
    dictionaries: {},
    unreadDictionaryIds: [],
    dictionaryTypes: {},
    lastLoad: null,
  };
  const listeners = new Set<() => void>();
  const renameListeners = new Set<(renames: readonly DictionaryRename[]) => void>();
  const savedListeners = new Set<SavedListener>();
  let tail: Promise<unknown> = Promise.resolve();
  /** Settles when the `onSaved` listeners are done with the last operation's files. */
  let filesRead: Promise<unknown> = Promise.resolve();

  function set(next: Partial<DictionarySnapshot>): void {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  }

  /** Runs `op` after every operation queued before it has finished, and its files were read. */
  function enqueue<T>(op: () => Promise<T>): Promise<T> {
    const result = tail.then(op);
    tail = result.catch(() => undefined).then(() => filesRead);
    return result;
  }

  /** Called inside an operation's turn, once, when the files are as it leaves them. */
  function tellSaved(added: string[]): void {
    filesRead = Promise.all(
      [...savedListeners].map(async (listener) => {
        try {
          await listener(added);
        } catch (error) {
          logger.error('A reader of the saved dictionaries failed:', error);
        }
      })
    );
  }

  /** Puts one load's outcome for `id` into memory. */
  function applyLoad(id: string, { loadedDictionaries, stillFailedIds }: BatchLoadResult): void {
    const data = loadedDictionaries[id];
    if (stillFailedIds.includes(id) || !data) {
      logger.error(`Failed to reload dictionary ${id}; it is unread until it loads`);
      const unread = snapshot.unreadDictionaryIds;
      set({
        dictionaries: without(snapshot.dictionaries, id),
        unreadDictionaryIds: unread.includes(id) ? unread : [...unread, id],
      });
      return;
    }
    set({
      dictionaries: { ...snapshot.dictionaries, [id]: sorted(data) },
      unreadDictionaryIds: snapshot.unreadDictionaryIds.filter((u) => u !== id),
    });
  }

  const commitDeps = {
    read: () => snapshot.dictionaries,
    write: (updates: Dictionaries) =>
      set({ dictionaries: { ...snapshot.dictionaries, ...updates } }),
    save: deps.save,
    isUnread: (id: string) => snapshot.unreadDictionaryIds.includes(id),
  };

  /** The body of `loadAll`, for an operation that is already in its turn. */
  async function loadAllNow({ onApplied }: LoadAllOptions = {}): Promise<LoadAllResult> {
    let dictionaryTypes: DictionaryTypesCollection;
    let batch: BatchLoadResult;
    try {
      dictionaryTypes = await deps.listDictionaries();
      batch = await deps.load(Object.keys(dictionaryTypes));
    } catch (error) {
      set({
        lastLoad: {
          severity: 'critical',
          message: `Failed to load dictionaries: ${extractErrorMessage(error)}`,
        },
      });
      throw error;
    }
    const { loadedDictionaries, stillFailedIds, total } = batch;
    const dictionaries: Dictionaries = {};
    for (const [id, data] of Object.entries(loadedDictionaries)) {
      if (!stillFailedIds.includes(id)) dictionaries[id] = sorted(data);
    }
    const outcome = classifyLoadResult(stillFailedIds, total);
    set({ dictionaries, unreadDictionaryIds: stillFailedIds, dictionaryTypes, lastLoad: outcome });
    onApplied?.();
    return { stillFailedIds, total, dictionaries, outcome };
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    commit(
      plan: (dicts: Dictionaries) => PlanResult,
      onCommitted?: (edit: DictionaryEdit) => void
    ): Promise<CommitResult> {
      return enqueue(async () => {
        const before = snapshot;
        const result = await commitEdit(commitDeps, plan, onCommitted);
        if (result.status === 'ok' && result.edit.changes.length > 0) {
          tellSaved(addedKeys(before, snapshot));
        }
        return result;
      });
    },

    loadAll(options) {
      return enqueue(async () => {
        const before = snapshot;
        const result = await loadAllNow(options);
        tellSaved(addedKeys(before, snapshot));
        return result;
      });
    },

    importAll(onApplied) {
      return enqueue(async (): Promise<ImportOutcome> => {
        const before = snapshot;
        let result: DictionaryOperationResult;
        try {
          result = await deps.importFiles();
        } catch (error) {
          logger.error('Error importing dictionaries:', error);
          return { status: 'failed', error: extractErrorMessage(error) };
        }
        if (!result.success) return { status: 'failed', error: result.error };
        try {
          await loadAllNow({ onApplied });
        } catch (error) {
          logger.error('Failed to reload dictionaries after import:', error);
          return { status: 'reload-failed', message: result.message };
        } finally {
          // The files are new, whether or not memory could be read from them. One that was unread is
          // not the old file readable again: whatever it holds may be new.
          tellSaved(addedKeys({ ...before, unreadDictionaryIds: [] }, snapshot));
        }
        return { status: 'imported', message: result.message };
      });
    },

    reload(dictionaryId) {
      return enqueue(async () => {
        const before = snapshot;
        try {
          applyLoad(dictionaryId, await deps.load([dictionaryId]));
          tellSaved(addedKeys(before, snapshot));
          if (!(dictionaryId in snapshot.dictionaryTypes)) {
            set({ dictionaryTypes: await deps.listDictionaries() });
          }
        } catch (error) {
          logger.error(`Error loading dictionary ${dictionaryId}:`, error);
        }
      });
    },

    rename(renames) {
      return enqueue(async () => {
        const newIds = renames.map(([, to]) => to);
        let batch: BatchLoadResult;
        try {
          batch = await deps.load(newIds);
        } catch (error) {
          logger.error(`Error loading renamed dictionaries ${newIds.join(', ')}:`, error);
          batch = { loadedDictionaries: {}, stillFailedIds: newIds, total: newIds.length };
        }
        const dictionaryTypes = await deps.listDictionaries();

        const gone = new Set(renames.map(([from]) => from));
        const dictionaries = Object.fromEntries(
          Object.entries(snapshot.dictionaries).filter(([id]) => !gone.has(id))
        );
        const unread = new Set(snapshot.unreadDictionaryIds.filter((id) => !gone.has(id)));
        for (const id of newIds) {
          const data = batch.loadedDictionaries[id];
          if (data && !batch.stillFailedIds.includes(id)) {
            dictionaries[id] = sorted(data);
            unread.delete(id);
          } else {
            logger.error(`Failed to load renamed dictionary ${id}; it is unread until it loads`);
            unread.add(id);
          }
        }
        snapshot = {
          ...snapshot,
          dictionaries,
          unreadDictionaryIds: [...unread],
          dictionaryTypes,
        };
        for (const listener of renameListeners) listener(renames);
        for (const listener of listeners) listener();
        tellSaved([]); // The same entries under another id.
      });
    },

    onRename(listener) {
      renameListeners.add(listener);
      return () => renameListeners.delete(listener);
    },

    onSaved(listener) {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },

    betweenWrites: enqueue,
  };
}
