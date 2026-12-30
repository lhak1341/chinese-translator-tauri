import { createAppFile, type AppFileReadable } from '../../appFile';
import type {
  BookBinding,
  BookDictionarySet,
  BookRecord,
  BookRecords,
  ChapterOutlineSummary,
  ChapterPatternId,
  ReadingPosition,
} from '../../../types/ReaderTypes';
import { validateBookRecord } from './BookRecordValidation';
import { refreshBookRecord, type BookObservations, type ReaderAnswerField } from './BookRecord';
import { logger } from '../../logger';
import { answersAfterRename, DEFAULT_DICTIONARY_SET } from './BindingActivation';

function parseRecords(data: unknown): { value: BookRecords; dropped: number } {
  const rawMap = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const value: BookRecords = {};
  let dropped = 0;
  for (const [fingerprint, raw] of Object.entries(rawMap)) {
    const record = validateBookRecord(fingerprint, raw);
    if (record) {
      value[fingerprint] = record;
    } else {
      dropped++;
    }
  }
  return { value, dropped };
}

/**
 * `books.json` (GLOSSARY.md "App file"). A failed read throws and caches nothing, so no
 * read-modify-write can save an empty map over the file.
 */
const booksFile = createAppFile<BookRecords>({
  fileName: 'books.json',
  what: 'Reading progress (books.json)',
  load: () => window.electronAPI.loadBookRecords(),
  save: (records) => window.electronAPI.saveBookRecords(records),
  parse: parseRecords,
  onUnreadable: 'throw',
  saveError: 'Failed to save book records',
});

/** Select only what is on screen: a position write lands about once a second while reading. */
export const bookRecordsFile: AppFileReadable<BookRecords> = booksFile.readable;

export interface LoadBookRecordsResult {
  records: BookRecords;
  droppedCount: number;
}

export async function loadBookRecords(): Promise<LoadBookRecordsResult> {
  const { value, dropped } = await booksFile.read();
  return { records: value, droppedCount: dropped };
}

export function invalidateBookRecords(): void {
  booksFile.invalidate();
}

/**
 * The one write of `books.json`. `fn` gets the records as every write queued ahead of it left them;
 * returning the same `records` object means "no change", and nothing is saved.
 */
export function transformRecords<T>(
  fn: (records: BookRecords) => { records: BookRecords; result: T }
): Promise<T> {
  return booksFile.transform((current) => {
    const { records, result } = fn(current);
    return { value: records, result };
  });
}

/**
 * The records once every write already queued has landed. Back queues the final position flush, and
 * a fast reopen must not restore the position from before it. `loadBookRecords` does not wait.
 */
export async function readSettledRecords(): Promise<BookRecords> {
  return (await booksFile.readSettled()).value;
}

/**
 * `update` returns `null` for no change. A missing record is logged and skipped, not fabricated: it
 * would hold no observations. A book whose record failed to save on open is read without one.
 */
function updateBookRecord(
  caller: string,
  fingerprint: string,
  update: (existing: BookRecord) => BookRecord | null
): Promise<void> {
  return transformRecords((records) => {
    const existing = records[fingerprint];
    if (!existing) {
      logger.warn(`${caller}: no record for ${fingerprint}, skipping`);
      return { records, result: undefined };
    }
    const updated = update(existing);
    if (updated === null) return { records, result: undefined };
    return { records: { ...records, [fingerprint]: updated }, result: undefined };
  });
}

function patchBookRecord(
  caller: string,
  fingerprint: string,
  patch: Partial<Pick<BookRecord, ReaderAnswerField | 'chapterOutline'>>
): Promise<void> {
  return updateBookRecord(caller, fingerprint, (existing) => ({ ...existing, ...patch }));
}

export function setReadingPosition(fingerprint: string, position: ReadingPosition): Promise<void> {
  return patchBookRecord('setReadingPosition', fingerprint, { position });
}

export function setChapterOutline(
  fingerprint: string,
  outline: ChapterOutlineSummary
): Promise<void> {
  return patchBookRecord('setChapterOutline', fingerprint, { chapterOutline: outline });
}

/** `null` goes back to trusting election. */
export function setManualChapterPattern(
  fingerprint: string,
  pattern: ChapterPatternId | null
): Promise<void> {
  return patchBookRecord('setManualChapterPattern', fingerprint, {
    manualChapterPattern: pattern,
  });
}

/**
 * Written at once, not debounced like `position`: an index rebuild follows, and the answer must
 * already be on disk if the app dies during it.
 */
export function setBookBinding(fingerprint: string, binding: BookBinding): Promise<void> {
  return patchBookRecord('setBookBinding', fingerprint, { binding });
}

export function setBookDictionarySet(
  fingerprint: string,
  dictionarySet: BookDictionarySet
): Promise<void> {
  return patchBookRecord('setBookDictionarySet', fingerprint, { dictionarySet });
}

export function setOmissions(fingerprint: string, omissions: readonly string[]): Promise<void> {
  return patchBookRecord('setOmissions', fingerprint, { omissions: [...omissions] });
}

/**
 * `change` returns `null` for no change. The list stays sorted and unique, as `validateBookRecord`
 * would repair it.
 */
function changeDismissed(
  caller: string,
  fingerprint: string,
  change: (dismissed: string[]) => string[] | null
): Promise<void> {
  return updateBookRecord(caller, fingerprint, (existing) => {
    const next = change(existing.dismissedCandidates);
    return next === null ? null : { ...existing, dismissedCandidates: next };
  });
}

/** One write for the lot. */
export function dismissCandidates(fingerprint: string, texts: readonly string[]): Promise<void> {
  return changeDismissed('dismissCandidates', fingerprint, (dismissed) => {
    const fresh = [...new Set(texts)].filter((text) => !dismissed.includes(text));
    return fresh.length === 0 ? null : [...dismissed, ...fresh].sort();
  });
}

export function dismissCandidate(fingerprint: string, text: string): Promise<void> {
  return dismissCandidates(fingerprint, [text]);
}

export function restoreCandidate(fingerprint: string, text: string): Promise<void> {
  return changeDismissed('restoreCandidate', fingerprint, (dismissed) =>
    dismissed.includes(text) ? dismissed.filter((name) => name !== text) : null
  );
}

/**
 * Carries a dictionary's new id into the answers of every book that names it. Rust has already
 * moved the files and rewritten config; book records are TS-owned.
 *
 * A write to a reader's answer that the reader did not make: it keeps what the reader chose, as far
 * as the dictionary's new tier allows.
 */
export function renameInBookRecords(oldId: string, newId: string): Promise<void> {
  return rewriteRecords((record) => {
    const answers = answersAfterRename(record, [[oldId, newId]]);
    return answers === record ? record : { ...record, ...answers };
  });
}

/**
 * "Keep them", after a move took entries out of a dictionary these books read (GLOSSARY.md
 * "Reach"): a write to the reader's answer that the reader asked for at the move, not in the book.
 */
export function addToDictionarySets(
  dictionaryId: string,
  fingerprints: readonly string[]
): Promise<void> {
  const named = new Set(fingerprints);
  return rewriteRecords((record) => {
    if (!named.has(record.fingerprint)) return record;
    const set = record.dictionarySet ?? DEFAULT_DICTIONARY_SET;
    if (set.activeProperNouns.includes(dictionaryId)) return record;
    return {
      ...record,
      dictionarySet: { ...set, activeProperNouns: [...set.activeProperNouns, dictionaryId] },
    };
  });
}

/** One write over every record; `rewrite` returns the record itself for no change. */
function rewriteRecords(rewrite: (record: BookRecord) => BookRecord): Promise<void> {
  return transformRecords((records) => {
    let changed = false;
    const updated: BookRecords = {};
    for (const [fingerprint, record] of Object.entries(records)) {
      const next = rewrite(record);
      if (next !== record) changed = true;
      updated[fingerprint] = next;
    }
    return { records: changed ? updated : records, result: undefined };
  });
}

/**
 * `true` when a record was deleted. Refused when the book is available again: a rescan can find the
 * file between the shelf showing the row and the click, and a book on disk is not the reader's to
 * lose by accident.
 */
export function forgetBookRecord(fingerprint: string): Promise<boolean> {
  return transformRecords((records) => {
    const existing = records[fingerprint];
    if (!existing || existing.available) return { records, result: false };
    const rest: BookRecords = { ...records };
    delete rest[fingerprint];
    return { records: rest, result: true };
  });
}

/** What an open observes: `modifiedMs` is the shelf's, the rest what `open_book` returned. */
export type OpenedBookObservations = Pick<
  BookObservations,
  'title' | 'lastKnownPath' | 'lineCount' | 'encodingLabel' | 'sizeBytes' | 'modifiedMs'
>;

/**
 * Creates the record when there is none: the shelf still opens books when its scan could not be
 * matched to the records (`recordsUnknown`).
 */
export function recordBookOpened(
  fingerprint: string,
  observed: OpenedBookObservations
): Promise<BookRecord> {
  return transformRecords((records) => {
    const updated = refreshBookRecord(records[fingerprint], fingerprint, {
      ...observed,
      available: true,
    });
    return { records: { ...records, [fingerprint]: updated }, result: updated };
  });
}
