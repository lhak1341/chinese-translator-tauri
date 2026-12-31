import { memo, useState, useEffect, useRef, useCallback } from 'react';
import { useDictionary } from './dictionary/DictionaryContext';
import { registerDictionaryReload } from '../utils/dictionary';
import HotkeyHandler from './HotkeyHandler';
import TranslatorControls from './translator/TranslatorControls';
import TranslatorDisplayPanels from './translator/TranslatorDisplayPanels';
import AppReadinessOverlay from './AppReadinessOverlay';
import EngineIndexBanner from './EngineIndexBanner';
import { usePerformanceMonitoring } from '../hooks/usePerformanceMonitoring';
import styles from '../styles/Translator.module.css';
import { useDictionaryModals } from '../hooks/useDictionaryModals';
import { useSelectionMapper } from '../hooks/useSelectionMapper';
import { useCachePoisoningGuard } from '../hooks/useCachePoisoningGuard';
import { useClipboardTranslation } from '../hooks/useClipboardTranslation';
import { useForceReload } from '../hooks/useForceReload';
import { useNativeTranslation } from '../hooks/useNativeTranslation';

const SHARED_TEXT_STYLE = {
  padding: '1.5rem',
  backgroundColor: 'var(--background-color)',
  color: 'var(--lk-text)',
  border: '1px solid var(--lk-border)',
  borderRadius: '8px',
  fontSize: '1.25rem',
  outline: 'none',
  resize: 'none',
  margin: '0',
  textAlign: 'left',
  boxSizing: 'border-box',
  minHeight: 0,
};

const INPUT_TEXT_STYLE = {
  ...SHARED_TEXT_STYLE,
  fontFamily: 'var(--chinese-text-font, var(--lk-font-chinese))',
  fontSize: 'var(--chinese-text-size, var(--lk-chinese-size))',
  letterSpacing: 'var(--chinese-text-spacing, normal)',
  lineHeight: 'var(--chinese-text-line-height, var(--lk-reading-line-height))',
  flex: 1,
  overflowY: 'auto',
  whiteSpace: 'pre-wrap',
};

const OUTPUT_TEXT_STYLE = {
  ...SHARED_TEXT_STYLE,
  fontFamily: 'var(--full-translation-font, var(--lk-font-reading-serif))',
  fontSize: 'var(--full-translation-size, var(--lk-reading-size))',
  letterSpacing: 'var(--full-translation-spacing, normal)',
  fontWeight: 'var(--full-translation-weight, 400)',
  wordSpacing: 'var(--full-translation-word-spacing, normal)',
  lineHeight: 'var(--full-translation-line-height, var(--lk-reading-line-height))',
  flex: 2,
  overflowY: 'auto',
  whiteSpace: 'pre-wrap',
};

const CHARACTER_ONLY_TEXT_STYLE = {
  ...SHARED_TEXT_STYLE,
  fontFamily: 'var(--character-only-font, var(--lk-font-reading-serif))',
  fontSize: 'var(--character-only-size, var(--lk-reading-size))',
  letterSpacing: 'var(--character-only-spacing, normal)',
  fontWeight: 'var(--character-only-weight, 400)',
  wordSpacing: 'var(--character-only-word-spacing, normal)',
  lineHeight: 'var(--character-only-line-height, var(--lk-reading-line-height))',
  flex: '1 0 50%',
  minHeight: 0,
  overflowY: 'auto',
  whiteSpace: 'pre-wrap',
};

/**
 * The Translator tab: the pasted text, its three panels, the Adds and the dictionary reload.
 * What is translated, lit and selected is `useNativeTranslation`'s.
 */
const Translator = ({ isActive }) => {
  const { isLoading, loadError, reloadAllDictionaries } = useDictionary();
  const { avgTime, recordTranslation } = usePerformanceMonitoring();

  const [inputText, setInputText] = useState('');
  const originalTextRef = useRef(null);
  const translationTextRef = useRef(null);
  const characterOnlyTextRef = useRef(null);

  const native = useNativeTranslation({
    text: inputText,
    isActive,
    originalTextRef,
    translationTextRef,
    characterOnlyTextRef,
    onTranslated: recordTranslation,
  });

  const { handlers: quickAddHandlers, dialog: quickAddDialog } = useDictionaryModals({
    translatePreview: native.preview,
    whatWon: native.whatWon,
  });
  const { poisoning, dismiss: dismissCachePoisoning } = useCachePoisoningGuard();

  // An Add or Cmd-7 over a Full Translation selection starts from the Chinese it came from.
  useSelectionMapper(native.mapSelection);

  const { isReloading, reload: handleForceReload } = useForceReload(reloadAllDictionaries);

  const { translateAgain } = native;
  const setPastedText = useCallback(
    (text) => {
      translateAgain(text);
      setInputText(text);
    },
    [translateAgain]
  );
  const { handleTranslateFromClipboard } = useClipboardTranslation({
    setInputText: setPastedText,
    isDictionaryReloading: isReloading,
    originalTextRef,
  });

  useEffect(() => {
    registerDictionaryReload(handleForceReload);
    return () => registerDictionaryReload(null);
  }, [handleForceReload]);

  return (
    <div className={styles.container}>
      <HotkeyHandler
        handlers={{
          translateFromClipboard: handleTranslateFromClipboard,
          ...quickAddHandlers,
          reloadDictionary: handleForceReload,
        }}
        ownTab="translator"
      />

      {/* The engine's index needs no overlay: the text waits for it and then comes by itself. */}
      {!loadError && isLoading && <AppReadinessOverlay />}

      {/* It follows the Dictionary Store's last full load, so a good force reload clears it. */}
      {loadError && (
        <div className={styles.errorBanner} role="alert">
          <div className={styles.errorHeader}>
            <strong className={styles.errorTitle}>⚠️ Dictionary Load Failed</strong>
          </div>
          <div className={styles.errorMessage}>{loadError}</div>
          <div className={styles.errorActions}>
            <button onClick={() => window.location.reload()} className={styles.errorButton}>
              Reload App
            </button>
          </div>
        </div>
      )}

      {/* With no dictionary loaded at all, the banner above already says so. */}
      {!loadError && <EngineIndexBanner />}

      {poisoning !== null && (
        <div className={styles.criticalWarningBanner} role="alert">
          <div className={styles.errorHeader}>
            <strong className={styles.errorTitle}>🚨 Critical: Book Cache Error</strong>
          </div>
          <div className={styles.errorMessage}>
            An operation on the open book failed partway ({poisoning.count} event(s)). The book is
            still open, but if the Reader stops responding, reload the app.
          </div>
          <div className={styles.errorActions}>
            <button onClick={() => window.location.reload()} className={styles.errorButton}>
              Reload App
            </button>
            <button onClick={dismissCachePoisoning} className={styles.errorButtonSecondary}>
              Dismiss Warning
            </button>
          </div>
        </div>
      )}

      <TranslatorControls
        handleTranslateFromClipboard={handleTranslateFromClipboard}
        handleQuickAddProperNoun={() => quickAddHandlers.quickAddProperNoun()}
        handleForceReload={handleForceReload}
        isLoading={isLoading}
        isReloading={isReloading}
        onStop={native.isTranslating ? native.stop : undefined}
        avgTime={avgTime}
      />

      <TranslatorDisplayPanels
        view={native.view}
        inputTextStyle={INPUT_TEXT_STYLE}
        outputTextStyle={OUTPUT_TEXT_STYLE}
        characterOnlyTextStyle={CHARACTER_ONLY_TEXT_STYLE}
        originalTextRef={originalTextRef}
        translationTextRef={translationTextRef}
        characterOnlyTextRef={characterOnlyTextRef}
      />
      {quickAddDialog}
    </div>
  );
};

// Memoized: every tab stays mounted, so without it each tab switch re-renders this tab too.
export default memo(Translator);
