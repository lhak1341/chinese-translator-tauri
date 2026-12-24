import { describe, expect, test } from 'vitest';
import type { RestorePreview } from '../../../types/BackupTypes';
import { describeRestore, restoreRows, wouldChange } from '../RestoreRows';

const row = (dictionaryId: string, over: Partial<RestorePreview> = {}): RestorePreview => ({
  dictionaryId,
  inCopy: true,
  restorable: true,
  added: 0,
  removed: 0,
  changed: 0,
  damagedNow: false,
  existsNow: true,
  ...over,
});
const ids = (rows: RestorePreview[]) => rows.map((r) => r.dictionaryId);

describe('restoreRows', () => {
  test('leaves out what a restore would not touch', () => {
    expect(ids(restoreRows([row('phrases'), row('patterns', { changed: 1 })]))).toEqual([
      'patterns',
    ]);
  });

  test('puts a book’s names and patterns side by side, whichever half differs', () => {
    const others = [row('phrases', { added: 1 }), row('properNouns', { added: 1 })];
    for (const changed of ['properNouns-f_A', 'patterns-f_A']) {
      const pair = ['patterns-f_A', 'properNouns-f_A'].map((id) =>
        row(id, { changed: id === changed ? 1 : 0 })
      );
      const shown = ids(restoreRows([...pair, ...others]));
      expect(shown).toHaveLength(4);
      expect(shown.indexOf('patterns-f_A')).toBe(shown.indexOf('properNouns-f_A') + 1);
    }
  });

  test('shows one the backup has damaged, though nothing would change', () => {
    const damaged = row('phrases', { restorable: false });
    expect(wouldChange(damaged)).toBe(false);
    expect(ids(restoreRows([damaged]))).toEqual(['phrases']);
  });
});

test('describeRestore says what would happen', () => {
  expect(describeRestore(row('phrases', { added: 1, changed: 2 }))).toBe(
    '1 entry added, 2 entries changed'
  );
  expect(describeRestore(row('phrases'))).toBe('Same as now.');
  expect(describeRestore(row('phrases', { inCopy: false, restorable: false, removed: 3 }))).toMatch(
    /Created since \(3 entries\).*removes it/
  );
  expect(describeRestore(row('phrases', { restorable: false }))).toMatch(/Damaged in this backup/);
  expect(describeRestore(row('phrases', { damagedNow: true, added: 5 }))).toMatch(/Damaged now/);
});
