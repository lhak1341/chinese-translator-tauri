import type { ShelfBook, ShelfOutcome } from './records/ReconcileLibrary';

/** `lastBook` is a fingerprint, not a file name, so a renamed book is still found. Only a `loaded`
 * shelf knows fingerprints; after any other scan the reader lands on the shelf, not in a guess. */
export function findLastBook(
  outcome: ShelfOutcome | null,
  lastBook: string | null
): ShelfBook | null {
  if (!lastBook || outcome?.kind !== 'loaded') return null;
  return outcome.books.find((book) => book.fingerprint === lastBook) ?? null;
}
