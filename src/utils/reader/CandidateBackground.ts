import type { BackgroundBook, BookRecords } from '../../types/ReaderTypes';

/**
 * The other books the spread gate counts (ADR-111), indexed yet or not. Those bound to the same
 * fiction dictionary are left out: a series on one dictionary shares its names, and those names are
 * not common vocabulary.
 *
 * A record without an encoding label or a path is skipped: its sidecar could not be built.
 */
export function backgroundBooks(records: BookRecords, fingerprint: string): BackgroundBook[] {
  const fiction = records[fingerprint]?.binding?.fictionDictionary ?? null;
  return Object.values(records)
    .filter(
      (record) =>
        record.fingerprint !== fingerprint &&
        record.available &&
        record.encodingLabel !== '' &&
        record.lastKnownPath !== '' &&
        (fiction === null || record.binding?.fictionDictionary !== fiction)
    )
    .map((record) => ({
      fingerprint: record.fingerprint,
      fileName: record.lastKnownPath,
      encodingLabel: record.encodingLabel,
    }));
}
