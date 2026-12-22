/**
 * A place in a list that is rebuilt around it (GLOSSARY.md "Keyed cursor"): the Worklist's queue
 * and the Basket's results each hold one. The key keeps the cursor on its item wherever a rebuild
 * puts it; the index is where it falls back to when that item is gone.
 */

/** Never changed in place: each move or settle gives a new one. */
export interface KeyedCursor {
  /** The item the cursor is on, or `null` before it has settled on one. */
  readonly key: string | null;
  readonly index: number;
}

interface Keyed {
  readonly key: string;
}

/** On the first item of whatever list comes next. */
export const CURSOR_AT_START: KeyedCursor = { key: null, index: 0 };

/** The cursor on the item at `index`, or at the nearest end of the list. */
export function cursorAt(items: readonly Keyed[], index: number): KeyedCursor {
  if (items.length === 0) return CURSOR_AT_START;
  const clamped = Math.min(Math.max(index, 0), items.length - 1);
  return { key: items[clamped].key, index: clamped };
}

/** Where a cursor stands in a list: `position` is -1 and `current` null when it is on nothing. */
export interface SettledCursor<T> {
  cursor: KeyedCursor;
  position: number;
  current: T | null;
}

/**
 * The cursor over a rebuilt list: still on its item, else at the same index. `null` means no
 * list was built (the Basket searches nothing while hidden), which is not an empty list: the
 * cursor is on nothing for now and keeps its place, where an empty list makes it start over.
 */
export function settle<T extends Keyed>(
  cursor: KeyedCursor,
  items: readonly T[] | null
): SettledCursor<T> {
  if (items === null) return { cursor, position: -1, current: null };
  if (items.length === 0) return { cursor: CURSOR_AT_START, position: -1, current: null };
  const kept = cursor.key === null ? -1 : items.findIndex((item) => item.key === cursor.key);
  const next = cursorAt(items, kept === -1 ? cursor.index : kept);
  return { cursor: next, position: next.index, current: items[next.index] };
}
