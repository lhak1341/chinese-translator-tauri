import type React from 'react';
import type { TranslationEngine } from '../types/TranslationEngineTypes';
import type { EngineAccess } from '../utils/EngineAccess';

/**
 * Types for `EngineContext.jsx`, which stays JavaScript.
 *
 * Hand-written rather than inferred: `createContext(undefined)` infers `undefined`, so
 * every TypeScript consumer would otherwise destructure `never`. Keep this in step with
 * the provider's `value` object by hand — `checkJs` is off, so nothing checks it for you.
 */
/** What an engine init resolves to; it never rejects. */
export type EngineInitOutcome = { ok: true } | { ok: false; error: string };

export interface EngineContextValue {
  enginePhase: 'loading' | 'ready' | 'error';
  /**
   * For everything but translating (readiness, reload, init). A translate call goes through
   * `engineAccess`, never straight at this ref; `EngineAccess.guard.test.js` scans for it.
   */
  engineRef: React.MutableRefObject<TranslationEngine | null>;
  /** The one queue for both translating tabs; see `src/utils/EngineAccess.ts`. */
  engineAccess: EngineAccess;
  /** Increments once per constructed engine — the cache-invalidation signal. */
  engineVersion: number;
  initError: string | null;
  /**
   * Builds a new engine from raw dictionaries. Calls serialize: one that arrives mid-init
   * waits, and waiting calls collapse into one run with the latest arguments.
   */
  reinitializeEngine: (
    rawDictionaries: Record<string, unknown>,
    options?: {
      forceConfigReload?: boolean;
      /** The list the caller just wrote to config, adopted without re-reading it from disk;
       * `forceConfigReload` wins over it. */
      activeProperNouns?: string[];
    }
  ) => Promise<EngineInitOutcome>;
  /**
   * Frees the engine early, once the engine call in flight finishes (an `engineAccess.replace`
   * turn); does nothing while an init runs (that init's engine is half-built).
   */
  destroyEngine: () => Promise<void>;
}

export declare function EngineProvider(props: { children: React.ReactNode }): React.JSX.Element;

/** @throws when used outside an `EngineProvider`. */
export declare function useEngine(): EngineContextValue;
