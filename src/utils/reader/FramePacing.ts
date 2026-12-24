import { yieldFrame } from '../frameYield';

/**
 * The Reader's frame budget: work that can wait asks here whether the frame it would run in
 * still has time for it. Today's engine holds it before a call (`ReaderEngine.ts`), the native
 * engine before its lines land (`NativeWindowFiller.ts`).
 */

/** Work that comes more than this long after the frame began waits for the next frame (#131:
 * 20 ms kept every open frame at 50 ms or less). */
export const FRAME_BUDGET_MS = 20;

/** The same for the native engine's lines landing, which costs more than starting a call: the frame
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
  budgetMs: number = FRAME_BUDGET_MS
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
 * The app's frame clock: a `requestAnimationFrame` loop for the app's whole life, started by
 * its first caller (`createReaderEngine`), as in the #131 probe that timed it. A loop that ran
 * only while paced work was queued could give the same reading, but was never timed (inferred).
 * Without `requestAnimationFrame` the clock reads 0, so nothing is ever held.
 */
export function rafFramePacing(): FramePacing {
  if (!frameClockStarted && typeof requestAnimationFrame === 'function') {
    frameClockStarted = true;
    frameStartedAt = performance.now();
    const tick = (): void => {
      frameStartedAt = performance.now();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return {
    sinceFrameStart: () => (frameClockStarted ? performance.now() - frameStartedAt : 0),
    yieldFrame,
  };
}
