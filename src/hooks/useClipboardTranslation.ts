import { useRef, useCallback } from 'react';
import type { RefObject } from 'react';
import toast from '../utils/toast';
import { logger } from '../utils/logger';

interface UseClipboardTranslationOptions {
  setInputText: (t: string) => void;
  isDictionaryReloading: boolean;
  originalTextRef: RefObject<HTMLElement | null>;
}

export interface UseClipboardTranslationResult {
  handleTranslateFromClipboard: () => Promise<void>;
}

export function useClipboardTranslation({
  setInputText,
  isDictionaryReloading,
  originalTextRef,
}: UseClipboardTranslationOptions): UseClipboardTranslationResult {
  const isClipboardBusy = useRef(false);

  const handleTranslateFromClipboard = useCallback(async () => {
    if (isClipboardBusy.current) {
      logger.log('Clipboard translation already in progress - ignoring duplicate call');
      return;
    }

    if (isDictionaryReloading) {
      toast.warning('Dictionary reload in progress. Please wait.', { duration: 3000 });
      logger.warn('Clipboard translation rejected: dictionary reload in progress');
      return;
    }

    isClipboardBusy.current = true;
    try {
      const rawText = await window.electronAPI.readClipboard();
      // Collapse 2+ consecutive line breaks into single line break
      const text = rawText.replace(/\n{2,}/g, '\n');

      setInputText(text);

      setTimeout(() => {
        if (originalTextRef.current) {
          originalTextRef.current.scrollTop = 0;
          originalTextRef.current.scrollLeft = 0;
        }
      }, 50);
    } catch (error) {
      logger.error('Failed to read clipboard:', error);
    } finally {
      setTimeout(() => {
        isClipboardBusy.current = false;
      }, 500);
    }
  }, [isDictionaryReloading, setInputText, originalTextRef]);

  return { handleTranslateFromClipboard };
}
