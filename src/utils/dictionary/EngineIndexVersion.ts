/** The version of the native engine's newest index, 0 until the first is built, and what is wrong
 * with it (GLOSSARY.md "Native engine"). */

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

/** Never goes down: the Reader and the Translator keep any line whose version is at least this one. */
export function publishEngineIndexVersion(version: number, unread: readonly string[] = []): void {
  if (version <= current) return;
  current = version;
  fault = unread.length > 0 ? { kind: 'unread', ids: unread } : null;
  notify();
}

export function publishEngineIndexFailure(): void {
  fault = { kind: current === 0 ? 'none' : 'outdated' };
  notify();
}
