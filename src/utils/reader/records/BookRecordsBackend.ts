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
import { DEFAULT_DICTIONARY_SET, dictionarySetAfterRename } from './BindingActivation';

/** Each record validated; one that fails is dropped and counted. */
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
 * read-modify-write can save an empty map over the file. Every write — a scan's
 * reconciliation and a debounced position flush can land close together — runs under the
 * file's lock, so none can clobber another with a stale copy.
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

/** `books.json` as everything outside this module reads it: a view through `useAppFile`
 * (`useBookRecords`, the Candidate finder's dismissals), the index prune through `state()`.
 * Its state's `value` is `null` until the first load and is replaced, never mutated, on every
 * change (a load, a save, an invalidate), each of which notifies. Select only what is on
 * screen: a position write lands about once a second while reading. */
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
 * The one read-modify-write of books.json. Once every write queued ahead of it has settled,
 * `fn` gets the freshest records and returns the next ones plus a result for the caller;
 * returning the same `records` object it was given means "no change", and nothing is
 * saved. Every writer — the per-field setters, `recordBookOpened`, a rename, library
 * reconciliation — goes through here, so none can read stale records or save outside the
 * queue.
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
 * The records once every write already queued has landed — for a read that must see a
 * write started before it (Back queues the final position flush; a fast reopen must not
 * restore the position from before it). `loadBookRecords` is the snapshot as it is now.
 */
export async function readSettledRecords(): Promise<BookRecords> {
  return (await booksFile.readSettled()).value;
}

/**
 * The one read-modify-write of a single existing record, behind every per-field setter and
 * every dismiss or restore below. `update` gets the record and returns the next one, or
 * `null` for no change (nothing is saved). A record must already exist — `open_book` and
 * library-scan reconciliation both create one before the reader can produce anything to
 * write, so a missing record means a caller bug, not a recoverable state; it's logged and
 * skipped rather than fabricating a record with no observations to speak of.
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

/** One per-field write: the record with `patch` over it. */
function patchBookRecord(
  caller: string,
  fingerprint: string,
  patch: Partial<Pick<BookRecord, ReaderAnswerField | 'chapterOutline'>>
): Promise<void> {
  return updateBookRecord(caller, fingerprint, (existing) => ({ ...existing, ...patch }));
}

/**
 * Persist a reading position for one book, preserving everything else on its record.
 */
export function setReadingPosition(fingerprint: string, position: ReadingPosition): Promise<void> {
  return patchBookRecord('setReadingPosition', fingerprint, { position });
}

/**
 * Persist a freshly-elected chapter outline. Called once per fingerprint — right after
 * `detect_chapter_outline` runs on a book whose record didn't already carry one — so a
 * later open of the same, unchanged file skips election and goes straight to
 * `chapter_headers_for_pattern`.
 */
export function setChapterOutline(
  fingerprint: string,
  outline: ChapterOutlineSummary
): Promise<void> {
  return patchBookRecord('setChapterOutline', fingerprint, { chapterOutline: outline });
}

/**
 * Persist the user's manual pattern override, or clear it (`null`) to go back to trusting
 * election. Distinct from `setChapterOutline`: this never touches the detector's own
 * answer, so switching back to "auto" doesn't lose it.
 */
export function setManualChapterPattern(
  fingerprint: string,
  pattern: ChapterPatternId | null
): Promise<void> {
  return patchBookRecord('setManualChapterPattern', fingerprint, {
    manualChapterPattern: pattern,
  });
}

/**
 * Persist this book's answer to the binding question. Written immediately rather than
 * debounced like `position`: a binding change is rare, deliberate, and is followed by an
 * engine reinitialization the reader can see, so the write must already be on disk if the
 * app dies during it.
 *
 * Pass `{ fictionDictionary: null }` for the answer "no fiction dictionary" — never plain
 * `null`, which is the *unanswered* state and would re-offer the dialog on the next open.
 */
export function setBookBinding(fingerprint: string, binding: BookBinding): Promise<void> {
  return patchBookRecord('setBookBinding', fingerprint, { binding });
}

/**
 * Persist the non-fiction dictionaries this book reads with — written by `BookBindingStore`
 * each time the reader changes them while the book is open (GLOSSARY.md "Book dictionary
 * set"). At once, not debounced: a change is a deliberate click, and quitting the app runs no
 * Back that could flush it later.
 */
export function setBookDictionarySet(
  fingerprint: string,
  dictionarySet: BookDictionarySet
): Promise<void> {
  return patchBookRecord('setBookDictionarySet', fingerprint, { dictionarySet });
}

/**
 * Persist the text this book hides (`Omissions.ts`), replacing the list. Written at once,
 * like the binding: the reader just pressed Save and the book is about to reload with it.
 */
export function setOmissions(fingerprint: string, omissions: readonly string[]): Promise<void> {
  return patchBookRecord('setOmissions', fingerprint, { omissions: [...omissions] });
}

/**
 * One write per dismiss or restore of a Candidate finder name. The list stays sorted and
 * unique, as `validateBookRecord` would repair it; a name already in (or already out of) the
 * list changes nothing, so nothing is saved.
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

/** Stop offering `texts` in this book's Candidate finder, across re-runs and restarts: one write
 * for the lot, none when all are already dismissed. */
export function dismissCandidates(fingerprint: string, texts: readonly string[]): Promise<void> {
  return changeDismissed('dismissCandidates', fingerprint, (dismissed) => {
    const fresh = [...new Set(texts)].filter((text) => !dismissed.includes(text));
    return fresh.length === 0 ? null : [...dismissed, ...fresh].sort();
  });
}

/** Stop offering `text` in this book's Candidate finder, across re-runs and restarts. */
export function dismissCandidate(fingerprint: string, text: string): Promise<void> {
  return dismissCandidates(fingerprint, [text]);
}

/** Offer a dismissed name again. */
export function restoreCandidate(fingerprint: string, text: string): Promise<void> {
  return changeDismissed('restoreCandidate', fingerprint, (dismissed) =>
    dismissed.includes(text) ? dismissed.filter((name) => name !== text) : null
  );
}

/**
 * Carry a dictionary's rename into every book that names it: the binding of each book bound to
 * it (a fiction rename) and the dictionary set of each book reading with it (any other). The
 * rename itself is Rust's (file, paired patterns file, config); book records are TS-owned, so
 * this runs after it, under the same lock as every other records write.
 *
 * One of three writes to a reader's answer that the reader did not make (`unbindDictionary`
 * and `dropFromDictionarySets` are the others), and it is not a refresh: it keeps the answer
 * the reader gave, under the dictionary's new name.
 */
export function renameBoundDictionary(oldId: string, newId: string): Promise<void> {
  return rewriteRecords((record) => {
    const binding =
      record.binding?.fictionDictionary === oldId ? { fictionDictionary: newId } : record.binding;
    const dictionarySet = record.dictionarySet
      ? dictionarySetAfterRename(record.dictionarySet, oldId, newId)
      : null;
    return binding === record.binding && dictionarySet === record.dictionarySet
      ? record
      : { ...record, binding, dictionarySet };
  });
}

/**
 * Answer "no fiction dictionary" for every book bound to one that stopped being fiction —
 * promoted to generic as `promotedId`. Like a rename, a write to the reader's answer the
 * reader did not make; unlike one, it cannot keep the answer, since a book binds only to
 * fiction. So each of those books gets `promotedId` in its dictionary set instead, and keeps
 * the names it was reading with (a set never saved starts from `DEFAULT_DICTIONARY_SET`).
 */
export function unbindDictionary(dictionaryId: string, promotedId: string): Promise<void> {
  return rewriteRecords((record) => {
    if (record.binding?.fictionDictionary !== dictionaryId) return record;
    const set = record.dictionarySet ?? DEFAULT_DICTIONARY_SET;
    return {
      ...record,
      binding: { fictionDictionary: null },
      dictionarySet: set.activeProperNouns.includes(promotedId)
        ? set
        : { ...set, activeProperNouns: [...set.activeProperNouns, promotedId] },
    };
  });
}

/**
 * Take `dictionaryId` out of every book's dictionary set — a generic dictionary demoted to
 * fiction, which only a binding may name. A default it was falls back to none.
 */
export function dropFromDictionarySets(dictionaryId: string): Promise<void> {
  return rewriteRecords((record) => {
    const set = record.dictionarySet;
    if (!set) return record;
    if (
      !set.activeProperNouns.includes(dictionaryId) &&
      set.defaultQuickAddDictionary !== dictionaryId
    )
      return record;
    return {
      ...record,
      dictionarySet: {
        activeProperNouns: set.activeProperNouns.filter((id) => id !== dictionaryId),
        defaultQuickAddDictionary:
          set.defaultQuickAddDictionary === dictionaryId ? null : set.defaultQuickAddDictionary,
      },
    };
  });
}

/**
 * Add `dictionaryId` to the dictionary sets of the books `fingerprints` names — "keep them"
 * after a move took entries out of a dictionary those books read (GLOSSARY.md "Reach"). Like
 * `unbindDictionary`'s addition, a write to the reader's answer the reader asked for at the
 * move, not in the book; a set never saved starts from `DEFAULT_DICTIONARY_SET`. A book
 * already reading it, or with no record, is left alone.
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

/** One write over every record: `rewrite` returns the record itself for no change, and
 * nothing is saved when no record changed. */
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
 * Forget an unavailable book: delete its record, and with it everything the reader left there
 * (position, binding, chapter outline, dismissed names). `true` when a record was deleted.
 * Refused — nothing saved, `false` — when the record is already gone or the book is
 * available again: a rescan can find the file between the shelf showing the row and the click,
 * and a book on disk is not the reader's to lose by accident.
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

/** What `open_book` observes: the file, and its decoded content. */
export type OpenedBookObservations = Pick<
  BookObservations,
  'title' | 'lastKnownPath' | 'lineCount' | 'encodingLabel' | 'sizeBytes' | 'modifiedMs'
>;

/**
 * Refresh (or create) a record from a just-completed `open_book` — the reader's answers,
 * and the outline election observed, are kept from any existing record (see
 * `refreshBookRecord`). Defensive
 * against library-scan reconciliation having missed this book for some reason (e.g. it
 * was opened before the shelf's own scan finished): `open_book` always knows its own
 * fingerprint, title, line count and encoding, so it can materialize a record on its own.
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
