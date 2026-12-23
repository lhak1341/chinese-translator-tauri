import type { ReaderSegment } from './LineSegments';
import type { NativeEntry, NativeRun } from './NativeLines';

/**
 * Today's engine: a semantic unit, as a chunk key plus an index into that chunk's own arrays.
 *
 * Never a bare index: the Reader translates a book in ~600-character chunks, each with
 * semantic arrays numbered from zero, so unit 4 means something different in every chunk on
 * screen and an index alone would light up one word per chunk.
 */
export interface UnitHighlight {
  chunkKey: string;
  unitIndex: number;
}

/** What is lit in the three panels: a unit of today's engine, or an entry of the native one, named
 * by the Chinese it covers. */
export type ReaderHighlight = UnitHighlight | NativeEntry;

/** A clickable or plain stretch of a row, from either engine. */
export type RowRun = ReaderSegment | NativeRun;

/** What a click on this run lights; `null` when it is not clickable. */
export function highlightOf(run: RowRun): ReaderHighlight | null {
  if ('entry' in run) return run.entry;
  return run.chunkKey === '' ? null : { chunkKey: run.chunkKey, unitIndex: run.unitIndex };
}

/** Whether two highlights name the same thing. Entries do when they share a Chinese character, so a
 * highlight kept over a dictionary edit still finds the entry that holds its characters. */
export function isSameHighlight(a: ReaderHighlight | null, b: ReaderHighlight | null): boolean {
  if (a === null || b === null) return false;
  if ('line' in a) return 'line' in b && a.line === b.line && a.start < b.end && b.start < a.end;
  return 'chunkKey' in b && a.chunkKey === b.chunkKey && a.unitIndex === b.unitIndex;
}

/** Names an entry of the native engine within its row (`data-entry`). */
export const entryKey = ({ start, end }: NativeEntry): string => `${start}-${end}`;
