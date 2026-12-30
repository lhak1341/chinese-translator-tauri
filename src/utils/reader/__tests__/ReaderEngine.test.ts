import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OutlineBatchDeclinedError, nativeCalls } from '../ReaderEngine';
import type { NativeReadings } from '../../../types/NativeEngineTypes';
import { glossParts } from '../CandidateHighlight';
import { fakeNativeEngine, WORDS } from './fakeNativeEngine';

describe('nativeCalls', () => {
  const translateWithIndex = vi.fn(async (text: string, readings: NativeReadings) => {
    const answer = fakeNativeEngine(WORDS)(text);
    return readings === 'both' ? answer : { ...answer, full: null };
  });
  const calls = nativeCalls;

  beforeEach(() => {
    translateWithIndex.mockClear();
    window.electronAPI = { translateWithIndex } as unknown as typeof window.electronAPI;
  });
  afterEach(() => {
    window.electronAPI = undefined as unknown as typeof window.electronAPI;
  });

  it('reads chapter titles in full, a line for each', async () => {
    expect(await calls.translateOutlineBatch('张三\n说', { mayStart: () => true })).toBe(
      'Trương Tam\nnói'
    );
  });

  it('declines a title batch that may not start, without asking the engine', async () => {
    await expect(
      calls.translateOutlineBatch('张三', { mayStart: () => false })
    ).rejects.toBeInstanceOf(OutlineBatchDeclinedError);
    expect(translateWithIndex).not.toHaveBeenCalled();
  });

  it('says what won over an added entry, from the whole line it was selected in', async () => {
    const place = { text: '说张三。', start: 1, end: 2 };
    const saved = { dictionaryId: 'characters', source: '张' };
    expect(await calls.whatWon(saved, place)).toBe(
      'Saved, but “张三” (name in names) was used here'
    );
    expect(translateWithIndex).toHaveBeenCalledWith('说张三。', 'both');
    expect(await calls.whatWon({ dictionaryId: 'names', source: '张三' }, place)).toBeNull();
  });

  it('asks for character-only by itself for a candidate, and marks the name in it', async () => {
    const gloss = await calls.glossCandidate('说张三。');
    expect(translateWithIndex).toHaveBeenCalledWith('说张三。', 'characterOnly');
    expect(glossParts(gloss, '张三')).toEqual([
      { text: 'nói ', match: false },
      { text: 'trương tam', match: true },
      { text: '.', match: false },
    ]);
  });

  it('previews the full reading, with a new function for each index', async () => {
    const preview = calls.previewAt(1);
    expect(await preview('张三说')).toBe('Trương Tam nói');
    expect(calls.previewAt(2)).not.toBe(preview);
  });

  it('reports a window to the profiler as one, which is how a gate run knows it was asked', async () => {
    const engineCall = vi.fn();
    vi.stubGlobal('__readerProbe', { engineCall });
    try {
      await calls.translateWindow('说');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(engineCall).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chars: 1 }));
  });
});
