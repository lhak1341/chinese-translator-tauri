import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import React from 'react';
import { beforeEach, expect, test, vi } from 'vitest';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';
import type { BackupCopy, BackupList, RestorePreview } from '../../../types/BackupTypes';
import type { DictionaryOperationResult } from '../../../types/ElectronTypes';
import type { ImportOutcome } from '../DictionaryStore';
import BackupsDialog from '../BackupsDialog';

const actions = vi.hoisted(() => ({
  betweenWrites: <T,>(read: () => Promise<T>): Promise<T> => read(),
  restoreFiles: async (
    restore: () => Promise<DictionaryOperationResult>
  ): Promise<ImportOutcome> => {
    const { success, message, error } = await restore();
    return success ? { status: 'imported', message } : { status: 'failed', error };
  },
}));
vi.mock(import('../DictionaryContext'), () => ({ useDictionaryActions: () => actions as never }));
const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock(import('../../../utils/toast'), () => ({ default: toast as never }));
const chosen = vi.hoisted(() => ({ folder: '/Volumes/Copies' }));
vi.mock(import('@tauri-apps/plugin-dialog'), () => ({
  open: (async () => chosen.folder) as never,
}));

const copy = (name: string, over: Partial<BackupCopy> = {}): BackupCopy => ({
  name,
  createdAt: '2026-12-24T08:00:00',
  reason: 'daily',
  damaged: false,
  inMain: true,
  ...over,
});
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

const api = {
  listBackups: vi.fn<() => Promise<BackupList>>(),
  previewBackup: vi.fn<(name: string) => Promise<RestorePreview[]>>(),
  restoreBackup: vi.fn<(name: string, id: string | null) => Promise<DictionaryOperationResult>>(),
  backUpDictionaries: vi.fn(),
};
let config: ReturnType<typeof installFakeConfigDisk>;

beforeEach(() => {
  vi.clearAllMocks();
  api.listBackups.mockResolvedValue({
    copies: [
      copy('new.zip'),
      copy('old.zip', { createdAt: '2026-12-01T08:00:00', reason: 'before-import' }),
    ],
    secondFolderReachable: null,
  });
  api.previewBackup.mockResolvedValue([
    row('phrases', { removed: 2 }),
    row('properNouns-f_New', { inCopy: false, restorable: false, removed: 4 }),
  ]);
  api.restoreBackup.mockResolvedValue({ success: true, message: 'Restored 1 dictionary' });
  api.backUpDictionaries.mockResolvedValue({ made: 'x.zip', damaged: [], secondFolderError: null });
  Object.assign(window, { electronAPI: { ...api } });
  config = installFakeConfigDisk();
});

async function openCopy() {
  const user = userEvent.setup();
  render(<BackupsDialog onClose={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /Automatic/ }));
  await screen.findByRole('list', { name: 'Differences' });
  return user;
}

test('one dictionary is restored only after the user confirms', async () => {
  const user = await openCopy();
  await user.click(screen.getByRole('button', { name: 'Restore Phrases' }));
  expect(api.restoreBackup).not.toHaveBeenCalled();
  const confirm = screen.getByRole('group', { name: 'Confirm restore' });
  expect(confirm).toHaveTextContent('2 entries removed');

  await user.click(within(confirm).getByRole('button', { name: 'Confirm restore' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Restored 1 dictionary'));
  expect(api.restoreBackup.mock.calls).toEqual([['new.zip', 'phrases']]);
  expect(api.previewBackup).toHaveBeenCalledTimes(2);
});

test('restoring all says what it removes, and a dictionary created since has no button of its own', async () => {
  const user = await openCopy();
  expect(screen.queryByRole('button', { name: /Restore Proper Nouns/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Restore all' }));
  const confirm = screen.getByRole('group', { name: 'Confirm restore' });
  expect(confirm).toHaveTextContent('1 created since are removed');
  await user.click(within(confirm).getByRole('button', { name: 'Confirm restore' }));
  await waitFor(() => expect(api.restoreBackup.mock.calls).toEqual([['new.zip', null]]));
});

test('a failed restore keeps its reason on screen', async () => {
  api.restoreBackup.mockResolvedValue({
    success: false,
    error: 'disk full. Nothing was restored.',
  });
  const user = await openCopy();
  await user.click(screen.getByRole('button', { name: 'Restore Phrases' }));
  await user.click(screen.getByRole('button', { name: 'Confirm restore' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full. Nothing was restored.');
  expect(toast.success).not.toHaveBeenCalled();
});

test('a copy chosen while another is being read is the one shown', async () => {
  let finishFirst!: (rows: RestorePreview[]) => void;
  api.previewBackup
    .mockImplementationOnce(() => new Promise((resolve) => (finishFirst = resolve)))
    .mockResolvedValueOnce([row('patterns', { changed: 1 })]);
  const user = userEvent.setup();
  render(<BackupsDialog onClose={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: /Automatic/ }));
  await user.click(screen.getByRole('button', { name: /Before an import/ }));
  const differences = await screen.findByRole('list', { name: 'Differences' });
  finishFirst([row('phrases', { changed: 1 })]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(differences).toHaveTextContent('Patterns');
  expect(screen.queryByText('Phrases')).toBeNull();
});

test('choosing a second folder saves it, then puts a copy there', async () => {
  const user = userEvent.setup();
  render(<BackupsDialog onClose={vi.fn()} />);
  api.backUpDictionaries.mockImplementation(async () => {
    expect(config.disk.raw.backupFolder).toBe(chosen.folder);
    return { made: null, damaged: [], secondFolderError: null };
  });
  await user.click(await screen.findByRole('button', { name: 'Choose…' }));
  await screen.findByText(chosen.folder);
  await waitFor(() => expect(api.backUpDictionaries).toHaveBeenCalledWith(false));
});
