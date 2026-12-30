import type {
  BookFingerprint,
  BookRecord,
  BookRecords,
  LibraryBook,
  LibraryScan,
} from '../../../types/ReaderTypes';
import { logger } from '../../logger';
import { extractErrorMessage } from '../../errorHelpers';
import {
  bookRecordsFile,
  forgetBookRecord,
  loadBookRecords,
  transformRecords,
} from './BookRecordsBackend';
import { refreshBookRecord } from './BookRecord';

/**
 * Progress is deliberately not copied here: the shelf reads it off the live record cache
 * (`useBookRecords`), so it cannot go stale.
 */
export interface ShelfBook extends LibraryBook {
  fingerprint: string;
}

/** Locale-aware, so the shelf reads A-Z as a reader expects; `scan_library` returns no order. */
export function byShelfTitle(a: LibraryBook, b: LibraryBook): number {
  return a.title.localeCompare(b.title);
}

/**
 * A known book whose file this scan did not find, by path or by fingerprint. Its record is kept.
 */
export interface UnavailableBook {
  fingerprint: string;
  title: string;
  lastKnownPath: string;
}

export interface ReconcileResult {
  shelfBooks: ShelfBook[];
  unavailableBooks: UnavailableBook[];
}

export type FingerprintFn = (
  fileName: string,
  libraryPath: string | null
) => Promise<BookFingerprint>;

const defaultFingerprintFn: FingerprintFn = (fileName, libraryPath) =>
  window.electronAPI.fingerprintBook(fileName, libraryPath);

export interface ReconciliationPlan {
  /**
   * Every file without an `available` record at that exact path, or whose size or modified time no
   * longer matches it. The rest are trusted, so a rescan does not fingerprint them again.
   */
  needFingerprint: LibraryBook[];
  /**
   * `freshRecords` is re-read under the write lock. Trusted files are found in it by the
   * fingerprint the plan remembered, never re-decided, so a write between the two reads (a position
   * flush from the open book) is kept.
   *
   * A fingerprint that matches an existing record relinks it, which is how a renamed file keeps the
   * reader's answers. An available record that matches no file is marked unavailable and kept.
   *
   * A file whose fingerprint failed, or a trusted file whose record vanished between the reads, is
   * left off the shelf this pass rather than given a fabricated record; the next scan retries it.
   * The record at its path stays available and is not listed as missing: the book is on disk, only
   * its identity went unread.
   */
  resolve(
    freshRecords: BookRecords,
    fingerprints: ReadonlyMap<string, BookFingerprint>
  ): { records: BookRecords } & ReconcileResult;
}

export function planReconciliation(
  records: BookRecords,
  scanBooks: LibraryBook[]
): ReconciliationPlan {
  const byPath = new Map<string, BookRecord>();
  for (const record of Object.values(records)) {
    if (record.available) byPath.set(record.lastKnownPath, record);
  }

  /** Scanned path → the fingerprint of its unchanged record. */
  const trusted = new Map<string, string>();
  /**
   * Scanned path → the fingerprint of the available record there, for a changed file: the record a
   * failed fingerprint must leave alone.
   */
  const heldAtPath = new Map<string, string>();
  const needFingerprint: LibraryBook[] = [];
  for (const file of scanBooks) {
    const existing = byPath.get(file.fileName);
    if (
      existing &&
      existing.sizeBytes === file.sizeBytes &&
      existing.modifiedMs === file.modifiedMs
    ) {
      trusted.set(file.fileName, existing.fingerprint);
    } else {
      needFingerprint.push(file);
      if (existing) heldAtPath.set(file.fileName, existing.fingerprint);
    }
  }

  const resolve: ReconciliationPlan['resolve'] = (freshRecords, fingerprints) => {
    const next: BookRecords = { ...freshRecords };
    const shelfBooks: ShelfBook[] = [];
    const matched = new Set<string>();
    /** Records a file on disk still stands behind, though it is off the shelf this pass. */
    const held = new Set<string>();

    for (const file of scanBooks) {
      let record: BookRecord;
      const trustedFingerprint = trusted.get(file.fileName);
      if (trustedFingerprint !== undefined) {
        const current = freshRecords[trustedFingerprint];
        if (!current) continue;
        record = current;
      } else {
        const fresh = fingerprints.get(file.fileName);
        if (!fresh) {
          const atPath = heldAtPath.get(file.fileName);
          if (atPath !== undefined) held.add(atPath);
          continue;
        }
        record = refreshBookRecord(next[fresh.fingerprint], fresh.fingerprint, {
          title: file.title,
          lastKnownPath: file.fileName,
          sizeBytes: fresh.sizeBytes,
          modifiedMs: file.modifiedMs,
          available: true,
        });
      }
      // Copies of one book under two names share a fingerprint. The first seen owns the record, so
      // the copies do not overwrite `lastKnownPath` back and forth; each still gets a shelf entry.
      if (!matched.has(record.fingerprint)) {
        next[record.fingerprint] = record;
        matched.add(record.fingerprint);
      }
      const owning = next[record.fingerprint];
      shelfBooks.push({ ...file, fingerprint: owning.fingerprint });
    }

    shelfBooks.sort(byShelfTitle);

    const unavailableBooks: UnavailableBook[] = [];
    for (const record of Object.values(next)) {
      if (matched.has(record.fingerprint) || held.has(record.fingerprint)) continue;
      if (record.available) {
        next[record.fingerprint] = { ...record, available: false };
      }
      const current = next[record.fingerprint];
      unavailableBooks.push({
        fingerprint: current.fingerprint,
        title: current.title,
        lastKnownPath: current.lastKnownPath,
      });
    }
    unavailableBooks.sort((a, b) => a.title.localeCompare(b.title));

    return { records: next, shelfBooks, unavailableBooks };
  };

  return { needFingerprint, resolve };
}

/**
 * Fingerprinting runs outside the write lock, since it shares no state. Saving runs inside it,
 * against records re-read there, so a concurrent write (a position flush from the open book) is not
 * lost.
 */
export async function reconcileLibraryScan(
  scanBooks: LibraryBook[],
  libraryPath: string | null,
  fingerprintFn: FingerprintFn = defaultFingerprintFn
): Promise<ReconcileResult> {
  const { records } = await loadBookRecords();
  const plan = planReconciliation(records, scanBooks);

  const fingerprints = new Map<string, BookFingerprint>();
  await Promise.all(
    plan.needFingerprint.map(async (file) => {
      try {
        fingerprints.set(file.fileName, await fingerprintFn(file.fileName, libraryPath));
      } catch (cause) {
        logger.error(`Failed to fingerprint ${file.fileName}:`, cause);
      }
    })
  );

  return transformRecords((freshRecords) => {
    const applied = plan.resolve(freshRecords, fingerprints);
    return {
      records: applied.records,
      result: { shelfBooks: applied.shelfBooks, unavailableBooks: applied.unavailableBooks },
    };
  });
}

/**
 * What one scan of the library came to: the **shelf outcome** (GLOSSARY.md "Bookshelf").
 *
 * - `loaded`: the scan was reconciled. A file whose identity could not be read is left off.
 * - `recordsUnknown`: the scan worked but the records failed to load or save, so no book's identity
 *   is known. The books still show, with no progress rather than "Not started"; none can be called
 *   missing either.
 * - `scanFailed`: the folder itself could not be scanned.
 */
export type ShelfOutcome =
  | {
      kind: 'loaded';
      libraryPath: string;
      books: ShelfBook[];
      unavailableBooks: UnavailableBook[];
    }
  | { kind: 'recordsUnknown'; libraryPath: string; books: LibraryBook[] }
  | { kind: 'scanFailed'; error: string };

export interface ScanShelfDeps {
  scanLibrary: (libraryPath: string | null) => Promise<LibraryScan>;
  reconcile: (books: LibraryBook[], libraryPath: string | null) => Promise<ReconcileResult>;
  pruneBookIndex: () => Promise<unknown>;
}

/**
 * Deletes the Candidate finder's index sidecars that no book record owns. Records not loaded
 * (or unreadable) read as none, and none prunes nothing: an empty list would call every
 * sidecar an orphan.
 */
export async function pruneBookIndex(): Promise<unknown> {
  const known = Object.keys(bookRecordsFile.state().value ?? {});
  return known.length === 0 ? 0 : window.electronAPI.pruneBookIndex(known);
}

/**
 * The shelf's Forget: the record, then its index sidecar. The prune is best-effort: an orphaned
 * sidecar is a cache, and the next scan's prune removes it. Forgetting the last record leaves its
 * sidecar until a record exists again, since an empty list prunes nothing.
 */
export async function forgetUnavailableBook(fingerprint: string): Promise<boolean> {
  const forgotten = await forgetBookRecord(fingerprint);
  if (forgotten) {
    try {
      await pruneBookIndex();
    } catch (cause) {
      logger.error('Failed to prune the book index after forgetting a book:', cause);
    }
  }
  return forgotten;
}

const defaultScanShelfDeps: ScanShelfDeps = {
  scanLibrary: (libraryPath) => window.electronAPI.scanLibrary(libraryPath),
  reconcile: (books, libraryPath) => reconcileLibraryScan(books, libraryPath),
  pruneBookIndex,
};

/**
 * Reconciles after every scan, not just the first: a rescan is the Reader's only refresh, so it
 * must catch a book that moved or came back.
 */
export async function scanShelf(
  libraryPath: string | null,
  deps: ScanShelfDeps = defaultScanShelfDeps
): Promise<ShelfOutcome> {
  let scan: LibraryScan;
  try {
    scan = await deps.scanLibrary(libraryPath);
  } catch (cause) {
    logger.error('Failed to scan the library:', cause);
    return { kind: 'scanFailed', error: extractErrorMessage(cause) };
  }
  try {
    const { shelfBooks, unavailableBooks } = await deps.reconcile(scan.books, libraryPath);
    // The sidecars are a cache, so a failure here costs nothing.
    try {
      await deps.pruneBookIndex();
    } catch (cause) {
      logger.warn('Failed to prune the book index:', cause);
    }
    return { kind: 'loaded', libraryPath: scan.libraryPath, books: shelfBooks, unavailableBooks };
  } catch (cause) {
    logger.error('Failed to reconcile book records:', cause);
    return {
      kind: 'recordsUnknown',
      libraryPath: scan.libraryPath,
      books: [...scan.books].sort(byShelfTitle),
    };
  }
}
