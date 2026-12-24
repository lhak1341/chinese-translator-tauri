/**
 * Automatic backups (GLOSSARY.md "Backup", ADR-122): when a copy is made, and what is wrong with the
 * last attempt, which the Backups window shows until an attempt goes well. Rust makes the copies and
 * decides whether anything changed. A plain module; the useBackupSchedule hook opens the schedule.
 */

import { TOAST_DURATIONS, TOAST_IDS } from '../../constants/toastConfig';
import type { BackupReport } from '../../types/BackupTypes';
import { extractErrorMessage } from '../errorHelpers';
import toast from '../toast';

/** After the launch's own work: the books, the index and the first page. */
export const FIRST_BACKUP_DELAY_MS = 30_000;
export const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;
/** The day is checked on the clock, since a timer stands still while the Mac sleeps. */
export const BACKUP_CHECK_MS = 10 * 60 * 1000;

type BetweenWrites = <T>(read: () => Promise<T>) => Promise<T>;

let problems: readonly string[] = [];
const listeners = new Set<() => void>();

/** What was wrong with the last attempt; empty after a good one. */
export const getBackupProblems = (): readonly string[] => problems;

export function subscribeBackupProblems(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next: readonly string[]): void {
  problems = next;
  for (const listener of listeners) listener();
}

function problemsOf({ damaged, secondFolderError }: BackupReport): string[] {
  const found: string[] = [];
  if (damaged.length > 0) {
    const files = damaged.map((id) => id + '.json').join(', ');
    found.push(
      'Damaged: ' +
        files +
        '. It was copied as it is, and no old backup is deleted until it is fixed.'
    );
  }
  if (secondFolderError) found.push('No copy in the second folder: ' + secondFolderError + '.');
  return found;
}

/** Makes a copy between two writes, so it never holds half of an edit. An automatic one is made only
 * if something changed. Never rejects: null means it failed, and the problems say why. */
export async function backUpDictionaries(
  betweenWrites: BetweenWrites,
  manual: boolean
): Promise<BackupReport | null> {
  try {
    const report = await betweenWrites(() => window.electronAPI.backUpDictionaries(manual));
    publish(problemsOf(report));
    return report;
  } catch (error) {
    publish(['The last backup failed: ' + extractErrorMessage(error)]);
    return null;
  }
}

export interface BackupSchedule {
  /** Starts the timers; returns what stops them. */
  open: () => () => void;
}

/** A copy a little after launch, then one a day while the app stays open. A launch reports a problem
 * once; the Backups window goes on showing it. */
export function createBackupSchedule(betweenWrites: BetweenWrites): BackupSchedule {
  let hasWarned = false;
  let lastRun: number | null = null;

  async function run(): Promise<void> {
    lastRun = Date.now();
    await backUpDictionaries(betweenWrites, false);
    if (hasWarned || problems.length === 0) return;
    hasWarned = true;
    toast.warning('Backup problem. ' + problems.join(' '), {
      duration: TOAST_DURATIONS.CRITICAL,
      id: TOAST_IDS.BACKUP_PROBLEM,
    });
  }

  return {
    open() {
      const first = setTimeout(() => void run(), FIRST_BACKUP_DELAY_MS);
      const daily = setInterval(() => {
        if (lastRun !== null && Date.now() - lastRun >= BACKUP_EVERY_MS) void run();
      }, BACKUP_CHECK_MS);
      return () => {
        clearTimeout(first);
        clearInterval(daily);
      };
    },
  };
}
