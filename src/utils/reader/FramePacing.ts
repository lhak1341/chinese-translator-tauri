import { yieldFrame } from '../frameYield';

/**
 * The Reader's frame budget: translated lines ask here whether the frame they would land in
 * still has time for them (`NativeWindowFiller.ts`).
 */

/** Lines that are ready more than this long after the frame began wait for the next one: the frame
 * that draws them still has rows to measure. Lines that landed 10-13 ms into one made frames of
 * 52-65 ms in 3 of 96 opens (#180). */
export const LANDING_BUDGET_MS = 8;

/** After this many frames waited, the work runs anyway. */
const MAX_FRAME_YIELDS = 3;

/** What the frame budget reads and how it waits; injected by tests. */
export interface FramePacing {
  /** Milliseconds since the current frame began (the last `requestAnimationFrame` callback). */
  sinceFrameStart(): number;
  /** Resolves once the next frame has painted (`frameYield.ts`). */
  yieldFrame(): Promise<void>;
}

/**
 * Resolves at once within the budget, and otherwise in the first frame that has time, at most
 * `MAX_FRAME_YIELDS` later. One `yieldFrame` is not enough by itself: it resolves after the next
 * frame's own style, layout and resize work, which can have spent that frame too (#178).
 */
export async function holdFrameBudget(
  pacing: FramePacing,
  budgetMs: number = LANDING_BUDGET_MS
): Promise<void> {
  for (
    let yields = 0;
    yields < MAX_FRAME_YIELDS && pacing.sinceFrameStart() > budgetMs;
    yields += 1
  ) {
    await pacing.yieldFrame();
  }
}

let frameStartedAt = 0;
let frameClockStarted = false;

/**
 * Starts the app's frame clock: a `requestAnimationFrame` loop for the app's whole life, as in the
 * #131 probe that timed it. `ReaderTab` starts it as it mounts, before any book: started by the
 * first book's filler, it would count from the middle of the mount frame. Without
 * `requestAnimationFrame` the clock reads 0, so nothing is ever held. Idempotent.
 */
export function startFrameClock(): void {
  if (!frameClockStarted && typeof requestAnimationFrame === 'function') {
    frameClockStarted = true;
    frameStartedAt = performance.now();
    const tick = (): void => {
      frameStartedAt = performance.now();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

export function rafFramePacing(): FramePacing {
  startFrameClock();
  return {
    sinceFrameStart: () => (frameClockStarted ? performance.now() - frameStartedAt : 0),
    yieldFrame,
  };
}
