import { useEffect, useState } from 'react';
import { useBookBindingSelector } from '../components/BookBindingContext';
import { useDictionaryActions } from '../components/dictionary/DictionaryContext';
import { createEngineIndexSync } from '../utils/dictionary/EngineIndexSync';
import {
  publishEngineIndexFailure,
  publishEngineIndexVersion,
} from '../utils/dictionary/EngineIndexVersion';
import { useActiveView } from './useActiveView';

/**
 * Feeds the native engine's index (`EngineIndexSync`): the saves from the Dictionary Store, and
 * the active list as the open book's binding implies it, which a toggle, an open and a close
 * change. While a book's answers are being applied the list is half the last book's, so the
 * one it ends with is waited for.
 */
export function useEngineIndex(): void {
  const { onSaved, betweenWrites, subscribeRenames } = useDictionaryActions();
  const [sync] = useState(() =>
    createEngineIndexSync({
      onSaved,
      onRename: subscribeRenames,
      betweenWrites,
      rebuild: (active, added) => window.electronAPI.rebuildEngineIndex(active, added),
      onBuilt: publishEngineIndexVersion,
      onFailed: publishEngineIndexFailure,
      recountAtLaunch: () => window.electronAPI.recountWordsAtLaunch(),
    })
  );
  const view = useActiveView();
  const isApplying = useBookBindingSelector((snapshot) => snapshot.isApplying);
  const active = view?.activeProperNouns;

  useEffect(() => sync.open(), [sync]);
  useEffect(() => {
    if (active && !isApplying) sync.setActive(active);
  }, [sync, active, isApplying]);
}
