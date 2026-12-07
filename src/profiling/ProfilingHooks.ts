/**
 * The Reader's timing hooks for `bun run profile:reader` (`scripts/profile-reader.mjs`).
 *
 * Each call does nothing unless the probe (`readerProbe.ts`, loaded only by a
 * `vite build --mode profile` bundle) has installed `globalThis.__readerProbe`, so the
 * hooks stay in the shipped source at the cost of one property read per call.
 */

/** What the probe receives from one Reader engine call. */
export interface EngineCallTiming {
  kind: 'chunk' | 'gloss' | 'outline';
  chars: number;
  /** From the call to the moment `EngineAccess` handed it the engine. */
  waitMs: number;
  /** The engine's own time, from that moment to the result. */
  runMs: number;
}

export interface ReaderProbe {
  engineCall(timing: EngineCallTiming): void;
  commit(id: string, phase: string, actualMs: number): void;
}

function probe(): ReaderProbe | undefined {
  return (globalThis as { __readerProbe?: ReaderProbe }).__readerProbe;
}

export function reportEngineCall(timing: EngineCallTiming): void {
  probe()?.engineCall(timing);
}

/** A `<Profiler onRender>` callback. React reports commits only from a profiling build. */
export function reportReaderCommit(id: string, phase: string, actualMs: number): void {
  probe()?.commit(id, phase, actualMs);
}
