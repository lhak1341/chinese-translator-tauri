/**
 * The dictionaries entries were last moved into, newest first, for the dictionary picker's
 * empty field. Kept in module memory for the session: nothing is saved, and a restart starts
 * with none.
 */

import { renamedId, type DictionaryRename } from './DictionaryIdClassifier';

const LIMIT = 5;
let recent: readonly string[] = [];
const listeners = new Set<() => void>();

export function getRecentMoveTargets(): readonly string[] {
  return recent;
}

export function subscribeRecentMoveTargets(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called once a move into `id` has succeeded. */
export function rememberMoveTarget(id: string): void {
  recent = [id, ...recent.filter((x) => x !== id)].slice(0, LIMIT);
  listeners.forEach((l) => l());
}

/** Carries renamed dictionaries' new ids into the list, each keeping its place. */
export function renameRecentMoveTargets(renames: readonly DictionaryRename[]): void {
  if (!recent.some((id) => renamedId(id, renames) !== id)) return;
  recent = recent.map((id) => renamedId(id, renames));
  listeners.forEach((l) => l());
}

/** Tests only: the session's start. */
export function forgetRecentMoveTargets(): void {
  recent = [];
  listeners.forEach((l) => l());
}
