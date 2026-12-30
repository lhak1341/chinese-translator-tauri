import type { BookRecord } from '../../../../types/ReaderTypes';
import { emptyBookRecord } from '../BookRecord';

/**
 * An opened and scanned book's record. Built on `emptyBookRecord`, so a field added to `BookRecord`
 * reaches every fixture at once.
 */
export function makeBookRecord(overrides: Partial<BookRecord> = {}): BookRecord {
  return {
    ...emptyBookRecord('fp1'),
    title: 'Novel',
    lastKnownPath: 'novel.txt',
    lineCount: 500,
    encodingLabel: 'GBK',
    sizeBytes: 100,
    modifiedMs: 1000,
    ...overrides,
  };
}
