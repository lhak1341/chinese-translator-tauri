/**
 * The native Window Filler driven through `update()`, over a fake engine call and a frame the test
 * ends by hand.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeTranslation } from '../../../types/NativeEngineTypes';
import { NativeWindowFiller } from '../NativeWindowFiller';
import type { NativeWindowInputs } from '../NativeWindowFiller';
import { LANDING_BUDGET_MS } from '../FramePacing';
import { fakeNativeEngine, WORDS } from './fakeNativeEngine';

vi.mock(import('../../logger'), () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() } as never,
}));

let book: (string | undefined)[];
let translate: ReturnType<typeof vi.fn<(text: string) => Promise<NativeTranslation>>>;
/** Ends the frame, and says how long the next one has run once what waited for it goes on. */
let endFrame: (nextFrameSpentMs?: number) => void;
/** How long the current frame has run. */
let frameSpentMs: number;
let filler: NativeWindowFiller;

const flush = () => new Promise((r) => setTimeout(r, 0));
const answer = (indexVersion: number) => async (text: string) =>
  fakeNativeEngine(WORDS, indexVersion)(text);

const inputs = (overrides: Partial<NativeWindowInputs> = {}): NativeWindowInputs => ({
  lineCount: book.length,
  anchorLine: 0,
  viewportLines: 2,
  overscanLines: 0,
  getLine: (index) => book[index],
  indexVersion: 1,
  isEnabled: true,
  ...overrides,
});

const shown = (line: number) => filler.getSnapshot().lines.get(line)?.rows.translation.text;
const sent = () => translate.mock.calls.map(([text]) => text);

beforeEach(() => {
  book = ['说', '', '张', '三', '说。', '张三'];
  translate = vi.fn(answer(1));
  frameSpentMs = 0;
  filler = new NativeWindowFiller(translate, {
    sinceFrameStart: () => frameSpentMs,
    yieldFrame: () =>
      new Promise<void>((resolve) => {
        endFrame = (nextFrameSpentMs = 0) => {
          frameSpentMs = nextFrameSpentMs;
          resolve();
        };
      }),
  });
});

/** A call the test answers by hand. */
function holdNextCall() {
  let settle!: { resolve: (value: NativeTranslation) => void; reject: (cause: Error) => void };
  translate.mockImplementationOnce(
    () => new Promise((resolve, reject) => (settle = { resolve, reject }))
  );
  return () => settle;
}

describe('NativeWindowFiller', () => {
  it('fills the window with one call, the lines on screen first in it and first to land', async () => {
    filler.update(inputs({ anchorLine: 3 }));
    // On screen, then below, then above from the nearest up. Blank lines are not sent.
    expect(sent()).toEqual(['三\n说。\n张三\n张\n说']);
    await flush();
    endFrame();
    await flush();
    expect([shown(3), shown(4), shown(5), shown(2)]).toEqual(['tam', 'nói.', undefined, undefined]);
    expect(filler.getSnapshot().isSettled).toBe(false);

    endFrame();
    await flush();
    expect([shown(5), shown(2), shown(0)]).toEqual(['Trương Tam', 'trương', 'nói']);
    expect(filler.getSnapshot()).toMatchObject({ isSettled: true, isTranslating: false });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('the lines on screen land in two frames, the upper half first', async () => {
    book = ['说', '张', '三', '说。', '张三'];
    filler.update(inputs({ viewportLines: 5 }));
    await flush();
    expect([0, 1, 2, 3, 4].map(shown)).toEqual(['nói', 'trương', 'tam', undefined, undefined]);
    expect(filler.getSnapshot().isSettled).toBe(false);

    // The lower half does not follow into a frame that is already spent.
    endFrame(LANDING_BUDGET_MS + 1);
    await flush();
    expect(shown(3)).toBeUndefined();

    endFrame();
    await flush();
    expect([shown(3), shown(4)]).toEqual(['nói.', 'Trương Tam']);
    expect(filler.getSnapshot().isSettled).toBe(true);
  });

  it('two calls answered in one frame land in a frame each', async () => {
    const first = holdNextCall();
    const second = holdNextCall();
    filler.update(inputs({ lineCount: 1 }));
    filler.update(inputs({ lineCount: 3, anchorLine: 2, viewportLines: 1 }));
    expect(sent()).toEqual(['说', '张']);
    first().resolve(await answer(1)('说'));
    second().resolve(await answer(1)('张'));
    await flush();
    expect([shown(0), shown(2)]).toEqual(['nói', undefined]);

    endFrame();
    await flush();
    expect(shown(2)).toBe('trương');
  });

  it('lines on screen land before older ones that are not, which land together', async () => {
    book = ['说', '张', '三', '说', '张'];
    const calls = [holdNextCall(), holdNextCall(), holdNextCall()];
    filler.update(inputs({ lineCount: 1, viewportLines: 1 }));
    filler.update(inputs({ lineCount: 2, viewportLines: 1 }));
    filler.update(inputs({ lineCount: 3, viewportLines: 1 }));
    expect(sent()).toEqual(['说', '张', '三']);
    // The reader is at line 2 by the time all three are answered.
    filler.update(inputs({ lineCount: 3, anchorLine: 2, viewportLines: 1 }));
    frameSpentMs = LANDING_BUDGET_MS + 1;
    for (const [index, call] of calls.entries()) call().resolve(await answer(1)(sent()[index]));
    await flush();
    endFrame();
    await flush();
    expect([shown(0), shown(1), shown(2)]).toEqual([undefined, undefined, 'tam']);
    expect(filler.getSnapshot().isSettled).toBe(false);

    endFrame();
    await flush();
    expect([shown(0), shown(1)]).toEqual(['nói', 'trương']);
    expect(filler.getSnapshot()).toMatchObject({ isSettled: true, isTranslating: false });
  });

  it('after an upward scroll the upper half of the screen still lands first', async () => {
    book = ['说', '张', '三', '说'];
    const call = holdNextCall();
    filler.update(inputs({ anchorLine: 2 }));
    expect(sent()).toEqual(['三\n说\n张\n说']);
    filler.update(inputs({ viewportLines: 4 }));
    call().resolve(await answer(1)(sent()[0]));
    await flush();
    expect([0, 1, 2, 3].map(shown)).toEqual(['nói', 'trương', undefined, undefined]);
  });

  it('an edit does not wait behind lines it dropped', async () => {
    book = ['说', '张'];
    filler.update(inputs({ viewportLines: 2 }));
    await flush();
    expect([shown(0), shown(1)]).toEqual(['nói', undefined]);
    translate.mockImplementation(async (text) =>
      fakeNativeEngine({ 说: { kind: 'character', translation: 'thuyết' } }, 2)(text)
    );
    filler.update(inputs({ viewportLines: 2, indexVersion: 2 }));
    await flush();
    endFrame();
    await flush();
    expect(shown(0)).toBe('thuyết');
  });

  it('an answer that comes late in a frame lands in a later one, which has time for it', async () => {
    frameSpentMs = LANDING_BUDGET_MS + 1;
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBeUndefined();
    expect(filler.getSnapshot()).toMatchObject({ isTranslating: true, isSettled: false });

    endFrame(LANDING_BUDGET_MS + 1);
    await flush();
    expect(shown(0)).toBeUndefined();

    endFrame();
    await flush();
    expect(shown(0)).toBe('nói');
  });

  it('the rest of the window does not follow the screen into a frame that is already spent', async () => {
    filler.update(inputs({ anchorLine: 3 }));
    await flush();
    endFrame();
    await flush();
    expect(shown(4)).toBe('nói.');

    endFrame(LANDING_BUDGET_MS + 1);
    await flush();
    expect(shown(5)).toBeUndefined();

    endFrame();
    await flush();
    expect(shown(5)).toBe('Trương Tam');
  });

  it('an edit while an answer waits for its frame drops the answer', async () => {
    book = ['说'];
    frameSpentMs = LANDING_BUDGET_MS + 1;
    filler.update(inputs());
    await flush();
    const endWaitedFrame = endFrame;
    holdNextCall();
    filler.update(inputs({ indexVersion: 2 }));
    endWaitedFrame();
    await flush();
    expect(shown(0)).toBeUndefined();
  });

  it('a re-plan sends neither a line that has landed nor one on its way', async () => {
    const call = holdNextCall();
    filler.update(inputs());
    filler.update(inputs({ anchorLine: 1 }));
    expect(translate).toHaveBeenCalledTimes(1);

    call().resolve(await answer(1)(sent()[0]));
    await flush();
    endFrame();
    await flush();
    filler.update(inputs());
    expect(translate).toHaveBeenCalledTimes(1);
    expect(shown(0)).toBe('nói');
  });

  it('drops a result made with an older index, and the old text stays until the new one lands', async () => {
    book = ['说'];
    filler.update(inputs());
    await flush();
    endFrame();
    expect(shown(0)).toBe('nói');

    // An edit; this call is still answered from the index before it.
    translate.mockImplementationOnce(async (text) =>
      fakeNativeEngine({ 说: { kind: 'character', translation: 'OLD' } }, 1)(text)
    );
    filler.update(inputs({ indexVersion: 2 }));
    expect(shown(0)).toBe('nói');
    await flush();
    expect(shown(0)).toBe('nói');

    translate.mockImplementation(async (text) =>
      fakeNativeEngine({ 说: { kind: 'character', translation: 'thuyết' } }, 2)(text)
    );
    filler.update(inputs({ indexVersion: 2 }));
    await flush();
    expect(shown(0)).toBe('thuyết');
  });

  it('an edit sends the lines on their way again, and their first answer lands nowhere', async () => {
    book = ['说'];
    const call = holdNextCall();
    filler.update(inputs());
    translate.mockImplementation(answer(2));
    filler.update(inputs({ indexVersion: 2 }));
    expect(translate).toHaveBeenCalledTimes(2);
    await flush();

    call().resolve(
      fakeNativeEngine({ 说: { kind: 'character', translation: 'OLD' } }, 2)(sent()[0])
    );
    await flush();
    expect(shown(0)).toBe('nói');
  });

  it('an edit in the frame between two landings drops the later one', async () => {
    filler.update(inputs({ anchorLine: 3 }));
    await flush();
    expect([shown(3), shown(4)]).toEqual(['tam', undefined]);
    holdNextCall();
    filler.update(inputs({ anchorLine: 3, indexVersion: 2 }));
    endFrame();
    await flush();
    expect(shown(4)).toBeUndefined();
  });

  it('a line made with a newer index than the app has heard of is not translated again', async () => {
    book = ['说'];
    translate.mockImplementation(answer(2));
    filler.update(inputs());
    await flush();
    filler.update(inputs());
    filler.update(inputs({ indexVersion: 2 }));
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('a failed call is tried again by the next plan', async () => {
    book = ['说'];
    translate.mockRejectedValueOnce(new Error('no'));
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBeUndefined();
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBe('nói');
  });

  it('a plan that left lines to a call that then fails is made again, once', async () => {
    book = ['说'];
    const call = holdNextCall();
    filler.update(inputs());
    filler.update(inputs());
    translate.mockRejectedValueOnce(new Error('again'));
    call().reject(new Error('no'));
    await flush();
    expect(translate).toHaveBeenCalledTimes(2);
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBe('nói');
  });

  it('asks for nothing while disabled, and is not settled', () => {
    filler.update(inputs({ isEnabled: false }));
    expect(translate).not.toHaveBeenCalled();
    expect(filler.getSnapshot().isSettled).toBe(false);
  });

  it('is not settled while a line on screen has no page', async () => {
    book = ['说', undefined];
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBe('nói');
    expect(filler.getSnapshot().isSettled).toBe(false);
  });

  it('after a dispose nothing lands; opened again, it fills again (StrictMode)', async () => {
    book = ['说'];
    filler.update(inputs());
    filler.dispose();
    await flush();
    expect(shown(0)).toBeUndefined();

    filler.open();
    filler.update(inputs());
    await flush();
    expect(shown(0)).toBe('nói');
  });

  it('drops the oldest lines past its capacity, never one near the anchor', async () => {
    book = Array.from({ length: 3000 }, () => '说');
    for (const anchorLine of [1500, 0, 2900]) {
      filler.update(inputs({ anchorLine, viewportLines: 100 }));
      await flush();
      for (let landing = 0; landing < 3; landing += 1) {
        endFrame();
        await flush();
      }
    }
    filler.update(inputs({ anchorLine: 1500, viewportLines: 100 }));
    expect(filler.getSnapshot().lines.size).toBeLessThanOrEqual(1000);
    // The oldest are the ones around the anchor, and they stay.
    expect(shown(0)).toBeUndefined();
    expect(shown(1500)).toBe('nói');
  });
});
