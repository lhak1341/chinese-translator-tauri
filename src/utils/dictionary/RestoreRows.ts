import type { RestorePreview } from '../../types/BackupTypes';
import { hasPairedPatterns, inDisplayOrder, toPatternsId } from './DictionaryIdClassifier';

/** Whether restoring everything would touch this dictionary. */
export function wouldChange(row: RestorePreview): boolean {
  if (!row.inCopy) return row.existsNow;
  if (!row.restorable) return false;
  return !row.existsNow || row.damagedNow || row.added + row.removed + row.changed > 0;
}

const entries = (n: number): string => n + (n === 1 ? ' entry' : ' entries');

/** What a restore would do to one dictionary, in words. */
export function describeRestore(row: RestorePreview): string {
  if (!row.inCopy) {
    return 'Created since (' + entries(row.removed) + '). Restoring all removes it.';
  }
  if (!row.restorable) return 'Damaged in this backup, so it stays as it is.';
  if (row.damagedNow) return 'Damaged now. The backup has ' + entries(row.added) + '.';
  if (!row.existsNow) return 'Missing now. The backup has ' + entries(row.added) + '.';
  const parts = [
    [row.added, 'added'],
    [row.removed, 'removed'],
    [row.changed, 'changed'],
  ] as const;
  const said = parts.filter(([n]) => n > 0).map(([n, what]) => entries(n) + ' ' + what);
  return said.length > 0 ? said.join(', ') : 'Same as now.';
}

/**
 * The rows the Backups window lists: every dictionary that differs from the backup, or that the
 * backup cannot restore, with a book's names and its patterns side by side. One half of a pair
 * brings the other, even unchanged, since restoring one without the other is the user's choice.
 */
export function restoreRows(preview: readonly RestorePreview[]): RestorePreview[] {
  const byId = new Map(preview.map((row) => [row.dictionaryId, row]));
  const isWorthShowing = (row: RestorePreview): boolean => wouldChange(row) || !row.restorable;
  const shown = new Set<RestorePreview>();
  for (const id of inDisplayOrder([...byId.keys()])) {
    const ids = hasPairedPatterns(id) ? [id, toPatternsId(id)] : [id];
    const pair = ids.flatMap((member) => byId.get(member) ?? []);
    if (pair.some(isWorthShowing)) pair.forEach((row) => shown.add(row));
  }
  // A patterns half listed before its names was added alone; its pair, met later, adds the names.
  const rows = [...shown];
  return rows
    .filter((row) => !rows.some((names) => isPatternsOf(row, names)))
    .flatMap((row) => [row, ...rows.filter((patterns) => isPatternsOf(patterns, row))]);
}

function isPatternsOf(patterns: RestorePreview, names: RestorePreview): boolean {
  return (
    hasPairedPatterns(names.dictionaryId) &&
    toPatternsId(names.dictionaryId) === patterns.dictionaryId
  );
}
