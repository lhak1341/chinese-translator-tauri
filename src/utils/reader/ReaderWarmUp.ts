import { TranslationChunkCache } from './TranslationChunkCache';
import { planWindow } from './TranslationWindow';
import type { BandGeometry } from './TranslationWindow';
import { fillPlan } from './WindowedTranslationFill';
import type { FillEngineCalls } from './WindowedTranslationFill';
import { logger } from '../logger';

/**
 * The most engine time the warm-up spends, in ms. A cap for a slower machine or a taller
 * window: on the author's, the screen rule stopped it first in 47 of 48 probe runs, after
 * 11-13 chunks and 18-41 ms (#114).
 */
export const WARM_UP_BUDGET_MS = 40;

export interface WarmUpOptions {
  /** Anchored at the saved position's line, where the Reader will restore to, with the last
   * mount's viewport height; a viewport of 0 (never measured) warms nothing. */
  geometry: BandGeometry;
  /** The new store's lines, the opening pages already fetched. */
  getLine: (index: number) => string | undefined;
  /** The engine version now; the cache is stamped with it. */
  dictionaryVersion: number;
  /** The Reader's own engine calls (`createReaderEngine`), the ones the Window Filler uses. */
  engine: FillEngineCalls;
  budgetMs?: number;
  /** Tests only: the clock engine time is measured with. */
  clock?: () => number;
}

/**
 * The reopen's warm-up: translates the saved line's opening chunks into a new
 * `TranslationChunkCache` before the Reader mounts, for the Window Filler to take over
 * (`WindowFiller`'s constructor). It heats a CPU that idled cold on the shelf, and the
 * screen's rows show translated from the mount (#114, #118; src/utils/reader/CLAUDE.md).
 *
 * Plans exactly what the Window Filler's first update will (`planWindow`), nearest the anchor
 * first, so every chunk it lands is one the filler will not plan again. Each engine call
 * starts in a task of its own. It stops before starting a chunk once the screen's chunks are
 * fresh, once engine time reaches the budget, or once a call has failed (a refusal, a closed
 * engine): the Reader mounts anyway with whatever is cached. Never rejects.
 */
export async function warmOpeningChunks(options: WarmUpOptions): Promise<TranslationChunkCache> {
  const { geometry, getLine, engine } = options;
  const budgetMs = options.budgetMs ?? WARM_UP_BUDGET_MS;
  const clock = options.clock ?? (() => performance.now());
  const cache = new TranslationChunkCache(undefined, options.dictionaryVersion);
  if (geometry.viewportLines <= 0 || geometry.lineCount === 0) return cache;

  const { chunks, screenChunks } = planWindow(geometry, getLine);
  let engineMs = 0;
  let failed = false;
  const timed =
    <T>(call: (text: string) => Promise<T>) =>
    async (text: string): Promise<T> => {
      await nextTask();
      const startedAt = clock();
      try {
        return await call(text);
      } finally {
        engineMs += clock() - startedAt;
      }
    };
  const done = (): boolean =>
    failed || engineMs >= budgetMs || screenChunks.every((chunk) => cache.isFresh(chunk.key));

  try {
    for await (const event of fillPlan(
      cache,
      chunks,
      getLine,
      {
        translateChunk: timed(engine.translateChunk),
        translateGloss: timed(engine.translateGloss),
      },
      done,
      () => false
    )) {
      if (event.type === 'skipped') {
        failed = true;
        logger.warn('The reopen warm-up stopped at a failed engine call:', event.cause);
      }
    }
  } catch (cause) {
    // `fillPlan` isolates engine failures; anything else still must not hold up the mount.
    logger.warn('The reopen warm-up failed:', cause);
  }
  return cache;
}

/** Resolves in a new task: a `MessageChannel` message, which no timer clamp delays. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Resolves in the first task after the next frame: the frame paints, and the work after it
 * runs in a frame of its own. */
export async function yieldFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await nextTask();
}
