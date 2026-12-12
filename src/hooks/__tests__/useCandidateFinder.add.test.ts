import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const addEntry = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const addEntries = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const dictionaries = vi.hoisted(() => ({
  properNouns: {},
  'properNouns-f_Novel': {},
  characters: { 滕: 'Đằng' },
}));

vi.mock('../../components/dictionary/DictionaryContext', () => ({
  useDictionary: () => ({
    dictionaries,
    unreadDictionaryIds: [],
    getDictionarySnapshot: () => ({ dictionaries, unreadDictionaryIds: [] }),
    addEntry,
    addEntries,
  }),
}));
vi.mock('../../components/BookBindingContext', () => ({
  useBookBindingActions: () => ({ loadQuickAddView: vi.fn().mockResolvedValue(null) }),
}));
vi.mock('../useTransformRules', () => ({ useTransformRules: () => ({ rules: [] }) }));

import { useCandidateAdder } from '../useCandidateFinder';

describe('useCandidateAdder', () => {
  it('adds through the Dictionary Store: dictionary first, then source and the edited translation', async () => {
    const { result } = renderHook(() => useCandidateAdder(null));
    await result.current.add('滕青山', 'properNouns-f_Novel', 'Đằng Thanh Sơn', 'location');
    expect(addEntry).toHaveBeenCalledWith(
      'properNouns-f_Novel',
      '滕青山',
      'Đằng Thanh Sơn',
      expect.objectContaining({ allowAsPatternVariable: false, semanticType: 'location' })
    );
  });

  it('adds a batch through one addEntries call, each row to its own dictionary', async () => {
    const { result } = renderHook(() => useCandidateAdder(null));
    await result.current.addAll([
      {
        text: '滕青山',
        dictionaryId: 'properNouns',
        translation: ' Đằng Thanh Sơn ',
        semanticType: 'location',
      },
      {
        text: '云梦泽',
        dictionaryId: 'properNouns-f_Novel',
        translation: 'Vân Mộng Trạch',
        semanticType: '',
      },
    ]);
    expect(addEntries).toHaveBeenCalledOnce();
    expect(addEntries).toHaveBeenCalledWith([
      {
        dictionaryId: 'properNouns',
        source: '滕青山',
        translation: 'Đằng Thanh Sơn',
        metadata: { allowAsPatternVariable: false, semanticType: 'location' },
      },
      {
        dictionaryId: 'properNouns-f_Novel',
        source: '云梦泽',
        translation: 'Vân Mộng Trạch',
        metadata: { allowAsPatternVariable: false, semanticType: undefined },
      },
    ]);
  });

  it('offers only proper-noun dictionaries, never characters', () => {
    const { result } = renderHook(() => useCandidateAdder(null));
    expect(result.current.choices).not.toContain('characters');
    expect(result.current.choices).toContain('properNouns');
  });
});
