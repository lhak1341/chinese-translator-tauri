/**
 * TS half of the parity check with Rust's `novels` (src-tauri/src/word_counts.rs): the name
 * dictionaries a book is read with. Both read src/test/fixtures/book-active-names.json, so a rule
 * changed on one side fails the other. The records are raw, since Rust reads the file unrepaired.
 */
import { describe, expect, test } from 'vitest';
import fixture from '../../../../test/fixtures/book-active-names.json';
import { activeProperNounsOfBook } from '../BindingActivation';
import { validateBookRecord } from '../BookRecordValidation';

describe('the names a book is read with (shared with Rust)', () => {
  test.each(fixture.cases.map((row) => [row.name, row] as const))('%s', (_name, row) => {
    const record = validateBookRecord('a-book', row.record);
    expect(record && activeProperNounsOfBook(record)).toEqual(row.active);
  });
});
