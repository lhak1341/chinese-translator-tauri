import type { BookRecord } from '../../../types/ReaderTypes';

/**
 * The reader's own answers. Nothing can regenerate these, so no refresh from a scan or an open ever
 * writes them; only their setters in `BookRecordsBackend.ts` do. Every other field is an
 * observation.
 */
export const READER_ANSWER_FIELDS = [
  'position',
  'manualChapterPattern',
  'binding',
  'dictionarySet',
  'dismissedCandidates',
  'omissions',
] as const satisfies readonly (keyof BookRecord)[];

export type ReaderAnswerField = (typeof READER_ANSWER_FIELDS)[number];

/**
 * What some source can observe again: the library scan sees the file, an open its decoded content
 * (`lineCount`, `encodingLabel`), election its structure (`chapterOutline`).
 */
export type BookObservations = Omit<BookRecord, 'fingerprint' | ReaderAnswerField>;

/**
 * The one source of defaults: a new record starts here, and `validateBookRecord` repairs a
 * malformed field to its value here.
 */
export function emptyBookRecord(fingerprint: string): BookRecord {
  return {
    fingerprint,
    position: null,
    manualChapterPattern: null,
    binding: null,
    dictionarySet: null,
    dismissedCandidates: [],
    omissions: [],
    title: '',
    lastKnownPath: '',
    lineCount: 0,
    encodingLabel: '',
    sizeBytes: 0,
    modifiedMs: 0,
    available: true,
    chapterOutline: null,
  };
}

/**
 * The reader's answers are re-applied from `existing` last, so an `observed` object wider than its
 * type (structural typing allows it) still cannot overwrite one.
 *
 * `chapterOutline` was elected over the text as decoded, so an open that reports a different
 * `encodingLabel` drops it, and the next outline load elects again. The same bytes keep the same
 * fingerprint, so nothing else would notice (issue #32: reopening a mis-detected book would
 * otherwise keep chapters matched in mojibake).
 *
 * `existing` must be this fingerprint's record, or `undefined` for a book never seen.
 */
export function refreshBookRecord(
  existing: BookRecord | undefined,
  fingerprint: string,
  observed: Partial<BookObservations>
): BookRecord {
  const base = emptyBookRecord(fingerprint);
  const answers: Pick<BookRecord, ReaderAnswerField> = {
    position: (existing ?? base).position,
    manualChapterPattern: (existing ?? base).manualChapterPattern,
    binding: (existing ?? base).binding,
    dictionarySet: (existing ?? base).dictionarySet,
    dismissedCandidates: (existing ?? base).dismissedCandidates,
    omissions: (existing ?? base).omissions,
  };
  const isRedecoded =
    existing !== undefined &&
    observed.encodingLabel !== undefined &&
    observed.encodingLabel !== existing.encodingLabel;
  return {
    ...base,
    ...existing,
    ...(isRedecoded ? { chapterOutline: null } : {}),
    ...observed,
    ...answers,
    fingerprint,
  };
}
