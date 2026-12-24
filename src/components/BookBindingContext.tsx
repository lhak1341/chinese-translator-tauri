import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { BookBinding, BookDictionarySet } from '../types/ReaderTypes';
import { createDictionary, renameDictionary } from '../utils/dictionary/DictionaryPairs';
import { listProperNounsDictionaryIds } from '../utils/dictionary/DictionaryBackend';
import { inDisplayOrder, isFictionProperNounsId } from '../utils/dictionary/DictionaryIdClassifier';
import type { QuickAddView } from '../utils/dictionary/QuickAddTarget';
import {
  addToDictionarySets,
  loadBookRecords,
  setBookBinding,
  setBookDictionarySet,
} from '../utils/reader/records/BookRecordsBackend';
import { carryDictionaryId } from '../utils/dictionary/DictionaryIdCarry';
import {
  createBookBindingStore,
  type BookBindingSnapshot,
  type BookBindingStore,
  type DictionaryCreateOutcome,
  type DictionaryRenameResult,
  type OpenBookIdentity,
  type TierMoveResult,
} from './BookBindingStore';
import { useDictionary } from './dictionary/DictionaryContext';
import { useEngine } from './EngineContext';

export type { BookBindingSnapshot, DictionaryRenameResult, OpenBookIdentity, TierMoveResult };

/** What the provider owns itself, as React state: not store fields, so no selector reads them. */
export interface BookBindingUi {
  isDialogOpen: boolean;
  /** Every `properNouns-f_*` dictionary that exists, sorted — the Dictionary Store's list,
   * filtered. */
  fictionDictionaries: string[];
}

/** Every binding operation. One object, made once: reading it re-renders nothing. */
export interface BookBindingActions {
  openDialog: () => void;
  closeDialog: () => void;
  /** Called by the Reader once a book is open and its record has been read. Applies the
   * book's answers: its binding (none yet: no fiction dictionary) and its dictionary set
   * (none yet: `properNouns` only), which is then saved into the book as it changes. Resolves
   * once the apply has run and never rejects (a failure lands in `error`/`applyError`): the
   * fresh open waits for it before mounting, every other caller ignores it. */
  announceOpenBook: (
    book: OpenBookIdentity,
    binding: BookBinding | null,
    dictionarySet: BookDictionarySet | null
  ) => Promise<void>;
  /** Called by the Reader whenever it stops showing a book (Back to the shelf, or a new
   * book waiting on an encoding choice). The book gives up authority over the fiction
   * slice and stops saving its dictionary set: `isBookOpen` goes false and the Configuration
   * tab unlocks. Writes no config and rebuilds nothing — the last book's dictionaries stay
   * active (GLOSSARY.md "Dictionary
   * Binding"). Reopening a book announces it again. */
  announceClosedBook: () => void;
  /** Persist and apply an answer: a fiction dictionary id, or `null` for "none". */
  bind: (fictionDictionary: string | null) => Promise<void>;
  /** Create a new fiction dictionary pair from a reader-typed name, then bind to it. */
  createAndBind: (rawName: string) => Promise<void>;
  /** Create a proper-nouns dictionary (the pair, for a `properNouns-f_*` id) and load it,
   * binding nothing. The Configuration tab's create, for every kind. Runs on the binding
   * queue, behind any apply still in flight. It activates what it creates unless
   * `activate: false` (the workspace's gather target, #70), which writes no config. */
  createDictionary: (
    dictionaryId: string,
    options?: { activate?: boolean }
  ) => Promise<DictionaryCreateOutcome>;
  /**
   * The quick-add view every Add in the app decides over — Translator, Dictionary tab and
   * Reader alike. With a book open: config as its binding implies it
   * (`quickAddViewForBinding`), so no Add can reach a fiction dictionary config still names
   * after a failed apply. With no book open: config as loaded. `null` only when there is no
   * book and config failed to load. Reads the binding at call time, so an Add opened right
   * after a bind sees it. Stable.
   */
  loadQuickAddView: () => Promise<QuickAddView | null>;
  /** Rename a dictionary. The new name is carried into every book that uses it (a fiction
   * pair's binding, any other's dictionary set) and every preset; if the book records could
   * not be updated, a bound book opens with its binding reported missing. */
  renameDictionary: (oldId: string, newId: string) => Promise<DictionaryRenameResult>;
  /**
   * Move a fiction pair to the generic tier (`properNouns-f_X` → `properNouns-_X`, promote)
   * or a generic pair to fiction (demote), patterns half included. Promoting unbinds every
   * book bound to it — a book binds only to fiction — and adds it to each one's dictionary
   * set and to the active list, so those books keep its names. Demoting takes it out of
   * every book's set and every preset, and leaves the fiction slice to the open book's
   * binding. Rebuilds the engine whenever the dictionary is in use: its trie
   * priority follows its tier.
   */
  moveDictionaryTier: (dictionaryId: string) => Promise<TierMoveResult>;
  /** "Keep them" after a Consolidation or a Gather: the books named read `dictionaryId` from
   * now on (the open book through config, with a rebuild; the others through their records).
   * Rejects when a write failed. */
  keepReading: (dictionaryId: string, fingerprints: readonly string[]) => Promise<void>;
}

/** Both stable for the provider's life: the store a selector subscribes to, and the actions. */
interface BookBindingHandle {
  store: BookBindingStore;
  actions: BookBindingActions;
}
const BookBindingHandleContext = createContext<BookBindingHandle | undefined>(undefined);
const BookBindingUiContext = createContext<BookBindingUi | undefined>(undefined);

/**
 * Hands the open book's dictionary binding to the whole app. The binding itself — the queue,
 * the state, every operation — is `BookBindingStore`; this is the adapter over it, and owns
 * only what is React's: the dictionary dialog's open flag and where the store's inputs come
 * from.
 *
 * It sits above the tab container rather than inside the Reader because the binding is not a
 * Reader-local preference: while a book is open it is **authoritative for the fiction slice
 * of `activeProperNouns`**, which the Configuration tab renders and the engine initializes
 * from. Putting it here is what lets Configuration reflect the binding read-only without the
 * two tabs writing the same config key from opposite directions.
 *
 * Consumers read it through three hooks, never a whole snapshot: `useBookBindingSelector` for
 * the store fields they show, `useBookBindingActions` for the operations, and
 * `useBookBindingUi` for the dialog flag and the fiction list. A publish then re-renders only
 * the consumers of the fields it changed (#111).
 */
export function BookBindingProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { loadDictionary, applyRename, getDictionaries, subscribeRenames, dictionaryTypes } =
    useDictionary();
  const { reinitializeEngine } = useEngine();

  // The store is made once; what it needs from other contexts reaches it through this ref,
  // so a changed identity is picked up at the next call instead of needing a new store.
  const latest = useRef({
    loadDictionary,
    applyRename,
    getDictionaries,
    subscribeRenames,
    reinitializeEngine,
  });
  latest.current = {
    loadDictionary,
    applyRename,
    getDictionaries,
    subscribeRenames,
    reinitializeEngine,
  };

  const [store] = useState(() => {
    const pairOps = {
      loadDictionary: (dictionaryId: string) => latest.current.loadDictionary(dictionaryId),
      applyRename: (renames: ReadonlyArray<readonly [string, string]>) =>
        latest.current.applyRename(renames),
    };
    return createBookBindingStore({
      listDictionaryIds: listProperNounsDictionaryIds,
      // Not `readSettledRecords`: the operations it must see have awaited their own writes, and
      // the open must not wait for a position write still saving.
      readBookAnswers: async (fingerprint) =>
        (await loadBookRecords()).records[fingerprint] ?? null,
      setBookBinding,
      setBookDictionarySet,
      carryDictionaryId,
      addToDictionarySets,
      createDictionaryFiles: (dictionaryId) => createDictionary(dictionaryId, pairOps),
      renameDictionary: (oldId, newId) => renameDictionary(oldId, newId, pairOps),
      reinitializeEngine: (rawDictionaries, options) =>
        latest.current.reinitializeEngine(rawDictionaries, options),
      getDictionaries: () => latest.current.getDictionaries(),
      onRename: (listener) => latest.current.subscribeRenames(listener),
    });
  });
  // The open book's binding follows a rename in the Dictionary Store's turn, as every other
  // dictionary id held in memory does (GLOSSARY.md "Dictionary id holder").
  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);
  // The provider reads no field of the store: each consumer subscribes to its own.

  const [isDialogOpen, setIsDialogOpen] = useState(false);

  // The Dictionary Store already lists every dictionary that exists and re-lists it on each
  // create and rename, so this is a view of that list, not a second copy (ADR-062).
  const fictionDictionaries = useMemo(
    () => inDisplayOrder(Object.keys(dictionaryTypes).filter(isFictionProperNounsId)),
    [dictionaryTypes]
  );

  const announceOpenBook = useCallback(
    (
      book: OpenBookIdentity,
      nextBinding: BookBinding | null,
      nextSet: BookDictionarySet | null
    ): Promise<void> => {
      setIsDialogOpen(false);
      return store.announceOpenBook(book, nextBinding, nextSet);
    },
    [store]
  );

  const announceClosedBook = useCallback((): void => {
    setIsDialogOpen(false);
    store.announceClosedBook();
  }, [store]);

  // The dialog closes once an answer has landed, and stays open to show a failure.
  const bind = useCallback(
    async (fictionDictionary: string | null): Promise<void> => {
      if (await store.bind(fictionDictionary)) setIsDialogOpen(false);
    },
    [store]
  );

  const createAndBind = useCallback(
    async (rawName: string): Promise<void> => {
      if (await store.createAndBind(rawName)) setIsDialogOpen(false);
    },
    [store]
  );

  // Only meaningful with a book open: the dialog renders inside `BookReader`, so setting
  // the flag from the shelf (or from the Cmd/Ctrl+B shortcut, which is registered globally)
  // would leave a flag on with nothing to render it.
  const openDialog = useCallback((): void => {
    if (store.getSnapshot().openBook) setIsDialogOpen(true);
  }, [store]);
  const closeDialog = useCallback((): void => setIsDialogOpen(false), []);

  const actions = useMemo<BookBindingActions>(
    () => ({
      openDialog,
      closeDialog,
      announceOpenBook,
      announceClosedBook,
      bind,
      createAndBind,
      createDictionary: store.createDictionary,
      renameDictionary: store.renameDictionary,
      moveDictionaryTier: store.moveDictionaryTier,
      keepReading: store.keepReading,
      loadQuickAddView: store.loadQuickAddView,
    }),
    [openDialog, closeDialog, announceOpenBook, announceClosedBook, bind, createAndBind, store]
  );
  const handle = useMemo(() => ({ store, actions }), [store, actions]);
  const ui = useMemo(
    () => ({ isDialogOpen, fictionDictionaries }),
    [isDialogOpen, fictionDictionaries]
  );

  return (
    <BookBindingHandleContext.Provider value={handle}>
      <BookBindingUiContext.Provider value={ui}>{children}</BookBindingUiContext.Provider>
    </BookBindingHandleContext.Provider>
  );
}

function useHandle(hook: string): BookBindingHandle {
  const handle = useContext(BookBindingHandleContext);
  if (!handle) throw new Error(`${hook} must be used within a BookBindingProvider`);
  return handle;
}

/**
 * The fields of the binding this consumer reads, re-rendering only when `select`'s answer
 * changes (`Object.is`). Select a field or a value derived from fields, never the whole
 * snapshot: every publish replaces it, so a whole-snapshot consumer re-renders on each, hidden
 * tabs included (#111). `select` may be an inline arrow; it must return the same value for the
 * same snapshot.
 *
 * `frozen` keeps answering what this consumer last showed, so a publish does not re-render it;
 * the first render with `frozen` false reads the live value again. For a hidden tab
 * (`frozen: !isActive`): this delays a value, it drops nothing, since the binding is state, not
 * an event (`src/components/CLAUDE.md`, "Gating a reaction…").
 *
 * @throws when used outside a `BookBindingProvider`.
 */
export function useBookBindingSelector<T>(
  select: (snapshot: BookBindingSnapshot) => T,
  { frozen = false }: { frozen?: boolean } = {}
): T {
  const { store } = useHandle('useBookBindingSelector');
  const shown = useRef<{ value: T } | null>(null);
  const getSelection = (): T => {
    if (frozen && shown.current) return shown.current.value;
    const value = select(store.getSnapshot());
    shown.current = { value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, getSelection);
}

/** Every binding operation, one stable object. @throws outside a `BookBindingProvider`. */
export function useBookBindingActions(): BookBindingActions {
  return useHandle('useBookBindingActions').actions;
}

/** The dialog flag and the fiction dictionary list. @throws outside a `BookBindingProvider`. */
export function useBookBindingUi(): BookBindingUi {
  const ui = useContext(BookBindingUiContext);
  if (!ui) throw new Error('useBookBindingUi must be used within a BookBindingProvider');
  return ui;
}
