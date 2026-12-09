/**
 * The reopen's warm-up (`ReaderWarmUp.ts`): it translates the saved line's opening chunks into
 * a new cache before the Reader mounts, and stops once the screen's chunks are fresh, at the
 * engine-time budget, or at the first call that fails.
 */
import { describe, expect, it, vi, beforeEach, type Mock } from 'vitest';
import { warmOpeningChunks, WARM_UP_BUDGET_MS } from '../ReaderWarmUp';
import type { WarmUpOptions } from '../ReaderWarmUp';
import type { ChunkTranslationResult, GlossResult } from '../WindowedTranslationFill';

vi.mock(import('../../logger'), () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() } as never,
}));

/** Forty one-line paragraphs: each line ends a sentence, so each is its own chunk. */
const lines = Array.from({ length: 40 }, (_, i) => `第${i}行。`);
const getLine = (i: number): string | undefined => lines[i];

let translateChunk: Mock<(text: string) => Promise<ChunkTranslationResult>>;
let translateGloss: Mock<(text: string) => Promise<GlossResult>>;

beforeEach(() => {
  translateChunk = vi.fn(async (text: string): Promise<ChunkTranslationResult> => ({
    translatedText: `T(${text})`,
    semanticArrays: null,
    prebuiltSegments: [],
  }));
  translateGloss = vi.fn(async (text: string): Promise<GlossResult> => ({
    translatedText: `G(${text})`,
    semanticArrays: null,
  }));
});

function options(overrides: Partial<WarmUpOptions> = {}): WarmUpOptions {
  return {
    geometry: { lineCount: lines.length, anchorLine: 0, viewportLines: 4, overscanLines: 0 },
    getLine,
    dictionaryVersion: 7,
    engine: { translateChunk, translateGloss },
    ...overrides,
  };
}

const sent = (fn: Mock<(text: string) => Promise<unknown>>): string[] =>
  fn.mock.calls.map((call) => call[0]);

describe('warmOpeningChunks', () => {
  it("stops once the screen's chunks are fresh, glosses included", async () => {
    const cache = await warmOpeningChunks(options());

    // The screen is lines 0-3; the fetch band reaches line 12, and none of it past the screen runs.
    expect(sent(translateChunk)).toEqual(['第0行。', '第1行。', '第2行。', '第3行。']);
    expect(sent(translateGloss)).toEqual(['第0行。', '第1行。', '第2行。', '第3行。']);
    expect(cache.version).toBe(7);
    expect(cache.size).toBe(4);
    expect(cache.values().every((entry) => entry.characterOnlyText !== null)).toBe(true);
  });

  it("stops at the engine-time budget when the screen's chunks are not yet fresh", async () => {
    let clock = 0;
    // Each call costs 15 ms of engine time: a chunk and its gloss are 30, the next chunk's
    // pair reaches 60, past the 40 ms budget, so a third chunk never starts.
    const slow =
      <T>(fn: (text: string) => Promise<T>) =>
      async (text: string): Promise<T> => {
        clock += 15;
        return fn(text);
      };
    const cache = await warmOpeningChunks(
      options({
        geometry: { lineCount: lines.length, anchorLine: 0, viewportLines: 10, overscanLines: 0 },
        engine: { translateChunk: slow(translateChunk), translateGloss: slow(translateGloss) },
        clock: () => clock,
      })
    );

    expect(WARM_UP_BUDGET_MS).toBe(40);
    expect(sent(translateChunk)).toEqual(['第0行。', '第1行。']);
    expect(cache.size).toBe(2);
  });

  it('a refused call ends the warm-up without throwing, keeping what landed', async () => {
    translateChunk.mockImplementation(async (text: string) => {
      if (text === '第1行。') throw new Error('Engine call refused');
      return { translatedText: `T(${text})`, semanticArrays: null, prebuiltSegments: [] };
    });

    const cache = await warmOpeningChunks(options());

    expect(sent(translateChunk)).toEqual(['第0行。', '第1行。']);
    expect(cache.keys()).toHaveLength(1);
  });

  it('warms nothing without a measured viewport', async () => {
    const cache = await warmOpeningChunks(
      options({
        geometry: { lineCount: lines.length, anchorLine: 0, viewportLines: 0, overscanLines: 0 },
      })
    );

    expect(translateChunk).not.toHaveBeenCalled();
    expect(cache.size).toBe(0);
  });

  it('starts each engine call in a task of its own', async () => {
    const warming = warmOpeningChunks(options());
    // Nothing runs in the caller's task: the first call waits for a new one.
    expect(translateChunk).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(translateChunk).not.toHaveBeenCalled();
    await warming;
    expect(translateChunk).toHaveBeenCalled();
  });
});
