import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useOutlineTranslations } from '../useOutlineTranslations';
import type { OutlineGate } from '../useOutlineTranslations';
import { OutlineBatchDeclinedError } from '../../utils/reader/ReaderEngine';
import type { OutlineBatchCall, OutlineBatchOptions } from '../../utils/reader/ReaderEngine';
import { logger } from '../../utils/logger';

import type { ChapterHeader } from '../../types/ReaderTypes';

type TitleFn = (text: string, options: OutlineBatchOptions) => Promise<string>;

/** A fake title-batch call, typed as the hook takes it. */
function titleCall(impl: TitleFn = async (text) => text): Mock<TitleFn> & OutlineBatchCall {
  return vi.fn(impl) as Mock<TitleFn> & OutlineBatchCall;
}

/** Open since the first settle, and still open at every batch's turn. */
const OPEN: OutlineGate = { opening: 1, isOpen: () => true };
const SHUT: OutlineGate = { opening: null, isOpen: () => false };

describe('useOutlineTranslations', () => {
  it('translates headers nearest priorityLine first, one batch call, split back into titles', async () => {
    const headers: ChapterHeader[] = [
      { line: 0, title: 'Chapter One' },
      { line: 100, title: 'Chapter Two' },
    ];
    const translateBatch = titleCall(async (text: string) =>
      text
        .split('\n')
        .map((t) => `VN:${t}`)
        .join('\n')
    );

    const { result } = renderHook(() =>
      useOutlineTranslations({
        headers,
        priorityLine: 100,
        translateBatch,
        dictionaryVersion: 0,
        gate: OPEN,
      })
    );

    await waitFor(() => expect(result.current.isTranslating).toBe(false));

    expect(translateBatch).toHaveBeenCalledTimes(1);
    // Nearest priorityLine (100) is ordered first within the one packed batch.
    expect(translateBatch).toHaveBeenCalledWith('Chapter Two\nChapter One', expect.anything());
    expect(result.current.getTranslatedTitle(100)).toBe('VN:Chapter Two');
    expect(result.current.getTranslatedTitle(0)).toBe('VN:Chapter One');
  });

  it('a dictionaryVersion bump invalidates without discarding: the stale title stays until its replacement lands', async () => {
    const headers: ChapterHeader[] = [{ line: 0, title: 'Chapter One' }];
    const translateBatch = titleCall().mockResolvedValueOnce('Xin chao');

    const { result, rerender } = renderHook(
      (props: { dictionaryVersion: number }) =>
        useOutlineTranslations({
          headers,
          priorityLine: 0,
          translateBatch,
          dictionaryVersion: props.dictionaryVersion,
          gate: OPEN,
        }),
      { initialProps: { dictionaryVersion: 0 } }
    );

    await waitFor(() => expect(result.current.getTranslatedTitle(0)).toBe('Xin chao'));

    let resolveSecond: (text: string) => void = () => {};
    translateBatch.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveSecond = resolve;
        })
    );
    rerender({ dictionaryVersion: 1 });

    await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(2));
    expect(result.current.getTranslatedTitle(0)).toBe('Xin chao');

    resolveSecond('Chào lại');
    await waitFor(() => expect(result.current.getTranslatedTitle(0)).toBe('Chào lại'));
  });

  it('a failed batch is isolated: the rest of the outline still translates', async () => {
    const headers: ChapterHeader[] = [
      { line: 0, title: '字'.repeat(500) }, // forces its own batch (BATCH_TARGET_CHARS = 200)
      { line: 1, title: 'Chapter Two' },
    ];
    const translateBatch = titleCall(async (text: string) => {
      if (text.startsWith('字')) throw new Error('engine exploded');
      return text
        .split('\n')
        .map((t) => `VN:${t}`)
        .join('\n');
    });

    const { result } = renderHook(() =>
      useOutlineTranslations({
        headers,
        priorityLine: 0,
        translateBatch,
        dictionaryVersion: 0,
        gate: OPEN,
      })
    );

    await waitFor(() => expect(result.current.isTranslating).toBe(false));

    expect(translateBatch).toHaveBeenCalledTimes(2);
    expect(result.current.getTranslatedTitle(0)).toBeUndefined();
    expect(result.current.getTranslatedTitle(1)).toBe('VN:Chapter Two');
  });

  describe('a re-plan mid-batch (stale) keeps the batch already in flight', () => {
    // Two headers that cannot share a batch (BATCH_TARGET_CHARS = 200), so the first is in
    // flight while the second waits.
    const headers: ChapterHeader[] = [
      { line: 0, title: '字'.repeat(500) },
      { line: 1000, title: 'Chapter Two' },
    ];

    function deferredEngine() {
      const pending: Array<{ text: string; resolve: (text: string) => void }> = [];
      const translateBatch = titleCall(
        (text: string) =>
          new Promise<string>((resolve) => {
            pending.push({ text, resolve });
          })
      );
      const answer = (index: number) =>
        pending[index].resolve(
          pending[index].text
            .split('\n')
            .map((t) => `VN:${t.slice(0, 3)}`)
            .join('\n')
        );
      return { translateBatch, pending, answer };
    }

    it('a priorityLine change caches the landed batch and does not re-request it', async () => {
      const { translateBatch, answer } = deferredEngine();
      const { result, rerender } = renderHook(
        (props: { priorityLine: number }) =>
          useOutlineTranslations({
            headers,
            priorityLine: props.priorityLine,
            translateBatch,
            dictionaryVersion: 0,
            gate: OPEN,
          }),
        { initialProps: { priorityLine: 0 } }
      );

      await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(1));
      rerender({ priorityLine: 1000 });
      answer(0);

      await waitFor(() => expect(result.current.getTranslatedTitle(0)).toBe('VN:字字字'));
      // The re-plan asks only for what is neither landed nor already in flight.
      await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(2));
      expect(translateBatch).toHaveBeenLastCalledWith('Chapter Two', expect.anything());
    });

    it('the gate shutting lets the in-flight batch land but starts no further batch', async () => {
      const { translateBatch, answer } = deferredEngine();
      const { result, rerender } = renderHook(
        (props: { gate: OutlineGate }) =>
          useOutlineTranslations({
            headers,
            priorityLine: 0,
            translateBatch,
            dictionaryVersion: 0,
            gate: props.gate,
          }),
        { initialProps: { gate: OPEN } }
      );

      await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(1));
      rerender({ gate: SHUT });
      answer(0);

      await waitFor(() => expect(result.current.getTranslatedTitle(0)).toBe('VN:字字字'));
      await waitFor(() => expect(result.current.isTranslating).toBe(false));
      expect(translateBatch).toHaveBeenCalledTimes(1);
    });

    it('unmounting mid-batch lets nothing further reach the engine', async () => {
      // A book switch is an unmount (BookReader is keyed by fingerprint), and the engine
      // queue outlives it: any batch the old book sent after this would wait ahead of the
      // new book's own text.
      const { translateBatch, answer } = deferredEngine();
      const { unmount } = renderHook(() =>
        useOutlineTranslations({
          headers,
          priorityLine: 0,
          translateBatch,
          dictionaryVersion: 0,
          gate: OPEN,
        })
      );

      await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(1));
      unmount();
      answer(0);

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(translateBatch).toHaveBeenCalledTimes(1);
    });
  });

  it('a shut gate never calls the engine', async () => {
    const headers: ChapterHeader[] = [{ line: 0, title: 'Chapter One' }];
    const translateBatch = titleCall();

    renderHook(() =>
      useOutlineTranslations({
        headers,
        priorityLine: 0,
        translateBatch,
        dictionaryVersion: 0,
        gate: SHUT,
      })
    );

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(translateBatch).not.toHaveBeenCalled();
  });

  it('packs batches of about 200 characters', async () => {
    const headers: ChapterHeader[] = [
      { line: 0, title: '一'.repeat(120) },
      { line: 1, title: '二'.repeat(120) },
      { line: 2, title: '三'.repeat(40) },
    ];
    const translateBatch = titleCall(async (text: string) => text);
    const { result } = renderHook(() =>
      useOutlineTranslations({
        headers,
        priorityLine: 0,
        translateBatch,
        dictionaryVersion: 0,
        gate: OPEN,
      })
    );
    await waitFor(() => expect(result.current.isTranslating).toBe(false));

    expect(translateBatch.mock.calls.map(([text]) => text.length)).toEqual([120, 120 + 1 + 40]);
  });

  it("hands each batch a check of the gate as it is when the batch's turn comes", async () => {
    const headers: ChapterHeader[] = [{ line: 0, title: 'Chapter One' }];
    let open = true;
    const translateBatch = titleCall(async (text: string) => text);
    renderHook(() =>
      useOutlineTranslations({
        headers,
        priorityLine: 0,
        translateBatch,
        dictionaryVersion: 0,
        gate: { opening: 1, isOpen: () => open },
      })
    );
    await waitFor(() => expect(translateBatch).toHaveBeenCalledTimes(1));

    const { mayStart } = translateBatch.mock.calls[0][1];
    expect(mayStart()).toBe(true);
    open = false;
    expect(mayStart()).toBe(false);
  });

  it('a batch declined as it is sent is not logged as lost, and is asked for again, nearest first, at the next opening', async () => {
    const headers: ChapterHeader[] = [
      { line: 0, title: '字'.repeat(200) },
      { line: 1000, title: 'Chapter Two' },
    ];
    const translateBatch = titleCall(async (text: string): Promise<string> => text);
    translateBatch.mockRejectedValueOnce(new OutlineBatchDeclinedError());
    const logError = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const { result, rerender } = renderHook(
      (props: { gate: OutlineGate }) =>
        useOutlineTranslations({
          headers,
          priorityLine: 1000,
          translateBatch,
          dictionaryVersion: 0,
          gate: props.gate,
        }),
      { initialProps: { gate: { opening: 1, isOpen: () => true } } }
    );
    await waitFor(() => expect(result.current.isTranslating).toBe(false));
    // The declined batch ends the loop: nothing behind it is sent while the filler is busy.
    expect(translateBatch).toHaveBeenCalledTimes(1);
    expect(result.current.getTranslatedTitle(1000)).toBeUndefined();
    expect(logError).not.toHaveBeenCalled();
    logError.mockRestore();

    // No render ever saw the gate shut: the filler went busy and settled again in between.
    rerender({ gate: { opening: 2, isOpen: () => true } });
    await waitFor(() => expect(result.current.getTranslatedTitle(0)).toBe('字'.repeat(200)));
    expect(translateBatch.mock.calls.map(([text]) => text)).toEqual([
      'Chapter Two',
      'Chapter Two',
      '字'.repeat(200),
    ]);
  });
});
