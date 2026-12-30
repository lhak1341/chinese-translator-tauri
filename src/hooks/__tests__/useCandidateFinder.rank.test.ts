import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const store = vi.hoisted(() => ({
  dictionaries: { properNouns: {}, patterns: { '#星X': {} } } as Record<string, object>,
}));
const addEntry = vi.hoisted(() => vi.fn());
const addEntries = vi.hoisted(() => vi.fn());
const rules = vi.hoisted(() => []);

vi.mock('../../components/dictionary/DictionaryContext', () => ({
  useDictionary: () => ({
    dictionaries: store.dictionaries,
    unreadDictionaryIds: [],
    getDictionarySnapshot: () => ({ dictionaries: store.dictionaries, unreadDictionaryIds: [] }),
    addEntry,
    addEntries,
  }),
}));
vi.mock('../../components/BookBindingContext', () => ({
  useBookBindingActions: () => ({ loadQuickAddView: vi.fn().mockResolvedValue(null) }),
}));
vi.mock('../useTransformRules', () => ({ useTransformRules: () => ({ rules }) }));

import { useCandidateAdder } from '../useCandidateFinder';

describe('useCandidateAdder rank', () => {
  // A new `rank` would make the panel re-rank every survivor.
  it('keeps its identity when the dictionaries change, as after an Add', () => {
    const { result, rerender } = renderHook(() => useCandidateAdder(null));
    const before = result.current.rank;

    store.dictionaries = { ...store.dictionaries, properNouns: { 滕青山: 'Đằng Thanh Sơn' } };
    rerender();

    expect(result.current.isAdded('滕青山')).toBe(true);
    expect(result.current.rank).toBe(before);
  });
});
