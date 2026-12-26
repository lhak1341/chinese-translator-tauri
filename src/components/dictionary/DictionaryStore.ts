/**
 * The Dictionary Store (GLOSSARY.md "Dictionary Store", ADR-055): the user dictionaries in
 * memory, the ones whose file failed to load, and the list of dictionaries that exist — with
 * one queue for every write to them.
 *
 * Every write is an operation on that queue: the startup load, a commit (CRUD, undo, redo),
 * a reload of one dictionary, a rename (the files are moved and re-read, in one turn), a reload of
 * all of them (force reload), and an import (the files are rewritten and then every dictionary is
 * re-read, in one turn). An operation starts only after the one before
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
import { renamedId, renamesOf } from '../../utils/dictionary/DictionaryIdClassifier';
import type { DictionaryRename } from '../../utils/dictionary/DictionaryIdClassifier';
import { dictionarySelectorLabel } from '../../utils/dictionary/DictionaryLabels';
import { classifyLoadResult } from '../../utils/dictionary/DictionaryLoadClassifier';
import type { LoadOutcome } from '../../utils/dictionary/DictionaryLoadClassifier';
import { extractErrorMessage } from '../../utils/errorHelpers';
import { logger } from '../../utils/logger';
import { commitEdit } from './EditCommitter';
import type { CommitResult, EditCommitter } from './EditCommitter';

export interface DictionarySnapshot {
  /** Every dictionary that loaded, sorted. An unread one is absent, never `{}` (ADR-053). */
  dictionaries: Dictionaries;
  /** Dictionaries whose file failed to load, or all of them after a full load that threw
   * (GLOSSARY.md "Unread dictionary"). */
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
  /** Every dictionary that exists (`getDictionaryTypes`). Throws when it cannot tell. */
  listDictionaries: () => Promise<DictionaryTypesCollection>;
  /** What the first load opens with when the listing fails (`builtInDictionaryTypes`). */
  listBuiltIn: () => DictionaryTypesCollection;
  /** The load protocol (`loadAllDictionaries`, ADR-014). */
  load: (dictionaryIds: string[]) => Promise<BatchLoadResult>;
  save: (dictionaryId: string, entries: DictionaryData) => Promise<{ success: boolean }>;
  /** Asks for a file and rewrites every dictionary file from it (`importDictionaries`). */
  importFiles: () => Promise<DictionaryOperationResult>;
  /**
   * Moves a dictionary's files to a new id, a pair's two halves together, and config's mentions of
   * it with them (`renameProperNounsDictionary`). It takes the config lock inside a store turn, so
   * nothing holding that lock may wait for the store (ADR-055 addendum 2026-12-26).
   */
  renameFiles: (oldId: string, newId: string) => Promise<DictionaryOperationResult>;
}

export interface LoadAllOptions {
  /** Runs inside the operation's turn, after memory holds the result — import clears
   * history here, so no undo queued before it can run after it. */
  onApplied?: () => void;
}

/** What an import, or a restore from a backup, did. `reload-failed`: the files were rewritten but
 * memory could not be re-read. `incomplete`: some files were left out, and `message` names them. */
export type ImportOutcome =
  | { status: 'imported'; message?: string; incomplete?: boolean }
  | { status: 'reload-failed'; message?: string; incomplete?: boolean }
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
  /** Lists and loads every dictionary, replacing memory with what is on disk. If it throws, every
   * dictionary is unread until a load reads it: memory may be older than the files (ADR-053). */
  loadAll: (options?: LoadAllOptions) => Promise<LoadAllResult>;
  /**
   * Imports dictionary files and re-reads every dictionary, as one operation: no edit can save
   * between the files being rewritten and memory being replaced, so none saves a stale copy
   * over the import. `onApplied` runs inside the
   * turn once memory holds the result (import clears history there). Never rejects.
   */
  importAll: (onApplied?: () => void) => Promise<ImportOutcome>;
  /**
   * Runs `restore`, which rewrites dictionary files from a backup, as `importAll` runs the import.
   * Unlike an import it re-reads every dictionary after a failure too: a restore that could not
   * put a file back leaves the disk ahead of memory. Never rejects.
   */
  restoreFiles: (
    restore: () => Promise<DictionaryOperationResult>,
    onApplied?: () => void
  ) => Promise<ImportOutcome>;
  /**
   * Reads one dictionary from disk. A clean read replaces memory and lifts an unread mark; a
   * failed one drops the in-memory copy and marks it unread, so nothing saves over the file
   * (ADR-053). A dictionary not listed yet — one just created — is listed. History is kept:
   * an undo whose keys the reload changed is refused like any other stale undo.
   */
  reload: (dictionaryId: string) => Promise<void>;
  /**
   * Renames a dictionary, and its patterns half when it has one: the files are moved and re-read in
   * one turn and one publish, so an edit queued before it is saved first and moves with the file.
   * Moved outside the turn, that edit saved the old file back. A new id that fails to load is
   * unread. A refused move changes nothing in memory.
   */
  rename: (oldId: string, newId: string) => Promise<{ success: boolean; error?: string }>;
  /**
   * Calls `listener` once per `rename`, inside its turn, with every renamed id (a pair's patterns
   * half included): how everything in memory that holds a dictionary id follows it. Called with
   * the snapshot already holding the new ids and before any subscriber hears of it, so none
   * reads the new dictionaries through an old id. Returns the unsubscribe.
   */
  onRename: (listener: (renames: readonly DictionaryRename[]) => void) => () => void;
  /**
   * Calls `listener` once after each operation that left new files for the native engine to read:
   * a saved commit however many dictionaries it touched, an import, a full load even if it throws
   * (the listener may read what this could not), a reload, a rename. A
   * commit that saved nothing, or rolled back, calls nothing. The operation's caller does not wait
   * for the listener, but the next operation does: until its promise settles, the files hold what
   * was saved and no half of the next edit. A failure is logged. Returns the unsubscribe.
   *
   * `added` lists the keys that are new in some dictionary: what the engine has to count. A changed
   * translation or type adds none, nor does the first load or an old file that is readable
   * again. What a file gained while a failed full load or an import kept it unread is new.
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

function underNewIds(dicts: Dictionaries, renames: readonly DictionaryRename[]): Dictionaries {
  return Object.fromEntries(
    Object.entries(dicts).map(([id, data]) => [renamedId(id, renames), data])
  );
}

/** Every key that some dictionary holds now and did not before. `lastKnown` is what an unread
 * dictionary held; one absent from it is the old file readable again, with nothing new. `{}`
 * there means its contents were never known, so every key counts. */
function addedKeys(
  before: DictionarySnapshot,
  after: DictionarySnapshot,
  lastKnown: Dictionaries
): string[] {
  // Nothing was known yet, so nothing is new.
  if (Object.keys(before.dictionaryTypes).length === 0) return [];
  const added = new Set<string>();
  for (const [id, data] of Object.entries(after.dictionaries)) {
    const old = before.dictionaries[id] ?? lastKnown[id];
    if (old === data || (!old && before.unreadDictionaryIds.includes(id))) continue;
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
  /**
   * What each dictionary held when a full load failed or an import rewrote the files, kept until
   * it is read again: only so `onSaved` can tell which keys are new then. `{}` for one that was
   * already unread at an import. Never shown, never saved.
   */
  let lastKnown: Dictionaries = {};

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

  /** `tellSaved` with the keys that are new since `before`. Then forgets the last known contents
   * of every dictionary that is in memory again. */
  function tellAdded(before: DictionarySnapshot): void {
    const added = addedKeys(before, snapshot, lastKnown);
    lastKnown = Object.fromEntries(
      Object.entries(lastKnown).filter(([id]) => !(id in snapshot.dictionaries))
    );
    tellSaved(added);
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

  /** What a full load reads. At the first one nothing is known, so a failed listing opens with the
   * built-in dictionaries; after that it throws, since a shorter list would drop the others. */
  async function listForLoad(): Promise<DictionaryTypesCollection> {
    try {
      return await deps.listDictionaries();
    } catch (error) {
      if (Object.keys(snapshot.dictionaryTypes).length > 0) throw error;
      logger.error('Could not list the dictionaries; opening with the built-in ones:', error);
      return deps.listBuiltIn();
    }
  }

  /** The list after `ids` were created or renamed. A failed listing says nothing about the rest,
   * so `known` stands, with `ids` added. */
  async function listWith(
    ids: readonly string[],
    known: DictionaryTypesCollection
  ): Promise<DictionaryTypesCollection> {
    try {
      return await deps.listDictionaries();
    } catch (error) {
      logger.warn('Could not list the dictionaries; keeping the list in memory:', error);
      const added = ids.map((id) => [
        id,
        { id, label: dictionarySelectorLabel(id), description: '', data: null },
      ]);
      return { ...known, ...Object.fromEntries(added) };
    }
  }

  /** The body of `loadAll`, for an operation that is already in its turn. */
  async function loadAllNow({ onApplied }: LoadAllOptions = {}): Promise<LoadAllResult> {
    let dictionaryTypes: DictionaryTypesCollection;
    let batch: BatchLoadResult;
    try {
      dictionaryTypes = await listForLoad();
      batch = await deps.load(Object.keys(dictionaryTypes));
    } catch (error) {
      // The files may be newer than memory, so a save from it could overwrite them (ADR-053).
      lastKnown = { ...lastKnown, ...snapshot.dictionaries };
      const known = [snapshot.dictionaryTypes, snapshot.dictionaries].flatMap(Object.keys);
      set({
        dictionaries: {},
        unreadDictionaryIds: [...new Set([...snapshot.unreadDictionaryIds, ...known])],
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

  /** The turn of an import or a restore: `rewrite` changes the files, then everything is re-read. */
  async function rewriteNow(
    rewrite: () => Promise<DictionaryOperationResult>,
    { onApplied, rereadOnFailure }: { onApplied?: () => void; rereadOnFailure: boolean }
  ): Promise<ImportOutcome> {
    const before = snapshot;
    let result: DictionaryOperationResult;
    try {
      result = await rewrite();
    } catch (error) {
      logger.error('Error rewriting the dictionary files:', error);
      result = { success: false, error: extractErrorMessage(error) };
    }
    if (!result.success && !rereadOnFailure) return { status: 'failed', error: result.error };
    const incomplete = result.success && result.error ? true : undefined;
    // The files are new. One that was unread, or fails its re-read, is not the old file readable
    // again: what it holds may be new, now or at the first load that reads it.
    const unread = before.unreadDictionaryIds.map((id) => [id, {}]);
    lastKnown = { ...Object.fromEntries(unread), ...lastKnown, ...before.dictionaries };
    try {
      await loadAllNow({ onApplied: result.success ? onApplied : undefined });
    } catch (error) {
      logger.error('Failed to reload dictionaries after their files were rewritten:', error);
      if (result.success) {
        return { status: 'reload-failed', message: result.message, incomplete };
      }
    } finally {
      // Whether or not memory could be read from the new files.
      tellAdded(before);
    }
    return result.success
      ? { status: 'imported', message: result.message, incomplete }
      : { status: 'failed', error: result.error };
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
          tellAdded(before);
        }
        return result;
      });
    },

    loadAll(options) {
      return enqueue(async () => {
        const before = snapshot;
        try {
          return await loadAllNow(options);
        } finally {
          // Even if memory could not be read: the native engine reads the files itself (#181).
          tellAdded(before);
        }
      });
    },

    importAll(onApplied) {
      return enqueue(() => rewriteNow(deps.importFiles, { onApplied, rereadOnFailure: false }));
    },

    restoreFiles(restore, onApplied) {
      return enqueue(() => rewriteNow(restore, { onApplied, rereadOnFailure: true }));
    },

    reload(dictionaryId) {
      return enqueue(async () => {
        const before = snapshot;
        try {
          applyLoad(dictionaryId, await deps.load([dictionaryId]));
          tellAdded(before);
          if (!(dictionaryId in snapshot.dictionaryTypes)) {
            set({ dictionaryTypes: await listWith([dictionaryId], snapshot.dictionaryTypes) });
          }
        } catch (error) {
          logger.error(`Error loading dictionary ${dictionaryId}:`, error);
        }
      });
    },

    rename(oldId, newId) {
      return enqueue(async () => {
        const moved = await deps.renameFiles(oldId, newId);
        if (!moved.success) return { success: false, error: moved.error };
        const renames = renamesOf(oldId, newId);
        const before = snapshot;
        const newIds = renames.map(([, to]) => to);
        let batch: BatchLoadResult;
        try {
          batch = await deps.load(newIds);
        } catch (error) {
          logger.error(`Error loading renamed dictionaries ${newIds.join(', ')}:`, error);
          batch = { loadedDictionaries: {}, stillFailedIds: newIds, total: newIds.length };
        }
        const gone = new Set(renames.map(([from]) => from));
        const dictionaryTypes = await listWith(
          newIds,
          Object.fromEntries(
            Object.entries(snapshot.dictionaryTypes).filter(([id]) => !gone.has(id))
          )
        );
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
        lastKnown = underNewIds(lastKnown, renames);
        for (const listener of renameListeners) listener(renames);
        for (const listener of listeners) listener();
        // The same entries under another id, unless the file was read again after a failed load.
        tellAdded({
          ...before,
          dictionaries: underNewIds(before.dictionaries, renames),
          unreadDictionaryIds: before.unreadDictionaryIds.map((id) => renamedId(id, renames)),
        });
        return { success: true };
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
