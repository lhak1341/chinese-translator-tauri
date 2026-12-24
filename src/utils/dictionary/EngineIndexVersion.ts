/**
 * The version of the native engine's newest index (GLOSSARY.md "Native engine"), for the screens
 * that translate with it: 0 until the first one is built. And what is wrong with that index, for
 * the banner that says so (`EngineIndexBanner`). `EngineIndexSync` reports each build through
 * `useEngineIndex`; `useEngineIndexVersion` reads the version.
 */

/**
 * - `none`: no index could be built, so nothing translates.
 * - `outdated`: the last rebuild failed, and the index before it is still in use.
 * - `unread`: the index is without these dictionaries, whose files could not be read.
 */
export type EngineIndexFault =
  { kind: 'none' } | { kind: 'outdated' } | { kind: 'unread'; ids: readonly string[] };

let current = 0;
let fault: EngineIndexFault | null = null;
const listeners = new Set<() => void>();

const notify = (): void => {
  for (const listener of listeners) listener();
};

export const getEngineIndexVersion = (): number => current;

/** `null` before the first build ends, and after a good one. */
export const getEngineIndexFault = (): EngineIndexFault | null => fault;

/** Told of a new version and of a new fault. */
export function subscribeEngineIndexVersion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Two builds can answer out of order; only a higher version counts. */
export function publishEngineIndexVersion(version: number, unread: readonly string[] = []): void {
  if (version <= current) return;
  current = version;
  fault = unread.length > 0 ? { kind: 'unread', ids: unread } : null;
  notify();
}

/** A build failed. The next good one clears it. */
export function publishEngineIndexFailure(): void {
  fault = { kind: current === 0 ? 'none' : 'outdated' };
  notify();
}
