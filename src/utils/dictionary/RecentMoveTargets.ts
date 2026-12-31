/** For the dictionary picker's empty field, newest first. Kept in memory for the session: nothing is
 * saved. */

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

/** Called only once the entries have landed in `id`. */
export function rememberMoveTarget(id: string): void {
  recent = [id, ...recent.filter((x) => x !== id)].slice(0, LIMIT);
  listeners.forEach((l) => l());
}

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
