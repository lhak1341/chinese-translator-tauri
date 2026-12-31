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
import { createDictionary } from '../utils/dictionary/DictionaryPairs';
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

export type { BookBindingSnapshot, DictionaryRenameResult, OpenBookIdentity, TierMoveResult };

/** What the provider owns itself, as React state: not store fields, so no selector reads them. */
export interface BookBindingUi {
  isDialogOpen: boolean;
  fictionDictionaries: string[];
}

/** Every binding operation. One object, made once: reading it re-renders nothing. All but the two
 * dialog ones are `BookBindingStore`'s, documented there. The announces, and an answer once it
 * lands, also close the dialog. */
export interface BookBindingActions {
  openDialog: () => void;
  closeDialog: () => void;
  announceOpenBook: (
    book: OpenBookIdentity,
    binding: BookBinding | null,
    dictionarySet: BookDictionarySet | null
  ) => Promise<void>;
  announceClosedBook: () => void;
  bind: (fictionDictionary: string | null) => Promise<void>;
  createAndBind: (rawName: string) => Promise<void>;
  createDictionary: (
    dictionaryId: string,
    options?: { activate?: boolean }
  ) => Promise<DictionaryCreateOutcome>;
  loadQuickAddView: () => Promise<QuickAddView | null>;
  renameDictionary: (oldId: string, newId: string) => Promise<DictionaryRenameResult>;
  moveDictionaryTier: (dictionaryId: string) => Promise<TierMoveResult>;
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
 * The adapter over `BookBindingStore`. It owns only what is React's: the dictionary dialog's open
 * flag and where the store's inputs come from.
 *
 * It sits above the tab container rather than inside the Reader because the open book's binding is
 * authoritative for the fiction slice of `activeProperNouns`: Configuration can then show it
 * read-only, without two tabs writing that slice from opposite directions.
 */
export function BookBindingProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { loadDictionary, renameDictionaryFiles, subscribeRenames, dictionaryTypes } =
    useDictionary();

  // The store is made once; what it needs from other contexts reaches it through this ref,
  // so a changed identity is picked up at the next call instead of needing a new store.
  const latest = useRef({ loadDictionary, renameDictionaryFiles, subscribeRenames });
  latest.current = { loadDictionary, renameDictionaryFiles, subscribeRenames };

  const [store] = useState(() => {
    const pairOps = {
      loadDictionary: (dictionaryId: string) => latest.current.loadDictionary(dictionaryId),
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
      renameDictionary: (oldId, newId) => latest.current.renameDictionaryFiles(oldId, newId),
      onRename: (listener) => latest.current.subscribeRenames(listener),
    });
  });
  useEffect(() => {
    store.attach();
    return () => store.detach();
  }, [store]);

  const [isDialogOpen, setIsDialogOpen] = useState(false);

  // A view of the Dictionary Store's list, not a second copy (ADR-062).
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

  // The dialog renders only inside `BookReader`: with no book open the flag would stay on with
  // nothing to render it.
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

export function useBookBindingActions(): BookBindingActions {
  return useHandle('useBookBindingActions').actions;
}

export function useBookBindingUi(): BookBindingUi {
  const ui = useContext(BookBindingUiContext);
  if (!ui) throw new Error('useBookBindingUi must be used within a BookBindingProvider');
  return ui;
}
