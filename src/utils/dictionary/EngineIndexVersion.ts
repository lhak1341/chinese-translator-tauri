/**
 * The version of the native engine's newest index (GLOSSARY.md "Native engine"), for the screens
 * that translate with it: 0 until the first one is built. `EngineIndexSync` reports each build
 * through `useEngineIndex`; `useEngineIndexVersion` reads it.
 */

let current = 0;
const listeners = new Set<() => void>();

export const getEngineIndexVersion = (): number => current;

export function subscribeEngineIndexVersion(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Two builds can answer out of order; only a higher version counts. */
export function publishEngineIndexVersion(version: number): void {
  if (version <= current) return;
  current = version;
  for (const listener of listeners) listener();
}
