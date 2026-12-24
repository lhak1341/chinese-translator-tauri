import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { BackupReport } from '../../../types/BackupTypes';
import toast from '../../toast';
import {
  BACKUP_CHECK_MS,
  BACKUP_EVERY_MS,
  FIRST_BACKUP_DELAY_MS,
  backUpDictionaries,
  createBackupSchedule,
  getBackupProblems,
} from '../DictionaryBackups';

vi.mock(import('../../toast'), () => ({ default: { warning: vi.fn() } as never }));

const good: BackupReport = { made: 'a.zip', damaged: [], secondFolderError: null };
const backUp = vi.fn<(manual: boolean) => Promise<BackupReport>>();
const inTurn = vi.fn();
const betweenWrites = <T>(read: () => Promise<T>): Promise<T> => {
  inTurn();
  return read();
};

let close: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  backUp.mockReset().mockResolvedValue(good);
  vi.stubGlobal('electronAPI', { backUpDictionaries: backUp });
});
afterEach(() => {
  close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('one automatic copy after launch, between writes, then one a day', async () => {
  close = createBackupSchedule(betweenWrites).open();
  expect(backUp).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(FIRST_BACKUP_DELAY_MS);
  expect(backUp.mock.calls).toEqual([[false]]);
  expect(inTurn).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(BACKUP_EVERY_MS - BACKUP_CHECK_MS);
  expect(backUp).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2 * BACKUP_CHECK_MS);
  expect(backUp).toHaveBeenCalledTimes(2);
});

test('closing stops it', async () => {
  createBackupSchedule(betweenWrites).open()();
  await vi.advanceTimersByTimeAsync(2 * BACKUP_EVERY_MS);
  expect(backUp).not.toHaveBeenCalled();
});

test('a problem is reported once a launch and shown until a good copy', async () => {
  backUp.mockRejectedValue(new Error('disk full'));
  close = createBackupSchedule(betweenWrites).open();
  await vi.advanceTimersByTimeAsync(FIRST_BACKUP_DELAY_MS);
  await vi.advanceTimersByTimeAsync(BACKUP_EVERY_MS + BACKUP_CHECK_MS);
  expect(backUp).toHaveBeenCalledTimes(2);
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(getBackupProblems()).toEqual(['The last backup failed: disk full']);

  backUp.mockResolvedValue(good);
  await backUpDictionaries(betweenWrites, true);
  expect(getBackupProblems()).toEqual([]);
});

test('a damaged file and a missing second folder are both problems, though a copy was made', async () => {
  backUp.mockResolvedValue({
    made: 'a.zip',
    damaged: ['phrases'],
    secondFolderError: 'The second backup folder is missing',
  });
  await backUpDictionaries(betweenWrites, false);
  const said = getBackupProblems().join(' ');
  expect(said).toContain('phrases.json');
  expect(said).toContain('second backup folder is missing');
});

test('a good automatic copy says nothing', async () => {
  close = createBackupSchedule(betweenWrites).open();
  await vi.advanceTimersByTimeAsync(FIRST_BACKUP_DELAY_MS);
  expect(toast.warning).not.toHaveBeenCalled();
});
