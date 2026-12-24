/**
 * The Reader's timing hooks for `bun run profile:reader` (`scripts/profile-reader.mjs`).
 *
 * Each call does nothing unless the probe (`readerProbe.ts`, loaded only by a
 * `vite build --mode profile` bundle) has installed `globalThis.__readerProbe`, so the
 * hooks stay in the shipped source at the cost of one property read per call.
 */

/** What the probe receives from one Reader engine call. */
export interface EngineCallTiming {
  /** `window` is the native engine's: one call for a whole Reader window. */
  kind: 'chunk' | 'gloss' | 'outline' | 'window';
  chars: number;
  /** From the call to the moment `EngineAccess` handed it the engine; 0 for a `window`. */
  waitMs: number;
  /** The engine's own time, from that moment to the result; a `window`'s holds its IPC too. */
  runMs: number;
}

export interface ReaderProbe {
  engineCall(timing: EngineCallTiming): void;
  commit(id: string, phase: string, actualMs: number): void;
  /** Hands over one Reader panel's virtualizer, so the probe can time its row-position rebuilds. */
  virtualizer(panel: string, instance: object): void;
}

function probe(): ReaderProbe | undefined {
  return (globalThis as { __readerProbe?: ReaderProbe }).__readerProbe;
}

export function reportEngineCall(timing: EngineCallTiming): void {
  probe()?.engineCall(timing);
}

/**
 * Called on every render of a Reader panel; the probe wraps each virtualizer once, before
 * its first row-position build.
 */
export function reportVirtualizer(panel: string, instance: object): void {
  probe()?.virtualizer(panel, instance);
}

/** A `<Profiler onRender>` callback. React reports commits only from a profiling build. */
export function reportReaderCommit(id: string, phase: string, actualMs: number): void {
  probe()?.commit(id, phase, actualMs);
}
