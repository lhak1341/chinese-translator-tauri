import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWindowedTranslation } from '../useWindowedTranslation';
import type { NativeTranslation } from '../../types/NativeEngineTypes';
import { fakeNativeEngine, WORDS } from '../../utils/reader/__tests__/fakeNativeEngine';

// Every frame has only just begun: on the real clock a loaded machine lands lines a frame late.
vi.mock(import('../../utils/reader/FramePacing'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    rafFramePacing: () => ({ ...original.rafFramePacing(), sinceFrameStart: () => 0 }),
  };
});

/**
 * The React adapter over the Window Filler (`src/utils/reader/NativeWindowFiller.ts`): that inputs
 * reach it, that its rows reach the panels, and that unmount disposes it. The fill's own rules are
 * tested once, in `NativeWindowFiller.test.ts`, without `renderHook`.
 */

const INITIAL = { linesVersion: 0, indexVersion: 1, isEnabled: true };

function render(
  lines: (string | undefined)[],
  translate = async (text: string): Promise<NativeTranslation> => fakeNativeEngine(WORDS)(text)
) {
  const getLine = (i: number): string | undefined => lines[i];
  const translateWindow = vi.fn(translate);
  const hook = renderHook(
    (props: typeof INITIAL) =>
      useWindowedTranslation({
        lineCount: lines.length,
        anchorLine: 0,
        viewportLines: lines.length,
        overscanLines: 0,
        getLine,
        translateWindow,
        ...props,
      }),
    { initialProps: INITIAL }
  );
  const text = () => hook.result.current.getRow.translation(0).text;
  return { ...hook, translateWindow, lines, text };
}

describe('useWindowedTranslation', () => {
  it('one call fills all three panels, through getters that keep their identity', async () => {
    const { result, translateWindow, text } = render(['张三说。']);
    const getters = result.current.getRow;
    expect(result.current.getRow.translation(0)).toMatchObject({
      text: '张三说。',
      isPending: true,
    });

    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));

    const { getRow } = result.current;
    expect(getRow).toBe(getters);
    expect(getRow.characterOnly(0).text).toBe('trương tam nói.');
    expect(getRow.original(0).segments?.map((run) => run.text)).toEqual(['张三', '说', '。']);
    expect(translateWindow).toHaveBeenCalledTimes(1);
  });

  it('moves contentVersion when a page lands and when a line lands', async () => {
    const { result, rerender, text } = render(['张三说。']);
    const before = result.current.contentVersion;
    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));
    const afterLine = result.current.contentVersion;
    expect(afterLine).toBeGreaterThan(before);

    rerender({ ...INITIAL, linesVersion: 1 });

    expect(result.current.contentVersion).not.toBe(afterLine);
  });

  it('a linesVersion bump asks the filler again, so an unfetched line is translated once it lands', async () => {
    const { rerender, translateWindow, lines, text } = render([undefined]);
    await act(async () => {});
    expect(translateWindow).not.toHaveBeenCalled();

    lines[0] = '张三说。';
    rerender({ ...INITIAL, linesVersion: 1 });

    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));
  });

  it('gives a new settle once the lines have landed', async () => {
    const { result, text } = render(['张三说。']);
    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));
    await waitFor(() => expect(result.current.settle).not.toBeNull());
    expect(result.current.isSettledNow()).toBe(true);
  });

  it('unmounting disposes the filler: the call in flight resolves and lands nowhere', async () => {
    let answer: () => void = () => {};
    const { result, unmount, translateWindow, text } = render(
      ['张三说。'],
      (sent) => new Promise((resolve) => (answer = () => resolve(fakeNativeEngine(WORDS)(sent))))
    );
    await waitFor(() => expect(translateWindow).toHaveBeenCalledTimes(1));
    unmount();

    answer();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(text()).toBe('张三说。');
    expect(result.current.isSettledNow()).toBe(false);
  });

  it('hidden, an edit asks for nothing; shown again, the line is translated with it', async () => {
    let index = { words: WORDS, version: 1 };
    const { rerender, translateWindow, text } = render(['张三说。'], async (sent) =>
      fakeNativeEngine(index.words, index.version)(sent)
    );
    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));

    rerender({ ...INITIAL, isEnabled: false });
    index = { words: { ...WORDS, 张三: { kind: 'name', translation: 'Zhang San' } }, version: 2 };
    rerender({ ...INITIAL, isEnabled: false, indexVersion: 2 });
    await act(async () => {});
    expect(translateWindow).toHaveBeenCalledTimes(1);
    expect(text()).toBe('Trương Tam nói.');

    rerender({ ...INITIAL, indexVersion: 2 });
    await waitFor(() => expect(text()).toBe('Zhang San nói.'));
    expect(translateWindow).toHaveBeenCalledTimes(2);
  });
});
