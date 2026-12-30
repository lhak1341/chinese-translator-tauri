import type { NativeEntry } from './NativeLines';

/** Whether two highlights name the same thing: entries do when they share a Chinese character, so a
 * highlight kept over a dictionary edit still finds the entry that holds its characters. */
export function isSameHighlight(a: NativeEntry | null, b: NativeEntry | null): boolean {
  if (a === null || b === null) return false;
  return a.line === b.line && a.start < b.end && b.start < a.end;
}

/** Names an entry within its row (`data-entry`). */
export const entryKey = ({ start, end }: NativeEntry): string => `${start}-${end}`;
