/**
 * A history entry's effects (`HistoryEffects`): what undoing and redoing it also does outside
 * the dictionaries — a partial consolidation's intentional mark. Over the real Dictionary
 * Store on the fake dictionary disk.
 */
import { describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { createDictionaryStore } from '../DictionaryStore';
import { useDictionaryHistory } from '../useDictionaryHistory';
import { planUpdate } from '../../../utils/dictionary/DictionaryEdit';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

async function setup() {
  const fake = fakeDictionaryDisk({ properNouns: { 张三: entry('Trương Tam') } });
  const store = createDictionaryStore(fake.deps);
  await store.loadAll();
  const { result } = renderHook(() => useDictionaryHistory(store));
  const edit = (translation: string, effects?: Parameters<typeof result.current.record>[1]) =>
    act(async () => {
      await store.commit(
        (d) => planUpdate(d, 'properNouns', '张三', '张三', translation),
        (e) => result.current.record(e, effects)
      );
    });
  return { result, edit, store };
}

describe('history effects', () => {
  test("undo runs the undone entry's undone, redo its redone, each once", async () => {
    const { result, edit } = await setup();
    const effects = { undone: vi.fn(), redone: vi.fn() };
    await edit('Trương Ba', effects);
    await edit('Trương Bốn');

    await act(() => result.current.undo());
    expect(effects.undone).not.toHaveBeenCalled();
    await act(() => result.current.undo());
    expect(effects.undone).toHaveBeenCalledTimes(1);
    expect(effects.redone).not.toHaveBeenCalled();

    await act(() => result.current.redo());
    expect(effects.redone).toHaveBeenCalledTimes(1);
    expect(effects.undone).toHaveBeenCalledTimes(1);
  });

  test('a refused undo runs nothing', async () => {
    const { result, edit, store } = await setup();
    const effects = { undone: vi.fn(), redone: vi.fn() };
    await edit('Trương Ba', effects);
    // Changed outside history since: the inverse is refused as stale.
    await store.commit((d) => planUpdate(d, 'properNouns', '张三', '张三', 'Trương Năm'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await act(() => result.current.undo())).toBe(false);
    expect(effects.undone).not.toHaveBeenCalled();
  });
});
