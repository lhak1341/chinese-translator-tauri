import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useWindowedTranslation } from '../useWindowedTranslation';
import type { ChunkTranslationResult, GlossResult } from '../useWindowedTranslation';
import { fakeNativeEngine, WORDS } from '../../utils/reader/__tests__/fakeNativeEngine';
import { PACED, type PaceableCall } from '../../utils/reader/ReaderEngine';

// Every frame has only just begun: on the real clock a loaded machine lands lines a frame late.
vi.mock(import('../../utils/reader/FramePacing'), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    rafFramePacing: () => ({ ...original.rafFramePacing(), sinceFrameStart: () => 0 }),
  };
});

/**
 * The React adapter over the Window Filler (`src/utils/reader/WindowFiller.ts`): that inputs
 * reach it, that its rows reach the panels, and that unmount disposes it. The fill's own
 * rules — ordering, the two staleness signals, invalidation, `isTranslating` — are tested
 * once, in `WindowFiller.test.ts`, without `renderHook` (architecture review 2026-09-30,
 * candidate #2).
 */

const chunkResult = (translatedText: string): ChunkTranslationResult => ({
  translatedText,
  semanticArrays: null,
  prebuiltSegments: [],
});

const glossResult = (translatedText: string): GlossResult => ({
  translatedText,
  semanticArrays: null,
});

function render(
  lines: (string | undefined)[],
  chunkImpl = async (text: string): Promise<ChunkTranslationResult> => chunkResult(`T(${text})`)
) {
  const getLine = (i: number): string | undefined => lines[i];
  const translateChunk = vi.fn(chunkImpl);
  const translateGloss = vi.fn(async (text: string) => glossResult(`G(${text})`));
  const translateWindow = vi.fn();
  const hook = renderHook(
    (props: { linesVersion: number; anchorLine: number }) =>
      useWindowedTranslation({
        lineCount: lines.length,
        anchorLine: props.anchorLine,
        viewportLines: lines.length,
        overscanLines: 0,
        linesVersion: props.linesVersion,
        getLine,
        translateChunk: translateChunk as unknown as PaceableCall<ChunkTranslationResult>,
        translateGloss: translateGloss as unknown as PaceableCall<GlossResult>,
        dictionaryVersion: 0,
        isEnabled: true,
        native: { isOn: false, translateWindow, indexVersion: 0, isVisible: true },
      }),
    { initialProps: { linesVersion: 0, anchorLine: 0 } }
  );
  return { ...hook, translateChunk, translateGloss, lines };
}

describe('useWindowedTranslation — the adapter', () => {
  it('hands the filler’s rows to the panels, through getters that keep their identity', async () => {
    const { result } = render(['你好']);
    const getters = result.current.getRow;

    await waitFor(() => expect(result.current.isTranslating).toBe(false));

    expect(result.current.getRow).toBe(getters);
    expect(result.current.getRow.translation(0).text).toBe('T(你好)');
    expect(result.current.getRow.characterOnly(0).text).toBe('G(你好)');
  });

  it('the filler’s chunk and gloss calls ask for the frame budget (PACED)', async () => {
    const { result, translateChunk, translateGloss } = render(['你好']);
    await waitFor(() => expect(result.current.isTranslating).toBe(false));

    expect(translateChunk).toHaveBeenCalledWith('你好', PACED);
    expect(translateGloss).toHaveBeenCalledWith('你好', PACED);
  });

  it('moves contentVersion when a page lands and when a chunk lands', async () => {
    const { result, rerender } = render(['你好']);
    await waitFor(() => expect(result.current.isTranslating).toBe(false));
    const afterChunk = result.current.contentVersion;
    expect(afterChunk).toBeGreaterThan(0);

    rerender({ linesVersion: 1, anchorLine: 0 });

    expect(result.current.contentVersion).not.toBe(afterChunk);
  });

  it('a linesVersion bump asks the filler again, so a plan blocked on an unfetched line re-runs', async () => {
    const { result, rerender, translateChunk, lines } = render(['你好在此', undefined, '确认完毕']);
    await waitFor(() => expect(result.current.isTranslating).toBe(false));
    expect(translateChunk).not.toHaveBeenCalled();

    lines[1] = '';
    rerender({ linesVersion: 1, anchorLine: 0 });

    await waitFor(() => expect(translateChunk).toHaveBeenCalledTimes(2));
  });

  it('unmounting disposes the filler: the call in flight resolves and lands nowhere', async () => {
    let resolveChunk: (r: ChunkTranslationResult) => void = () => {};
    const { unmount, translateChunk } = render(
      ['你好'],
      () => new Promise<ChunkTranslationResult>((resolve) => (resolveChunk = resolve))
    );
    await waitFor(() => expect(translateChunk).toHaveBeenCalledTimes(1));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    unmount();

    resolveChunk(chunkResult('Hello'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // No state update on an unmounted component, and no gloss call for a disposed filler.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe('useWindowedTranslation — the engine setting', () => {
  const lines = ['张三说。'];
  const getLine = (i: number): string | undefined => lines[i];

  function renderSwitch(isOn: boolean) {
    const engine = fakeNativeEngine(WORDS);
    let answerNative: () => void = () => {};
    const translateWindow = vi.fn(
      (text: string) =>
        new Promise<ReturnType<typeof engine>>((r) => (answerNative = () => r(engine(text))))
    );
    let answerToday: () => void = () => {};
    const translateChunk = vi.fn(
      () =>
        new Promise<ChunkTranslationResult>((r) => (answerToday = () => r(chunkResult('Today'))))
    );
    let answerGloss: () => void = () => {};
    const translateGloss = vi.fn(
      () => new Promise<GlossResult>((r) => (answerGloss = () => r(glossResult('today gloss'))))
    );
    const hook = renderHook(
      (props: { isOn: boolean }) =>
        useWindowedTranslation({
          lineCount: 1,
          anchorLine: 0,
          viewportLines: 1,
          overscanLines: 0,
          linesVersion: 0,
          getLine,
          translateChunk: translateChunk as unknown as PaceableCall<ChunkTranslationResult>,
          translateGloss: translateGloss as unknown as PaceableCall<GlossResult>,
          dictionaryVersion: 0,
          isEnabled: true,
          native: { isOn: props.isOn, translateWindow, indexVersion: 1, isVisible: true },
        }),
      { initialProps: { isOn } }
    );
    const answer = (which: 'native' | 'today' | 'gloss') =>
      act(async () =>
        ({ native: () => answerNative(), today: () => answerToday(), gloss: () => answerGloss() })[
          which
        ]()
      );
    const text = () => hook.result.current.getRow.translation(0).text;
    return { ...hook, translateChunk, translateGloss, translateWindow, answer, text };
  }

  it('hidden, an edit asks for nothing; shown again, the line is translated with it', async () => {
    let index = { words: WORDS, version: 1 };
    const translateWindow = vi.fn(async (text: string) =>
      fakeNativeEngine(index.words, index.version)(text)
    );
    const unused = vi.fn();
    const { result, rerender } = renderHook(
      (props: { indexVersion: number; isVisible: boolean }) =>
        useWindowedTranslation({
          lineCount: 1,
          anchorLine: 0,
          viewportLines: 1,
          overscanLines: 0,
          linesVersion: 0,
          getLine,
          translateChunk: unused as unknown as PaceableCall<ChunkTranslationResult>,
          translateGloss: unused as unknown as PaceableCall<GlossResult>,
          dictionaryVersion: 0,
          isEnabled: props.isVisible,
          native: { isOn: true, translateWindow, ...props },
        }),
      { initialProps: { indexVersion: 1, isVisible: true } }
    );
    const text = () => result.current.getRow.translation(0).text;
    await waitFor(() => expect(text()).toBe('Trương Tam nói.'));

    rerender({ indexVersion: 1, isVisible: false });
    index = { words: { ...WORDS, 张三: { kind: 'name', translation: 'Zhang San' } }, version: 2 };
    rerender({ indexVersion: 2, isVisible: false });
    await act(async () => {});
    expect(translateWindow).toHaveBeenCalledTimes(1);
    expect(text()).toBe('Trương Tam nói.');

    rerender({ indexVersion: 2, isVisible: true });
    await waitFor(() => expect(text()).toBe('Zhang San nói.'));
    expect(translateWindow).toHaveBeenCalledTimes(2);
  });

  it('off, only today’s engine is asked', async () => {
    const { translateWindow, answer, text } = renderSwitch(false);
    await answer('today');
    expect(text()).toBe('Today');
    expect(translateWindow).not.toHaveBeenCalled();
  });

  it('on, one call fills all three panels and today’s engine is not asked', async () => {
    const { result, translateChunk, translateGloss, translateWindow, answer } = renderSwitch(true);
    await answer('native');
    const { getRow } = result.current;
    expect(getRow.translation(0).text).toBe('Trương Tam nói.');
    expect(getRow.characterOnly(0).text).toBe('trương tam nói.');
    expect(getRow.original(0).segments?.map((run) => run.text)).toEqual(['张三', '说', '。']);
    expect(translateWindow).toHaveBeenCalledTimes(1);
    expect(translateChunk).not.toHaveBeenCalled();
    expect(translateGloss).not.toHaveBeenCalled();
  });

  it('a change takes effect at once, and the text stays until the other engine’s lands', async () => {
    const { result, rerender, answer, text } = renderSwitch(false);
    await answer('today');
    await answer('gloss');

    rerender({ isOn: true });
    expect(text()).toBe('Today');
    await answer('native');
    expect(text()).toBe('Trương Tam nói.');

    // Back: today's text is still there, so it shows without a call, and the panels are told.
    const { getRow } = result.current;
    rerender({ isOn: false });
    expect(text()).toBe('Today');
    expect(result.current.getRow).not.toBe(getRow);
  });

  it('turned off before today’s engine has the line, the native text stays until it does', async () => {
    const { result, rerender, answer, text } = renderSwitch(true);
    const gloss = () => result.current.getRow.characterOnly(0).text;
    await answer('native');
    rerender({ isOn: false });
    expect(text()).toBe('Trương Tam nói.');
    // Its gloss comes later. Until then no panel changes, or a click would not light all three.
    await answer('today');
    expect([text(), gloss()]).toEqual(['Trương Tam nói.', 'trương tam nói.']);
    await answer('gloss');
    expect([text(), gloss()]).toEqual(['Today', 'today gloss']);
  });
});
