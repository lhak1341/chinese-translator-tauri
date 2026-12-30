import { useCallback, useRef, useState } from 'react';
import { invalidateAppConfig, loadAppConfig } from '../utils/appConfig';
import { extractErrorMessage } from '../utils/errorHelpers';
import { logger } from '../utils/logger';
import toast from '../utils/toast';
import type { LoadOutcome } from '../utils/dictionary/DictionaryLoadClassifier';

export interface ForceReload {
  /** True from the call until everything has been read again. */
  isReloading: boolean;
  /** Stable while `reloadAllDictionaries` is. Never rejects: it reports its own failures. */
  reload: () => Promise<void>;
}

/**
 * Reload Dictionary (Cmd/Ctrl-R, and the Translator's button): every dictionary is read again from
 * disk, then `config.json`. The engine's index follows both by itself (`useEngineIndex`), and so
 * does the text of either tab.
 *
 * Dictionaries first, on purpose: a config read first could make a dictionary active that memory
 * does not hold yet.
 *
 * @param reloadAllDictionaries The provider's: it re-reads through the Dictionary Store, unread
 *   dictionaries included (ADR-055), and toasts a load that failed.
 */
export function useForceReload(
  reloadAllDictionaries: () => Promise<{ outcome: LoadOutcome }>
): ForceReload {
  const [isReloading, setIsReloading] = useState(false);
  // Read by the guard: a second key press can come before React has re-rendered.
  const isRunningRef = useRef(false);

  const reload = useCallback(async (): Promise<void> => {
    if (isRunningRef.current) {
      toast.warning('Dictionary reload already in progress');
      return;
    }
    isRunningRef.current = true;
    setIsReloading(true);
    try {
      const { outcome } = await reloadAllDictionaries();
      // No dictionary loaded: the provider's banner and toast say why.
      if (outcome.severity === 'critical') return;
      invalidateAppConfig();
      await loadAppConfig();
      toast.success('Dictionary reloaded successfully');
    } catch (error) {
      logger.error('Dictionary reload failed:', error);
      toast.error(`Dictionary reload failed: ${extractErrorMessage(error)}`);
    } finally {
      isRunningRef.current = false;
      setIsReloading(false);
    }
  }, [reloadAllDictionaries]);

  return { isReloading, reload };
}
