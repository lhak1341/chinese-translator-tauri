import type { TranslationEngine } from '../../types/TranslationEngineTypes';
import type { EngineAccess } from '../EngineAccess';
import { reportEngineCall, type EngineCallTiming } from '../../profiling/ProfilingHooks';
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

/** Every engine call the Reader makes. */
export interface ReaderEngineCalls {
  /** One chunk of book text, through the progressive path. */
  translateChunk: EngineCall<ChunkTranslationResult>;
  /** The same text through the character-only pass, for the reference panel. */
  translateGloss: EngineCall<GlossResult>;
  /** A batch of chapter titles joined by `\n`; only the text comes back. Checks
   * `mayStart` at its turn (`OutlineBatchOptions`). */
  translateOutlineBatch: OutlineBatchCall;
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
 */
export function createReaderEngine(access: EngineAccess): ReaderEngineCalls {
  const enqueue = <T, Args extends unknown[] = []>(
    kind: EngineCallTiming['kind'],
    work: (engine: TranslationEngine, text: string) => Promise<T>,
    mayStart?: (...args: Args) => boolean
  ) =>
    ((text: string, ...args: Args): Promise<T> => {
      const calledAt = performance.now();
      return access.run('reader', async (engine) => {
        // At the turn, inside the queue, not as a priority class in EngineAccess: that would widen
        // the queue the Translator shares (ADR-085), and was declined in #76.
        if (mayStart && !mayStart(...args)) throw new EngineTurnDeclinedError();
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

  return {
    translateChunk: enqueue('chunk', async (engine, text) => {
      // No batch callback: a chunk is small enough to land whole.
      const result = await engine.translateWithSegments(text);
      return {
        translatedText: result?.translatedText ?? '',
        semanticArrays: result?.semanticArrays ?? null,
        prebuiltSegments: result?.prebuiltSegments ?? [],
      };
    }),

    translateGloss: enqueue('gloss', async (engine, text) => {
      const result = await engine.translateWithCharactersOnly(text);
      return {
        translatedText: result?.translatedText ?? '',
        // Carried, not dropped: the gloss's own units are what its clickable runs are built
        // from before being relabeled with the full translation's.
        semanticArrays: result?.semanticArrays ?? null,
      };
    }),

    translateOutlineBatch: enqueue<string, [OutlineBatchOptions]>(
      'outline',
      async (engine, text) => {
        const result = await engine.translateWithSegments(text);
        return result?.translatedText ?? '';
      },
      (options) => options.mayStart()
    ),
  };
}
