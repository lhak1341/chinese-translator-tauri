import { describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useReaderHighlight } from '../useReaderHighlight';
import type { NativeEntry } from '../../utils/reader/NativeLines';

const entryA: NativeEntry = { line: 3, start: 0, end: 2 };
const entryB: NativeEntry = { line: 3, start: 2, end: 3 };

describe('useReaderHighlight', () => {
  it('starts with nothing lit', () => {
    const { result } = renderHook(() => useReaderHighlight());
    expect(result.current.highlight).toBeNull();
  });

  it('toggleHighlight lights an entry, then clears it on a second click of the same entry', () => {
    const { result } = renderHook(() => useReaderHighlight());

    act(() => result.current.toggleHighlight(entryA));
    expect(result.current.highlight).toEqual(entryA);

    act(() => result.current.toggleHighlight(entryA));
    expect(result.current.highlight).toBeNull();
  });

  it('clicking a different entry while one is lit switches to the new one', () => {
    const { result } = renderHook(() => useReaderHighlight());

    act(() => result.current.toggleHighlight(entryA));
    act(() => result.current.toggleHighlight(entryB));

    expect(result.current.highlight).toEqual(entryB);
  });
});
