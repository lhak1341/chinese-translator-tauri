import type { NativeTranslation } from '../../types/NativeEngineTypes';
import type { TranslationEngine } from '../../types/TranslationEngineTypes';
import type { EngineAccess } from '../EngineAccess';
import { reportEngineCall, type EngineCallTiming } from '../../profiling/ProfilingHooks';
import { yieldFrame } from '../frameYield';
import type { ChunkTranslationResult, GlossResult } from './WindowedTranslationFill';

/**
 * Not exported: the only way to produce a value carrying this brand is `createReaderEngine`
 * below, since a plain object literal can't spell a `unique symbol` key it never saw.
 */
declare const ENGINE_CALL_BRAND: unique symbol;

/**
 * A `(text: string) => Promise<T>` proven to route through `EngineAccess` —
 * constructible only by `createReaderEngine`.
 *
 * `useWindowedTranslation`/`useOutlineTranslations` type their engine-call options as this
 * rather than a plain function type, so a future Reader hook reaching the engine directly
 * instead of through the queue is a compile error: a plain arrow function is structurally
 * missing the brand and needs an explicit `as EngineCall<T>` to type-check, which is the
 * reviewable red flag a silent bypass would otherwise skip. `fillPlan`
 * (`WindowedTranslationFill.ts`) deliberately does NOT require it on `FillEngineCalls` — it
 * never knows the queue exists, so a fake engine in its tests stays a plain function.
 */
export type EngineCall<T, Args extends unknown[] = []> = ((
  text: string,
  ...args: Args
) => Promise<T>) & {
  readonly [ENGINE_CALL_BRAND]: true;
};

/**
 * How a chunk or gloss call asks to be run. Passed only by the Window Filler
 * (`useWindowedTranslation`); the warm-up (`ReaderWarmUp.ts`) and the candidate reading pass
 * nothing, and the outline's batches cannot take it.
 */
export interface ReaderCallOptions {
  /** Hold the frame budget at the turn (`FRAME_BUDGET_MS`, src/utils/reader/CLAUDE.md). */
  paced?: boolean;
}

/** The Window Filler's option: its calls hold the frame budget at their turn. */
export const PACED: ReaderCallOptions = Object.freeze({ paced: true });

/** A paced call whose turn comes more than this long after the frame began waits for the next
 * frame (#131: 20 ms kept every open frame at 50 ms or less). */
export const FRAME_BUDGET_MS = 20;

/** After this many frames waited, a paced call runs anyway. */
export const MAX_FRAME_YIELDS = 3;

/** What the frame budget reads and how it waits; injected by tests. */
export interface FramePacing {
  /** Milliseconds since the current frame began (the last `requestAnimationFrame` callback). */
  sinceFrameStart(): number;
  /** Resolves once the next frame has painted (`frameYield.ts`). */
  yieldFrame(): Promise<void>;
}

let frameStartedAt = 0;
let frameClockStarted = false;

/**
 * The app's frame clock: a `requestAnimationFrame` loop for the app's whole life, started by
 * the first `createReaderEngine`, as in the #131 probe that timed it. A loop that ran only
 * while paced calls were queued could give the same reading, but was never timed (inferred).
 * Without `requestAnimationFrame` the clock reads 0, so nothing is ever held.
 */
function rafFramePacing(): FramePacing {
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

/** An outline batch's say on whether it still runs once its turn on the queue comes. */
export interface OutlineBatchOptions {
  /**
   * Read when the batch's turn comes in `EngineAccess`, not when it is queued: a batch
   * queued while the Window Filler was settled must not run ahead of the chunks of a plan
   * the filler started since. `false` declines the turn with `EngineTurnDeclinedError`.
   */
  mayStart: () => boolean;
}

/** The outline's title-batch call. */
export type OutlineBatchCall = EngineCall<string, [options: OutlineBatchOptions]>;

/** A call that, when its turn came, was told it may not start. The engine was not touched,
 * and nothing was reported to the profiler. Not a failure: the caller tries again later. */
export class EngineTurnDeclinedError extends Error {
  constructor() {
    super('Engine call declined at its turn');
    this.name = 'EngineTurnDeclinedError';
  }
}

/** A chunk or gloss call: the Window Filler passes `PACED`, every other caller nothing. */
export type PaceableCall<T> = EngineCall<T, [options?: ReaderCallOptions]>;

/** Every engine call the Reader makes. */
export interface ReaderEngineCalls {
  /** One chunk of book text, through the progressive path. */
  translateChunk: PaceableCall<ChunkTranslationResult>;
  /** The same text through the character-only pass, for the reference panel. */
  translateGloss: PaceableCall<GlossResult>;
  /** A batch of chapter titles joined by `\n`; only the text comes back. Checks
   * `mayStart` at its turn (`OutlineBatchOptions`). */
  translateOutlineBatch: OutlineBatchCall;
  /** Whole lines of the book through the native engine, both readings at once. Not on the queue:
   * that engine holds no state between calls and runs off the page's thread. */
  translateWindow: (text: string) => Promise<NativeTranslation>;
}

/** What a call checks when its turn comes on `EngineAccess`, from the arguments it was given. */
interface TurnChecks<Args extends unknown[]> {
  /** `false` declines the turn (`EngineTurnDeclinedError`). */
  mayStart?: (...args: Args) => boolean;
  /** `true` holds the frame budget before the engine is touched. */
  holdsFrameBudget?: (...args: Args) => boolean;
}

/**
 * The Reader's engine calls, as the Reader owner of the shared `EngineAccess`.
 *
 * `translateWithSegments` resets engine-wide segment state on entry, so two calls in flight
 * at once — the viewport fill and the outline's title translation, say, two loops that
 * don't know about each other, or a Reader chunk and a Translator run — would race: the
 * second call's reset can land while the first is still awaiting its own result,
 * corrupting it. `EngineAccess` (`src/utils/EngineAccess.ts`) is the one queue for both
 * tabs, so none of that is this module's to enforce; it only maps each Reader need to an
 * engine method and shapes the result. A Reader call is never preemptible: it is one
 * chunk long, so the Translator waits for it.
 *
 * A paced call (`PACED`, the Window Filler's) holds the frame budget at its turn: while more
 * than `FRAME_BUDGET_MS` have passed since the frame began, it waits a frame still holding
 * the turn, at most `MAX_FRAME_YIELDS` times (src/utils/reader/CLAUDE.md, #132).
 */
export function createReaderEngine(
  access: EngineAccess,
  pacing: FramePacing = rafFramePacing()
): ReaderEngineCalls {
  /** At the turn, so the next call cannot slip in while this one waits (#129). */
  const holdFrameBudget = async (): Promise<void> => {
    for (
      let yields = 0;
      yields < MAX_FRAME_YIELDS && pacing.sinceFrameStart() > FRAME_BUDGET_MS;
      yields += 1
    ) {
      await pacing.yieldFrame();
    }
  };

  const enqueue = <T, Args extends unknown[] = []>(
    kind: EngineCallTiming['kind'],
    work: (engine: TranslationEngine, text: string) => Promise<T>,
    turn: TurnChecks<Args> = {}
  ) =>
    ((text: string, ...args: Args): Promise<T> => {
      const calledAt = performance.now();
      return access.run('reader', async (engine) => {
        // At the turn, inside the queue, not as a priority class in EngineAccess: that would widen
        // the queue the Translator shares (ADR-085), and was declined in #76.
        if (turn.mayStart && !turn.mayStart(...args)) throw new EngineTurnDeclinedError();
        if (turn.holdsFrameBudget?.(...args)) await holdFrameBudget();
        const startedAt = performance.now();
        try {
          return await work(engine, text);
        } finally {
          // A no-op outside `bun run profile:reader` (src/profiling/ProfilingHooks.ts).
          reportEngineCall({
            kind,
            chars: text.length,
            waitMs: startedAt - calledAt,
            runMs: performance.now() - startedAt,
          });
        }
      });
    }) as EngineCall<T, Args>;

  const paced = { holdsFrameBudget: (options?: ReaderCallOptions) => options?.paced === true };

  return {
    translateChunk: enqueue<ChunkTranslationResult, [options?: ReaderCallOptions]>(
      'chunk',
      async (engine, text) => {
        // No batch callback: a chunk is small enough to land whole.
        const result = await engine.translateWithSegments(text);
        return {
          translatedText: result?.translatedText ?? '',
          semanticArrays: result?.semanticArrays ?? null,
          prebuiltSegments: result?.prebuiltSegments ?? [],
        };
      },
      paced
    ),

    translateGloss: enqueue<GlossResult, [options?: ReaderCallOptions]>(
      'gloss',
      async (engine, text) => {
        const result = await engine.translateWithCharactersOnly(text);
        return {
          translatedText: result?.translatedText ?? '',
          // Carried, not dropped: the gloss's own units are what its clickable runs are built
          // from before being relabeled with the full translation's.
          semanticArrays: result?.semanticArrays ?? null,
        };
      },
      paced
    ),

    translateOutlineBatch: enqueue<string, [OutlineBatchOptions]>(
      'outline',
      async (engine, text) => {
        const result = await engine.translateWithSegments(text);
        return result?.translatedText ?? '';
      },
      { mayStart: (options) => options.mayStart() }
    ),

    translateWindow: (text) => window.electronAPI.translateWithIndex(text, 'both'),
  };
}
