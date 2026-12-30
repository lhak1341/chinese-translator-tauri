import { useMemo } from 'react';
import { useBookBindingSelector, useBookBindingUi } from '../components/BookBindingContext';
import {
  bindingLabel,
  fictionDisplayName,
  suggestFictionDictionary,
  type FictionSuggestion,
} from '../utils/reader/FictionDictionarySuggestion';

export interface UseBindingOfferOptions {
  fileName: string;
}

export interface BindingOffer {
  suggestion: FictionSuggestion;
  /** The book has never answered the binding question, or its bound dictionary no longer
   * exists. Whether the reader has waved the offer away this time is the banner's own
   * state (`BindingNotices`), not this. */
  shouldOffer: boolean;
  /** The bound dictionary that no longer exists. */
  missingDictionary: string | null;
  buttonLabel: string;
  /**
   * Why the book's dictionaries are not what its binding says, while the dialog is closed.
   * Reading carries on after a failed apply, so the engine may still hold the previous book's
   * fiction dictionary — the reader has to be told. The dialog shows the same error itself, so
   * this is `null` while it is open.
   */
  applyError: string | null;
}

/** Holds no state: the three pieces of binding UI (`ReaderBinding.tsx`) each call it. */
export function useBindingOffer({ fileName }: UseBindingOfferOptions): BindingOffer {
  const binding = useBookBindingSelector((snapshot) => snapshot.binding);
  const missingFictionDictionary = useBookBindingSelector(
    (snapshot) => snapshot.missingFictionDictionary
  );
  const applyError = useBookBindingSelector((snapshot) => snapshot.applyError);
  const { fictionDictionaries, isDialogOpen } = useBookBindingUi();
  const suggestion = useMemo(
    () => suggestFictionDictionary(fileName, fictionDictionaries),
    [fileName, fictionDictionaries]
  );

  // `binding === null` is "never answered". `{ fictionDictionary: null }` is the answer
  // "none", and must not re-offer — collapsing the two is how this asks forever.
  const isUnbound = binding === null;

  const buttonLabel = missingFictionDictionary
    ? `${fictionDisplayName(missingFictionDictionary)} (missing)`
    : bindingLabel(binding, 'Bind dictionaries');

  return {
    suggestion,
    shouldOffer: isUnbound || missingFictionDictionary !== null,
    missingDictionary: missingFictionDictionary,
    buttonLabel,
    applyError: isDialogOpen ? null : applyError,
  };
}
