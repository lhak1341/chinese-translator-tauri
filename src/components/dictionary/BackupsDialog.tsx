import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AlertCircle, Loader } from 'lucide-react';
import { Button, Dialog, DialogClose, DialogPopup } from '@lhak/style/react';
import { useAppConfig } from '../../hooks/useAppConfig';
import type { BackupCopy, BackupList, RestorePreview } from '../../types/BackupTypes';
import { saveAppConfig } from '../../utils/appConfig';
import {
  backUpDictionaries,
  getBackupProblems,
  subscribeBackupProblems,
} from '../../utils/dictionary/DictionaryBackups';
import { getDictionaryDropdownLabel } from '../../utils/dictionary/DictionaryLabels';
import { describeRestore, restoreRows, wouldChange } from '../../utils/dictionary/RestoreRows';
import { extractErrorMessage } from '../../utils/errorHelpers';
import toast from '../../utils/toast';
import { useDictionaryActions } from './DictionaryContext';
import styles from '../../styles/BackupsDialog.module.css';

const REASONS: Record<BackupCopy['reason'], string> = {
  daily: 'Automatic',
  manual: 'Made by you',
  'before-import': 'Before an import',
  'before-restore': 'Before a restore',
};

const when = (copy: BackupCopy): string =>
  new Date(copy.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** What the user is asked to confirm: one dictionary, or all of them (null). */
interface Asked {
  dictionaryId: string | null;
  summary: string;
}

/**
 * The Backups window (GLOSSARY.md "Backup"): the dated copies, the second folder, and restoring one
 * dictionary or all of them. Mounted to open; onClose runs once the kit dialog's exit has played.
 */
const BackupsDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { betweenWrites, restoreFiles } = useDictionaryActions();
  const { config } = useAppConfig();
  const secondFolder = config.backup.folder;
  const problems = useSyncExternalStore(subscribeBackupProblems, getBackupProblems);

  const [open, setOpen] = useState(true);
  const [list, setList] = useState<BackupList | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<RestorePreview[] | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Only the request started last may land: another copy can be chosen while one is being read.
  const latestList = useRef(0);
  const latestPreview = useRef(0);

  const refreshList = useCallback(async (): Promise<void> => {
    const id = (latestList.current += 1);
    try {
      const next = await window.electronAPI.listBackups();
      if (latestList.current === id) setList(next);
    } catch (cause) {
      if (latestList.current === id) setError(extractErrorMessage(cause));
    }
  }, []);

  useEffect(() => {
    void refreshList();
  }, [refreshList]);

  const showCopy = async (name: string): Promise<void> => {
    const id = (latestPreview.current += 1);
    setSelected(name);
    setPreview(null);
    setAsked(null);
    setError(null);
    try {
      const next = await betweenWrites(() => window.electronAPI.previewBackup(name));
      if (latestPreview.current === id) setPreview(next);
    } catch (cause) {
      if (latestPreview.current === id) setError(extractErrorMessage(cause));
    }
  };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      setError(extractErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const backUpNow = (): Promise<void> =>
    run(async () => {
      const report = await backUpDictionaries(betweenWrites, true);
      if (report?.made) toast.success('Backup made');
      else if (report) setError('There are no dictionaries to back up.');
      await refreshList();
    });

  const setSecondFolder = (folder: string | null): Promise<void> =>
    run(async () => {
      await saveAppConfig({ backup: { folder } });
      // Puts the newest copy there now, or says why it cannot.
      await backUpDictionaries(betweenWrites, false);
      await refreshList();
    });

  const chooseSecondFolder = (): Promise<void> =>
    run(async () => {
      const { open: openDialog } = await import('@tauri-apps/plugin-dialog');
      const chosen = await openDialog({
        directory: true,
        multiple: false,
        title: 'Choose the second backup folder',
      });
      if (typeof chosen === 'string') await setSecondFolder(chosen);
    });

  const restore = (name: string, { dictionaryId }: Asked): Promise<void> =>
    run(async () => {
      const outcome = await restoreFiles(() =>
        window.electronAPI.restoreBackup(name, dictionaryId)
      );
      setAsked(null);
      if (outcome.status === 'imported') toast.success(outcome.message ?? 'Restored');
      // The copy made before a restore is new, and the differences are not the ones shown.
      await refreshList();
      await showCopy(name);
      if (outcome.status === 'failed') setError(outcome.error ?? 'The restore failed.');
      if (outcome.status === 'reload-failed') {
        setError('Restored, but the dictionaries could not be read again. Press Cmd-R.');
      }
    });

  const rows = preview && restoreRows(preview);
  const changing = preview?.filter(wouldChange) ?? [];
  const removing = changing.filter((row) => !row.inCopy).length;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) setOpen(false);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogPopup title="Backups" className={styles.modal} closeDisabled={busy}>
        <div className={styles.body}>
          {problems.map((problem) => (
            <div key={problem} className={styles.problem} role="status">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{problem}</span>
            </div>
          ))}

          <div className={styles.bar}>
            <span className={styles.folder}>
              Second folder:{' '}
              {secondFolder ? <span title={secondFolder}>{secondFolder}</span> : 'none'}
              {secondFolder && list?.secondFolderReachable === false && (
                <strong className={styles.missing}> (missing)</strong>
              )}
            </span>
            <Button onClick={() => void chooseSecondFolder()} disabled={busy}>
              Choose…
            </Button>
            {secondFolder && (
              <Button onClick={() => void setSecondFolder(null)} disabled={busy}>
                Stop using it
              </Button>
            )}
            <Button variant="primary" onClick={() => void backUpNow()} disabled={busy}>
              {busy && <Loader size={13} className="animate-spin" />}
              Back up now
            </Button>
          </div>

          <div className={styles.columns}>
            <ul className={styles.copies} aria-label="Backups">
              {list?.copies.length === 0 && <li className={styles.hint}>No backups yet.</li>}
              {list?.copies.map((copy) => (
                <li key={copy.name}>
                  <button
                    type="button"
                    tabIndex={0}
                    className={styles.copy}
                    aria-pressed={copy.name === selected}
                    disabled={busy}
                    onClick={() => void showCopy(copy.name)}
                  >
                    <span>{when(copy)}</span>
                    <span className={styles.hint}>
                      {REASONS[copy.reason]}
                      {copy.damaged && ' · has a damaged file'}
                      {!copy.inMain && ' · second folder only'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <div className={styles.details}>
              {selected === null && (
                <p className={styles.hint}>Choose a backup to see what differs from now.</p>
              )}
              {selected !== null && !preview && !error && <p className={styles.hint}>Reading…</p>}
              {rows?.length === 0 && (
                <p className={styles.hint}>The dictionaries are the same as in this backup.</p>
              )}
              {rows && rows.length > 0 && (
                <ul className={styles.rows} aria-label="Differences">
                  {rows.map((row) => {
                    const label = getDictionaryDropdownLabel(row.dictionaryId);
                    return (
                      <li key={row.dictionaryId} className={styles.row}>
                        <span className={styles.rowText}>
                          <span>{label}</span>
                          <span className={styles.hint}>{describeRestore(row)}</span>
                        </span>
                        {row.inCopy && wouldChange(row) && (
                          <Button
                            aria-label={'Restore ' + label}
                            disabled={busy}
                            onClick={() =>
                              setAsked({
                                dictionaryId: row.dictionaryId,
                                summary: label + ': ' + describeRestore(row),
                              })
                            }
                          >
                            Restore
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          {error && (
            <div className={styles.error} role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {asked && selected && (
            <div className={styles.confirm} role="group" aria-label="Confirm restore">
              <span className={styles.rowText}>
                <span>{asked.summary}</span>
                <span className={styles.hint}>
                  A backup of today is made first. The undo history is cleared.
                </span>
              </span>
              <Button onClick={() => setAsked(null)} disabled={busy}>
                Keep today&apos;s
              </Button>
              <Button
                variant="primary"
                onClick={() => void restore(selected, asked)}
                disabled={busy}
              >
                Confirm restore
              </Button>
            </div>
          )}
        </div>

        <div className={styles.footer}>
          <Button
            disabled={busy || changing.length === 0}
            onClick={() =>
              setAsked({
                dictionaryId: null,
                summary:
                  'All dictionaries: ' +
                  (changing.length - removing) +
                  ' go back to this backup' +
                  (removing > 0 ? ', and ' + removing + ' created since are removed' : '') +
                  '.',
              })
            }
          >
            Restore all
          </Button>
          <DialogClose disabled={busy} render={<Button />}>
            Close
          </DialogClose>
        </div>
      </DialogPopup>
    </Dialog>
  );
};

export default BackupsDialog;
