import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createReaderEngine, EngineTurnDeclinedError, PACED } from '../ReaderEngine';
import { FRAME_BUDGET_MS, type FramePacing } from '../FramePacing';
import { createEngineAccess } from '../../EngineAccess';
import type { NativeReadings } from '../../../types/NativeEngineTypes';
import type { TranslationEngine } from '../../../types/TranslationEngineTypes';
import { glossParts } from '../CandidateHighlight';
import { fakeNativeEngine, WORDS } from './fakeNativeEngine';

/** A promise the test resolves or rejects by hand, to hold a call in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeEngine(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    isReady: () => true,
    translateWithSegments: vi.fn(async (text: string) => ({
      translatedText: `T(${text})`,
      semanticArrays: null,
      prebuiltSegments: [],
    })),
    translateWithCharactersOnly: vi.fn(async (text: string) => ({
      translatedText: `G(${text})`,
      semanticArrays: null,
    })),
    ...overrides,
  } as unknown as TranslationEngine & {
    translateWithSegments: ReturnType<typeof vi.fn>;
    translateWithCharactersOnly: ReturnType<typeof vi.fn>;
  };
}

/** The Reader's calls over a real `EngineAccess` with the Reader on screen. */
function readerOn(getEngine: () => TranslationEngine | null) {
  return createReaderEngine(createEngineAccess({ getEngine, getVisibleTab: () => 'reader' }));
}

/** An outline batch that may always start. */
const ALWAYS = { mayStart: () => true };

/** Let every already-settled promise continuation run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('createReaderEngine — serialization (over EngineAccess)', () => {
  it('starts a second call only after the first has settled', async () => {
    // `translateWithSegments` resets engine-wide segment state on entry, so a second call
    // starting while the first awaits its result would corrupt it.
    const first = deferred<unknown>();
    const engine = fakeEngine();
    engine.translateWithSegments.mockImplementationOnce(() => first.promise);
    const calls = readerOn(() => engine);

    const chunk = calls.translateChunk('a');
    const gloss = calls.translateGloss('b');
    await settle();

    expect(engine.translateWithSegments).toHaveBeenCalledTimes(1);
    expect(engine.translateWithCharactersOnly).not.toHaveBeenCalled();

    first.resolve({ translatedText: 'A', semanticArrays: null, prebuiltSegments: [] });
    await chunk;
    await gloss;

    expect(engine.translateWithCharactersOnly).toHaveBeenCalledWith('b');
  });

  it('serializes the outline batch with the viewport fill — two loops, one queue', async () => {
    const first = deferred<unknown>();
    const engine = fakeEngine();
    engine.translateWithSegments.mockImplementationOnce(() => first.promise);
    const calls = readerOn(() => engine);

    void calls.translateChunk('a');
    const titles = calls.translateOutlineBatch('第一章', ALWAYS);
    await settle();
    expect(engine.translateWithSegments).toHaveBeenCalledTimes(1);

    first.resolve({ translatedText: 'A', semanticArrays: null, prebuiltSegments: [] });
    await titles;
    expect(engine.translateWithSegments).toHaveBeenCalledTimes(2);
  });

  it('does not let a rejected call poison the calls queued behind it', async () => {
    const engine = fakeEngine();
    engine.translateWithSegments.mockRejectedValueOnce(new Error('engine blew up'));
    const calls = readerOn(() => engine);

    const failed = calls.translateChunk('a');
    const next = calls.translateChunk('b');

    await expect(failed).rejects.toThrow('engine blew up');
    await expect(next).resolves.toMatchObject({ translatedText: 'T(b)' });
  });
});

describe('createReaderEngine — readiness', () => {
  it('rejects, rather than throwing, when there is no engine', async () => {
    const calls = readerOn(() => null);
    await expect(calls.translateChunk('a')).rejects.toThrow('Translation engine is not ready');
  });

  it('rejects when the engine is not ready', async () => {
    const calls = readerOn(() => fakeEngine({ isReady: () => false }));
    await expect(calls.translateGloss('a')).rejects.toThrow('Translation engine is not ready');
  });

  it('reads the engine when a call runs, not when it was queued', async () => {
    // A reload replaces the engine while calls wait. Whatever is queued runs on the engine
    // live by then; the fill's own generation check discards a stale result.
    const first = deferred<unknown>();
    const oldEngine = fakeEngine();
    oldEngine.translateWithSegments.mockImplementationOnce(() => first.promise);
    const newEngine = fakeEngine();
    let current: TranslationEngine | null = oldEngine;
    const calls = readerOn(() => current);

    void calls.translateChunk('a');
    const queued = calls.translateChunk('b');
    await settle();
    current = newEngine;
    first.resolve({ translatedText: 'A', semanticArrays: null, prebuiltSegments: [] });
    await queued;

    expect(oldEngine.translateWithSegments).toHaveBeenCalledTimes(1);
    expect(newEngine.translateWithSegments).toHaveBeenCalledWith('b');
  });
});

describe('createReaderEngine — result mapping', () => {
  it('passes the chunk through the progressive path and keeps what the Reader uses', async () => {
    const segments = [{ start: 0, end: 2, unitIndex: 0 }];
    const engine = fakeEngine();
    engine.translateWithSegments.mockResolvedValueOnce({
      translatedText: 'Xin chào',
      semanticArrays: { original: [], translated: [], metadata: [] },
      prebuiltSegments: segments,
      somethingElse: 'dropped',
    });
    const calls = readerOn(() => engine);

    const result = await calls.translateChunk('你好');

    expect(engine.translateWithSegments).toHaveBeenCalledWith('你好');
    expect(result).toEqual({
      translatedText: 'Xin chào',
      semanticArrays: { original: [], translated: [], metadata: [] },
      prebuiltSegments: segments,
    });
  });

  it('fills in an empty chunk result rather than passing undefined on', async () => {
    const engine = fakeEngine();
    engine.translateWithSegments.mockResolvedValueOnce(undefined);
    const calls = readerOn(() => engine);

    expect(await calls.translateChunk('a')).toEqual({
      translatedText: '',
      semanticArrays: null,
      prebuiltSegments: [],
    });
  });

  it('keeps the gloss semantic arrays — its clickable runs are built from them', async () => {
    const arrays = { original: ['你'], translated: ['nhĩ'], metadata: [] };
    const engine = fakeEngine();
    engine.translateWithCharactersOnly.mockResolvedValueOnce({
      translatedText: 'nhĩ',
      semanticArrays: arrays,
    });
    const calls = readerOn(() => engine);

    expect(await calls.translateGloss('你')).toEqual({
      translatedText: 'nhĩ',
      semanticArrays: arrays,
    });
  });

  it('gives the outline batch only the translated text', async () => {
    const calls = readerOn(() => fakeEngine());
    expect(await calls.translateOutlineBatch('第一章\n第二章', ALWAYS)).toBe('T(第一章\n第二章)');
  });

  it('gives the outline batch an empty string for an empty result', async () => {
    const engine = fakeEngine();
    engine.translateWithSegments.mockResolvedValueOnce(undefined);
    const calls = readerOn(() => engine);
    expect(await calls.translateOutlineBatch('第一章', ALWAYS)).toBe('');
  });
});

describe('createReaderEngine — the native engine', () => {
  const translateWithIndex = vi.fn(async (text: string, readings: NativeReadings) => {
    const answer = fakeNativeEngine(WORDS)(text);
    return readings === 'both' ? answer : { ...answer, full: null };
  });
  /** With no engine of today's: a call that reached for it would reject. */
  const calls = readerOn(() => null).native;

  beforeEach(() => {
    translateWithIndex.mockClear();
    window.electronAPI = { translateWithIndex } as unknown as typeof window.electronAPI;
  });
  afterEach(() => {
    window.electronAPI = undefined as unknown as typeof window.electronAPI;
  });

  it('reads chapter titles in full, a line for each', async () => {
    expect(await calls.translateOutlineBatch('张三\n说', ALWAYS)).toBe('Trương Tam\nnói');
  });

  it('declines a title batch that may not start, without asking the engine', async () => {
    await expect(
      calls.translateOutlineBatch('张三', { mayStart: () => false })
    ).rejects.toBeInstanceOf(EngineTurnDeclinedError);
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

  it('reports a window to the profiler as one, which is how a gate run names its engine', async () => {
    const engineCall = vi.fn();
    vi.stubGlobal('__readerProbe', { engineCall });
    try {
      await calls.translateWindow('说');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(engineCall).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'window', chars: 1 })
    );
  });
});

describe('createReaderEngine — an outline batch is checked again at its turn', () => {
  it('a batch queued while it may start does not run if, when its turn comes, it may not', async () => {
    // The Window Filler settled, the outline queued a batch, and before the batch's turn the
    // filler started a new plan: its chunks must not wait behind the titles.
    const first = deferred<unknown>();
    const engine = fakeEngine();
    engine.translateWithSegments.mockImplementationOnce(() => first.promise);
    const calls = readerOn(() => engine);
    let settled = true;

    void calls.translateChunk('a');
    const titles = calls.translateOutlineBatch('第一章', { mayStart: () => settled });
    await settle();
    settled = false;
    first.resolve({ translatedText: 'A', semanticArrays: null, prebuiltSegments: [] });

    await expect(titles).rejects.toBeInstanceOf(EngineTurnDeclinedError);
    expect(engine.translateWithSegments).toHaveBeenCalledTimes(1);
    expect(engine.translateWithSegments).not.toHaveBeenCalledWith('第一章');
  });

  it('a declined batch does not block the call queued behind it', async () => {
    const engine = fakeEngine();
    const calls = readerOn(() => engine);

    const titles = calls.translateOutlineBatch('第一章', { mayStart: () => false });
    const chunk = calls.translateChunk('b');

    await expect(titles).rejects.toBeInstanceOf(EngineTurnDeclinedError);
    await expect(chunk).resolves.toMatchObject({ translatedText: 'T(b)' });
  });
});

/** A frame clock the test sets by hand, and a `yieldFrame` spy it can hold. */
function fakePacing(sinceFrameStart: number) {
  const state = {
    since: sinceFrameStart,
    hold: null as null | ReturnType<typeof deferred<void>>,
  };
  const pacing = {
    sinceFrameStart: () => state.since,
    yieldFrame: vi.fn(async () => {
      if (state.hold) await state.hold.promise;
    }),
  };
  return { state, pacing };
}

function pacedReader(engine: TranslationEngine, pacing: FramePacing) {
  return createReaderEngine(
    createEngineAccess({ getEngine: () => engine, getVisibleTab: () => 'reader' }),
    pacing
  );
}

describe('createReaderEngine — the Window Filler holds a frame budget at its turn', () => {
  it('a paced call whose turn comes past the budget waits a frame, holding the turn', async () => {
    const engine = fakeEngine();
    const { state, pacing } = fakePacing(FRAME_BUDGET_MS + 5);
    state.hold = deferred<void>();
    const calls = pacedReader(engine, pacing);

    const chunk = calls.translateChunk('a', PACED);
    const queued = calls.translateGloss('b');
    await settle();

    expect(pacing.yieldFrame).toHaveBeenCalledTimes(1);
    expect(engine.translateWithSegments).not.toHaveBeenCalled();
    // The call behind it does not start while the paced call waits: the turn is held.
    expect(engine.translateWithCharactersOnly).not.toHaveBeenCalled();

    state.since = 0; // the next frame has just begun
    state.hold.resolve();
    await chunk;
    await queued;

    expect(pacing.yieldFrame).toHaveBeenCalledTimes(1);
    expect(engine.translateWithSegments).toHaveBeenCalledWith('a');
    expect(engine.translateWithCharactersOnly).toHaveBeenCalledWith('b');
  });

  it('a paced gloss is held too', async () => {
    const engine = fakeEngine();
    const { state, pacing } = fakePacing(FRAME_BUDGET_MS + 5);
    state.hold = deferred<void>();
    const calls = pacedReader(engine, pacing);

    const gloss = calls.translateGloss('a', PACED);
    await settle();
    expect(engine.translateWithCharactersOnly).not.toHaveBeenCalled();

    state.since = 0;
    state.hold.resolve();
    await gloss;
    expect(engine.translateWithCharactersOnly).toHaveBeenCalledWith('a');
  });

  it('runs anyway after 3 yields', async () => {
    const engine = fakeEngine();
    const { pacing } = fakePacing(FRAME_BUDGET_MS + 5); // every frame is over budget
    const calls = pacedReader(engine, pacing);

    await calls.translateChunk('a', PACED);

    expect(pacing.yieldFrame).toHaveBeenCalledTimes(3);
    expect(engine.translateWithSegments).toHaveBeenCalledWith('a');
  });

  it('a paced call whose turn comes within the budget runs at once', async () => {
    const engine = fakeEngine();
    const { pacing } = fakePacing(FRAME_BUDGET_MS);
    const calls = pacedReader(engine, pacing);

    await calls.translateChunk('a', PACED);
    await calls.translateGloss('b', PACED);

    expect(pacing.yieldFrame).not.toHaveBeenCalled();
    expect(engine.translateWithSegments).toHaveBeenCalledWith('a');
  });

  it('never holds an unpaced call (the warm-up) or an outline batch', async () => {
    const engine = fakeEngine();
    const { pacing } = fakePacing(FRAME_BUDGET_MS + 50);
    const calls = pacedReader(engine, pacing);

    await calls.translateChunk('a');
    await calls.translateGloss('b');
    await calls.translateOutlineBatch('第一章', ALWAYS);

    expect(pacing.yieldFrame).not.toHaveBeenCalled();
    expect(engine.translateWithSegments).toHaveBeenCalledTimes(2);
  });

  it('a declined outline batch is declined before any pacing', async () => {
    const engine = fakeEngine();
    const { pacing } = fakePacing(FRAME_BUDGET_MS + 50);
    const calls = pacedReader(engine, pacing);

    await expect(
      calls.translateOutlineBatch('第一章', { mayStart: () => false })
    ).rejects.toBeInstanceOf(EngineTurnDeclinedError);
    expect(pacing.yieldFrame).not.toHaveBeenCalled();
  });
});

describe('createReaderEngine — the real frame clock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('pins the budget the #131 probe timed', () => {
    expect(FRAME_BUDGET_MS).toBe(20);
  });

  it('measures a paced turn from the last requestAnimationFrame callback', async () => {
    let now = 1000;
    let waiting: FrameRequestCallback[] = [];
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      waiting.push(callback)
    );
    const frameAt = (time: number) => {
      now = time;
      const due = waiting;
      waiting = [];
      for (const callback of due) callback(time);
    };
    // The clock is the module's own, started once: a fresh copy starts it on this test's frames.
    vi.resetModules();
    const fresh = await import('../ReaderEngine');
    const engine = fakeEngine();
    const calls = fresh.createReaderEngine(
      createEngineAccess({ getEngine: () => engine, getVisibleTab: () => 'reader' })
    );

    // 10 ms into a frame that began 100 ms after the clock started: within the budget.
    frameAt(1100);
    now = 1110;
    void calls.translateChunk('a', fresh.PACED);
    await settle();
    expect(engine.translateWithSegments).toHaveBeenCalledWith('a');

    // 25 ms into the next frame: held until the one after it.
    frameAt(1200);
    now = 1225;
    const held = calls.translateChunk('b', fresh.PACED);
    await settle();
    expect(engine.translateWithSegments).not.toHaveBeenCalledWith('b');

    frameAt(1230);
    await held;
    expect(engine.translateWithSegments).toHaveBeenCalledWith('b');
  });
});
