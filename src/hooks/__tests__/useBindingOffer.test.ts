import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useBindingOffer, type UseBindingOfferOptions } from '../useBindingOffer';
import type { BookBinding } from '../../types/ReaderTypes';

const bindingState = vi.hoisted(() => ({
  binding: null as BookBinding | null,
  missingFictionDictionary: null as string | null,
  fictionDictionaries: [] as string[],
  applyError: null as string | null,
  isDialogOpen: false,
}));
// The snapshot fields and the provider's UI state, both read off the one object.
vi.mock('../../components/BookBindingContext', () => ({
  useBookBindingSelector: (select: (snapshot: typeof bindingState) => unknown) =>
    select(bindingState),
  useBookBindingUi: () => bindingState,
}));

const BOOK: UseBindingOfferOptions = {
  fileName: 'Tạp đồ 杂图.txt',
};

beforeEach(() => {
  bindingState.binding = null;
  bindingState.missingFictionDictionary = null;
  bindingState.fictionDictionaries = [];
  bindingState.applyError = null;
  bindingState.isDialogOpen = false;
});

describe('useBindingOffer', () => {
  it('an unanswered book shows the banner and prompts to bind', () => {
    const { result } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.shouldOffer).toBe(true);
    expect(result.current.buttonLabel).toBe('Bind dictionaries');
  });

  it('the answer "none" is an answer: no banner, and the button says so', () => {
    bindingState.binding = { fictionDictionary: null };
    const { result } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.shouldOffer).toBe(false);
    expect(result.current.buttonLabel).toBe('No fiction dictionary');
  });

  it('a bound book names its dictionary without the prefix', () => {
    bindingState.binding = { fictionDictionary: 'properNouns-f_TapDo' };
    const { result } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.shouldOffer).toBe(false);
    expect(result.current.buttonLabel).toBe('TapDo');
  });

  it('a bound dictionary that no longer exists shows the banner, naming it', () => {
    bindingState.binding = { fictionDictionary: 'properNouns-f_TapDo' };
    bindingState.missingFictionDictionary = 'properNouns-f_TapDo';
    const { result } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.shouldOffer).toBe(true);
    expect(result.current.missingDictionary).toBe('properNouns-f_TapDo');
    expect(result.current.buttonLabel).toBe('TapDo (missing)');
  });

  it('suggests from the file name, and says whether that dictionary already exists', () => {
    const { result, rerender } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.suggestion).toEqual({
      dictionaryId: 'properNouns-f_TapDo',
      exists: false,
    });

    bindingState.fictionDictionaries = ['properNouns-f_TapDo'];
    rerender();
    expect(result.current.suggestion.exists).toBe(true);
  });

  it('surfaces a failed apply while the dialog is closed — the only other place it shows', () => {
    bindingState.binding = { fictionDictionary: 'properNouns-f_TapDo' };
    bindingState.applyError = 'config write failed';
    const { result, rerender } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.applyError).toBe('config write failed');

    // The dialog shows the same error itself; saying it twice is noise.
    bindingState.isDialogOpen = true;
    rerender();
    expect(result.current.applyError).toBeNull();
  });

  it('has no apply error when the last apply succeeded', () => {
    const { result } = renderHook(() => useBindingOffer(BOOK));
    expect(result.current.applyError).toBeNull();
  });
});
