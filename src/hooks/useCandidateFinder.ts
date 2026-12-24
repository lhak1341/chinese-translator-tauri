import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAppFile } from './useAppFile';
import type { AppFileState } from '../utils/appFile';
import { useDictionary, useDictionaryActions } from '../components/dictionary/DictionaryContext';
import { useBookBindingActions } from '../components/BookBindingContext';
import { useTransformRules } from './useTransformRules';
import type { Candidate } from '../types/ReaderTypes';
import {
  candidateAddChoices,
  createCandidateAdder,
  type CandidateAdder,
} from '../utils/reader/CandidateAdd';
import { rankCandidates } from '../utils/reader/CandidateRanking';
import type { QuickAddView } from '../utils/dictionary/QuickAddTarget';
import {
  bookRecordsFile,
  dismissCandidate,
  dismissCandidates,
  restoreCandidate,
} from '../utils/reader/records/BookRecordsBackend';
import type { BookRecords } from '../types/ReaderTypes';
import {
  CandidateFinderStore,
  type CandidateFinderSnapshot,
} from '../utils/reader/CandidateFinderStore';

/** The names this book's reader dismissed, and the two ways to change them. */
export interface CandidateDismissals {
  names: string[];
  /** Why the book's records can't be saved, or `null`; a run works either way. */
  unreadable: string | null;
  /** False until the records have loaded, and for good when they could not. */
  canDismiss: boolean;
  dismiss: (text: string) => Promise<void>;
  /** Several names in one records write. */
  dismissAll: (texts: string[]) => Promise<void>;
  restore: (text: string) => Promise<void>;
}

export interface CandidateFinder {
  snapshot: CandidateFinderSnapshot;
  run: () => void;
  /** Stops a running run; a finished list stays. */
  cancel: () => void;
}

/** A stable empty list, so a book with none dismissed does not re-render on every records write. */
const NONE_DISMISSED: string[] = [];

const selectStatus = (state: AppFileState<BookRecords>) => state.status;
const selectReason = (state: AppFileState<BookRecords>) => state.reason;

/**
 * One open book's Candidate finder run, adapted to React from `CandidateFinderStore`.
 *
 * One book per instance (`BookReader` is keyed by fingerprint, ADR-050): unmounting — a
 * book switch, Back, or the encoding prompt — cancels the run and drops the list. The store
 * decides what a run reads (the open book's quick-add view, then the Dictionary Store's own
 * snapshot, then the background); this hook only hands it the two sources React owns.
 *
 * It reads no dictionary while rendering, so a Dictionary Store write does not re-render its
 * caller, the memoized `BookReader`. What a row adds and dismisses is the panel's
 * (`useCandidateAdder`, `useCandidateDismissals`), which renders only while it is open.
 */
export function useCandidateFinder(fingerprint: string): CandidateFinder {
  const { getDictionarySnapshot } = useDictionaryActions();
  const { loadQuickAddView } = useBookBindingActions();

  // Both sources are stable (the Dictionary Store's and the binding store's own methods).
  const [store] = useState(
    () =>
      new CandidateFinderStore({
        fingerprint,
        loadQuickAddView,
        readDictionaries: getDictionarySnapshot,
      })
  );
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);

  useEffect(() => {
    store.open();
    return () => store.dispose();
  }, [store]);

  return {
    snapshot,
    run: () => void store.run(),
    cancel: store.cancel,
  };
}

/**
 * The names this book's reader dismissed, read from the book's records.
 *
 * Only this book's list is read, so the position writes that land while reading (each a new
 * record, the same list) do not re-render the panel. The load these start is not a spare read:
 * a success is cached, so the finder's background read costs no IPC.
 */
export function useCandidateDismissals(fingerprint: string): CandidateDismissals {
  const names = useAppFile(
    bookRecordsFile,
    useCallback(
      (state: AppFileState<BookRecords>) =>
        state.value?.[fingerprint]?.dismissedCandidates ?? NONE_DISMISSED,
      [fingerprint]
    )
  );
  const recordsStatus = useAppFile(bookRecordsFile, selectStatus);
  const unreadable = useAppFile(bookRecordsFile, selectReason);
  return useMemo(
    (): CandidateDismissals => ({
      names,
      unreadable,
      canDismiss: recordsStatus === 'loaded',
      dismiss: (text) => dismissCandidate(fingerprint, text),
      dismissAll: (texts) => dismissCandidates(fingerprint, texts),
      restore: (text) => restoreCandidate(fingerprint, text),
    }),
    [names, unreadable, recordsStatus, fingerprint]
  );
}

/**
 * What a row's Add reads and writes; follows the Dictionary Store, so its caller re-renders on
 * every dictionary write. `view` is the quick-add view of the run whose list is shown (it says
 * which dictionaries are active), or `null` before a run lands.
 */
export function useCandidateAdder(view: QuickAddView | null): CandidateAdder {
  const { dictionaries, addEntry, addEntries } = useDictionary();
  const { rules } = useTransformRules();

  const addChoices = useMemo(() => candidateAddChoices(view, dictionaries), [view, dictionaries]);
  const { opened } = addChoices;
  // Apart from the adder so adding an entry (new dictionaries) does not re-rank the list: it
  // reads no dictionary, since pattern coverage was applied when the run landed.
  const rank = useCallback(
    (candidates: readonly Candidate[]) => rankCandidates(candidates, rules, opened),
    [rules, opened]
  );

  return useMemo(
    (): CandidateAdder =>
      createCandidateAdder({
        addChoices,
        dictionaries,
        rules,
        rank,
        writers: { addEntry, addEntries },
      }),
    [addChoices, dictionaries, rules, rank, addEntry, addEntries]
  );
}
