import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { installFakeAppFile } from '../../test/fakeAppFile';
import { invalidateBookRecords } from '../../utils/reader/records/BookRecordsBackend';
import { makeBookRecord } from '../../utils/reader/records/__tests__/bookRecordFixture';
import type { BookRecords } from '../../types/ReaderTypes';

vi.mock('../../components/dictionary/DictionaryContext', () => ({
  useDictionary: () => ({
    dictionaries: {},
    unreadDictionaryIds: [],
    getDictionarySnapshot: () => ({ dictionaries: {}, unreadDictionaryIds: [] }),
    addEntry: vi.fn(),
  }),
}));
vi.mock('../../components/BookBindingContext', () => ({
  useBookBindingActions: () => ({ loadQuickAddView: vi.fn().mockResolvedValue(null) }),
}));
vi.mock('../useTransformRules', () => ({ useTransformRules: () => ({ rules: [] }) }));

import { useCandidateDismissals } from '../useCandidateFinder';

function install(initial: BookRecords) {
  invalidateBookRecords();
  global.window.electronAPI = {} as unknown as typeof window.electronAPI;
  return installFakeAppFile({ load: 'loadBookRecords', save: 'saveBookRecords' }, initial);
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('useCandidateDismissals', () => {
  it('a dismiss persists in the book record and a restore takes it out again', async () => {
    const { disk } = install({ fp1: makeBookRecord() });
    const { result } = renderHook(() => useCandidateDismissals('fp1'));
    await waitFor(() => expect(result.current.canDismiss).toBe(true));

    await act(() => result.current.dismiss('滕青山'));
    expect(result.current.names).toEqual(['滕青山']);
    expect((disk.data as BookRecords).fp1.dismissedCandidates).toEqual(['滕青山']);

    await act(() => result.current.restore('滕青山'));
    expect(result.current.names).toEqual([]);
    expect((disk.data as BookRecords).fp1.dismissedCandidates).toEqual([]);
  });

  it('a batch dismiss persists every name in one write', async () => {
    const { disk, save } = install({ fp1: makeBookRecord() });
    const { result } = renderHook(() => useCandidateDismissals('fp1'));
    await waitFor(() => expect(result.current.canDismiss).toBe(true));
    save.mockClear();

    await act(() => result.current.dismissAll(['滕青山', '云梦泽']));
    expect(save).toHaveBeenCalledOnce();
    expect((disk.data as BookRecords).fp1.dismissedCandidates).toEqual(['滕青山', '云梦泽'].sort());
  });

  it('a name dismissed earlier is still dismissed after a restart', async () => {
    install({ fp1: makeBookRecord({ dismissedCandidates: ['滕青山'] }) });
    const { result } = renderHook(() => useCandidateDismissals('fp1'));
    await waitFor(() => expect(result.current.names).toEqual(['滕青山']));
  });

  it('a book whose records cannot be read cannot dismiss, and says why', async () => {
    const { load, save } = install({});
    load.mockResolvedValue({ success: false, error: 'EACCES' } as never);
    const { result } = renderHook(() => useCandidateDismissals('fp1'));
    await waitFor(() => expect(result.current.unreadable).toMatch(/not saving over it/));

    expect(result.current.canDismiss).toBe(false);
    await act(() => result.current.dismiss('滕青山').catch(() => {}));
    expect(save).not.toHaveBeenCalled();
  });
});
