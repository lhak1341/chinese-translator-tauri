/**
 * @file DictionaryContext.tsx
 * Eager-loading dictionary context over the Dictionary Store. Loads all dictionaries on mount.
 */

import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from 'react';
import { usePersistSelectedDictionary } from '../../hooks/usePersistSelectedDictionary';
import toast from '../../utils/toast';
import { builtInDictionaryTypes, getDictionaryTypes } from './DictionaryTypes';
import type { DictionaryTypesCollection } from '../../types/ComponentTypes';
import { logger } from '../../utils/logger';
import { TOAST_DURATIONS, TOAST_IDS } from '../../constants/toastConfig';
import { callRustConfigWrite, loadAppConfig } from '../../utils/appConfig';
import type { DictionaryContextInterface } from '../../types/DictionaryTypes';
import { useDictionaryHistory } from './useDictionaryHistory';
import { useDictionaryCRUD } from '../../hooks/useDictionaryCRUD';
import { createDictionaryStore } from './DictionaryStore';
import type { DictionaryStore, ImportOutcome } from './DictionaryStore';
import type { DictionaryOperationResult } from '../../types/ElectronTypes';
import { loadAllDictionaries } from '../../utils/dictionary/DictionaryBackend';
import { renamedId } from '../../utils/dictionary/DictionaryIdClassifier';
import { renameRecentMoveTargets } from '../../utils/dictionary/RecentMoveTargets';

/**
 * Dictionary Context value.
 */
interface DictionaryContextValue extends DictionaryContextInterface {
  /** Change selected dictionary (sync — all dicts already loaded) */
  setSelectedDictionary: (dictionaryId: string) => void;
}

/**
 * Props for DictionaryProvider
 */
interface DictionaryProviderProps {
  children: React.ReactNode;
}

// Create the context for dictionary management
const DictionaryContext = createContext<DictionaryContextValue | undefined>(undefined);

/**
 * The Dictionary Store's reads and subscriptions, without its data: what a consumer needs that
 * reads the dictionaries when it acts, not when it renders. Built from the store alone, so its
 * value never changes after mount and a write re-renders none of its consumers (ADR-117
 * addendum). `useDictionary()` carries the same functions beside the data, and a consumer of
 * it re-renders on every write.
 */
export interface DictionaryActions {
  getDictionaries: DictionaryContextValue['getDictionaries'];
  getDictionarySnapshot: DictionaryContextValue['getDictionarySnapshot'];
  subscribeDictionaries: DictionaryContextValue['subscribeDictionaries'];
  subscribeRenames: DictionaryContextValue['subscribeRenames'];
  /** For whoever reads the dictionary files, not memory: the native engine's index. */
  onSaved: DictionaryStore['onSaved'];
  betweenWrites: DictionaryStore['betweenWrites'];
  /** Restores dictionary files from a backup; clears history, as an import does. */
  restoreFiles: (restore: () => Promise<DictionaryOperationResult>) => Promise<ImportOutcome>;
}

const DictionaryActionsContext = createContext<DictionaryActions | undefined>(undefined);

/**
 * DictionaryProvider Component
 *
 * Exposes the Dictionary Store (GLOSSARY.md "Dictionary Store", ADR-055) to React: every
 * dictionary is loaded at startup (ADR-005), and every write to them — edits, undo/redo,
 * reloads, renames, import — is an operation on the store's one queue. This provider owns
 * only what is React's: the loading flag, the load-failure toast and banner (rendered from the
 * store's `lastLoad`), the selection, history.
 *
 * @param props - Component props
 * @returns Dictionary context provider
 */
export function DictionaryProvider({ children }: DictionaryProviderProps): React.ReactElement {
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // The one writer of the in-memory dictionaries; its queue orders every write (ADR-055).
  // The running engine never sees a write: an edit reaches translations only when the engine
  // is rebuilt from the store's dictionaries (ADR-106). The native engine's index does follow
  // every save (`useEngineIndex`), and the Reader shows it when it reads with that engine.
  const [store] = useState(() =>
    createDictionaryStore({
      listDictionaries: () => getDictionaryTypes() as Promise<DictionaryTypesCollection>,
      listBuiltIn: () => builtInDictionaryTypes(),
      load: loadAllDictionaries,
      save: (dictionaryId, entries) => window.electronAPI.saveDictionary(dictionaryId, entries),
      importFiles: () => window.electronAPI.importDictionaries(),
      renameFiles: (oldId, newId) =>
        callRustConfigWrite(() => window.electronAPI.renameProperNounsDictionary(oldId, newId)),
    })
  );
  const { dictionaries, unreadDictionaryIds, dictionaryTypes, lastLoad } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot
  );
  // The banner follows the last full load, whichever operation ran it.
  const loadError = lastLoad?.severity === 'critical' ? lastLoad.message : null;

  // Each full load's outcome is new, so a failed read is reported once per load.
  useEffect(() => {
    if (lastLoad?.severity === 'critical') {
      toast.error(lastLoad.message, {
        duration: TOAST_DURATIONS.CRITICAL,
        id: TOAST_IDS.DICT_LOAD_FAILED,
      });
    } else if (lastLoad?.severity === 'warning') {
      logger.warn(
        `⚠️ ${lastLoad.failedIds.length}/${lastLoad.total} dictionaries failed after retry: ${lastLoad.failedIds.join(', ')}`
      );
      toast.warning(lastLoad.message, {
        duration: TOAST_DURATIONS.LOAD_FAILURE,
        id: TOAST_IDS.DICT_LOAD_FAILED,
      });
    }
  }, [lastLoad]);

  const { record, undo, redo, clear: clearHistory, canUndo, canRedo } = useDictionaryHistory(store);

  const {
    addEntry,
    addEntries,
    updateEntry,
    patchEntry,
    renameEntry,
    bulkDeleteEntries,
    moveEntries,
  } = useDictionaryCRUD(store, record);

  const [selectedDictionary, setSelectedDictionary] = useState<string>('properNouns');

  // Load initial dictionaries and configuration — the store's first operation, so an edit
  // made before it finishes waits behind it. The store records how it went (`lastLoad`).
  useEffect(() => {
    const loadInitialState = async (): Promise<void> => {
      setIsLoading(true);

      try {
        await store.loadAll();

        // Restore saved dictionary selection if it still exists
        const config = await loadAppConfig();
        const saved = config.session.lastSelectedDictionary;
        if (saved && store.getSnapshot().dictionaryTypes[saved]) {
          setSelectedDictionary(saved);
        }
      } catch (error) {
        logger.error('Failed to load initial state:', error);
      } finally {
        setIsLoading(false);
      }
    };

    loadInitialState();
  }, [store]);

  // Persist selected dictionary to configuration
  usePersistSelectedDictionary(selectedDictionary, isLoading);

  // A Reload trusts the disk: a failed read drops the in-memory copy and makes the dictionary
  // unread, or the next edit would save that copy over the file (ADR-053).
  const loadDictionary = useCallback(
    (dictionaryId: string): Promise<void> => store.reload(dictionaryId),
    [store]
  );

  // What this provider holds by dictionary id follows a rename inside its turn: the selection
  // stays on the renamed dictionary, the picker's recent targets keep it, and history, whose
  // edits name the old ids, is cleared.
  useEffect(
    () =>
      store.onRename((renames) => {
        clearHistory();
        setSelectedDictionary((selected) => renamedId(selected, renames));
        renameRecentMoveTargets(renames);
      }),
    [store, clearHistory]
  );

  const getDictionaries = useCallback(() => store.getSnapshot().dictionaries, [store]);
  // One commit, one history entry: a consolidation undoes with one Cmd+Z.
  const commitEdit = useCallback(
    (
      plan: Parameters<DictionaryContextValue['commitEdit']>[0],
      effects?: Parameters<DictionaryContextValue['commitEdit']>[1]
    ) => store.commit(plan, (edit) => record(edit, effects)),
    [store, record]
  );
  const getDictionarySnapshot = useCallback(() => {
    const snapshot = store.getSnapshot();
    return {
      dictionaries: snapshot.dictionaries,
      unreadDictionaryIds: snapshot.unreadDictionaryIds,
    };
  }, [store]);

  const reloadAllDictionaries = useCallback(async () => {
    const { dictionaries: fresh, outcome } = await store.loadAll();
    return { dictionaries: fresh, outcome };
  }, [store]);

  // Import rewrites the files outside history, so no edit in it can be undone.
  const importDictionaries = useCallback(
    (): Promise<ImportOutcome> => store.importAll(clearHistory),
    [store, clearHistory]
  );

  // Create the context value object
  // Memoized to prevent unnecessary re-renders of all consumers when Provider re-renders
  const value = useMemo(
    (): DictionaryContextValue => ({
      dictionaries,
      unreadDictionaryIds,
      dictionaryTypes,
      isLoading,
      loadError,
      addEntry,
      addEntries,
      updateEntry,
      patchEntry,
      renameEntry,
      bulkDeleteEntries,
      moveEntries,
      undo,
      redo,
      canUndo,
      canRedo,
      clearHistory,
      loadDictionary,
      renameDictionaryFiles: store.rename,
      subscribeRenames: store.onRename,
      getDictionaries,
      getDictionarySnapshot,
      subscribeDictionaries: store.subscribe,
      commitEdit,
      reloadAllDictionaries,
      importDictionaries,
      selectedDictionary,
      setSelectedDictionary,
    }),
    [
      dictionaries,
      unreadDictionaryIds,
      dictionaryTypes,
      isLoading,
      loadError,
      addEntry,
      addEntries,
      updateEntry,
      patchEntry,
      renameEntry,
      bulkDeleteEntries,
      moveEntries,
      undo,
      redo,
      canUndo,
      canRedo,
      clearHistory,
      loadDictionary,
      getDictionaries,
      getDictionarySnapshot,
      store,
      commitEdit,
      reloadAllDictionaries,
      importDictionaries,
      selectedDictionary,
    ]
  );

  // Every member is built from `store` and the stable `clearHistory` alone, so this value is made once.
  const actions = useMemo(
    (): DictionaryActions => ({
      getDictionaries,
      getDictionarySnapshot,
      subscribeDictionaries: store.subscribe,
      subscribeRenames: store.onRename,
      onSaved: store.onSaved,
      betweenWrites: store.betweenWrites,
      restoreFiles: (restore) => store.restoreFiles(restore, clearHistory),
    }),
    [getDictionaries, getDictionarySnapshot, store, clearHistory]
  );

  return (
    <DictionaryActionsContext.Provider value={actions}>
      <DictionaryContext.Provider value={value}>{children}</DictionaryContext.Provider>
    </DictionaryActionsContext.Provider>
  );
}

/**
 * Hook to access dictionary context
 *
 * @returns Dictionary context value
 * @throws Error if used outside DictionaryProvider
 */
export function useDictionary(): DictionaryContextValue {
  const context = useContext(DictionaryContext);
  if (!context) {
    throw new Error('useDictionary must be used within a DictionaryProvider');
  }
  return context;
}

/**
 * The Dictionary Store's reads and subscriptions, stable for the provider's life. Use it where
 * the dictionaries are read at the moment of use (an opener, a run), so a write does not
 * re-render the caller; render dictionary contents through `useDictionary()`.
 *
 * @throws Error if used outside DictionaryProvider
 */
export function useDictionaryActions(): DictionaryActions {
  const context = useContext(DictionaryActionsContext);
  if (!context) {
    throw new Error('useDictionaryActions must be used within a DictionaryProvider');
  }
  return context;
}
