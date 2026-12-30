import { afterEach, describe, expect, it, vi } from 'vitest';
import { holdFrameBudget, LANDING_BUDGET_MS } from '../FramePacing';

describe('holdFrameBudget', () => {
  it('waits for no frame within the budget', async () => {
    const pacing = { sinceFrameStart: () => LANDING_BUDGET_MS, yieldFrame: vi.fn(async () => {}) };
    await holdFrameBudget(pacing);
    expect(pacing.yieldFrame).not.toHaveBeenCalled();
  });

  it('goes on after 3 frames when every frame is over budget', async () => {
    const yieldFrame = vi.fn(async () => {
      // Without the cap the wait would never end: fail here, not by a timeout.
      if (yieldFrame.mock.calls.length > 10) throw new Error('waited past the cap');
    });
    await holdFrameBudget({ sinceFrameStart: () => LANDING_BUDGET_MS + 5, yieldFrame });
    expect(yieldFrame).toHaveBeenCalledTimes(3);
  });
});

describe('the real frame clock', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('counts from the last requestAnimationFrame callback, frame after frame', async () => {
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
    const fresh = await import('../FramePacing');
    fresh.startFrameClock();
    now = 1040;
    const pacing = fresh.rafFramePacing(); // a book's filler, later: the clock keeps its start
    expect(pacing.sinceFrameStart()).toBe(40);

    frameAt(1100);
    now = 1110;
    expect(pacing.sinceFrameStart()).toBe(10);

    frameAt(1200);
    now = 1225;
    expect(pacing.sinceFrameStart()).toBe(25);
    expect(waiting).toHaveLength(1);
  });
});
