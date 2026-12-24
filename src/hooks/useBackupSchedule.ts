import { useEffect, useState } from 'react';
import { useDictionaryActions } from '../components/dictionary/DictionaryContext';
import { createBackupSchedule } from '../utils/dictionary/DictionaryBackups';

/** Runs the automatic backups (DictionaryBackups) for as long as the app is open. */
export function useBackupSchedule(): void {
  const { betweenWrites } = useDictionaryActions();
  const [schedule] = useState(() => createBackupSchedule(betweenWrites));
  useEffect(() => schedule.open(), [schedule]);
}
