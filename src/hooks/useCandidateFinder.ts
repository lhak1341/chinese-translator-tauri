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

export interface CandidateDismissals {
  names: string[];
  /** Why the book's records can't be saved, or `null`; a run works either way. */
  unreadable: string | null;
  /** False until the records have loaded. */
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

/** One list for all, so a book with none dismissed does not re-render on every records write. */
const NONE_DISMISSED: string[] = [];

const selectStatus = (state: AppFileState<BookRecords>) => state.status;
const selectReason = (state: AppFileState<BookRecords>) => state.reason;

/**
 * One open book's run, from `CandidateFinderStore`. One book per instance (`BookReader` is keyed
 * by fingerprint, ADR-050), so unmounting cancels the run and drops the list.
 *
 * It reads no dictionary while rendering, so a Dictionary Store write does not re-render
 * `BookReader`. The hook that does, `useCandidateAdder`, is the panel's, which is mounted only
 * while it is open (ADR-117 addendum).
 */
export function useCandidateFinder(fingerprint: string): CandidateFinder {
  const { getDictionarySnapshot, betweenWrites } = useDictionaryActions();
  const { loadQuickAddView } = useBookBindingActions();

  // The store keeps the first functions it is given, which is safe: all are stable.
  const [store] = useState(
    () =>
      new CandidateFinderStore({
        fingerprint,
        loadQuickAddView,
        readDictionaries: getDictionarySnapshot,
        betweenWrites,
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
 * Selects only this book's list, so the position writes that land while reading (each a new
 * record, the same list) do not re-render the panel.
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
 * Re-renders its caller on every dictionary write. `view` is the quick-add view of the run whose
 * list is shown, or `null` while none is.
 */
export function useCandidateAdder(view: QuickAddView | null): CandidateAdder {
  const { dictionaries, addEntry, addEntries } = useDictionary();
  const { rules } = useTransformRules();

  const addChoices = useMemo(() => candidateAddChoices(view, dictionaries), [view, dictionaries]);
  const { opened } = addChoices;
  // Apart from the adder, which is new after every Add, so that an Add does not re-rank the list.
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
