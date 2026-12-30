import { useEffect, useState } from 'react';
import { useDictionaryActions } from '../components/dictionary/DictionaryContext';
import { createBackupSchedule } from '../utils/dictionary/DictionaryBackups';

export function useBackupSchedule(): void {
  const { betweenWrites } = useDictionaryActions();
  const [schedule] = useState(() => createBackupSchedule(betweenWrites));
  useEffect(() => schedule.open(), [schedule]);
}
