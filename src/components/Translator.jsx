import { memo, useState, useEffect, useRef, useMemo, useCallback } from 'react';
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

  // The view comes from the binding provider, so while a Reader book is open the Translator's
  // Adds file its fiction entries under that book's dictionary too.
  const { handlers: quickAddHandlers, dialog: quickAddDialog } = useDictionaryModals({
    translatePreview: native.preview,
    whatWon: native.whatWon,
  });
  const { poisoning, dismiss: dismissCachePoisoning } = useCachePoisoningGuard();

  // Cmd-1..7 over a Full Translation selection add the Chinese it came from.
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

  // Publish the reload so the Reader's Cmd/Ctrl+R triggers *this* action rather than a
  // second implementation of it — see DictionaryReloadRegistry for why it's a registry
  // and not a context.
  useEffect(() => {
    registerDictionaryReload(handleForceReload);
    return () => registerDictionaryReload(null);
  }, [handleForceReload]);

  // Memoized style definitions to prevent re-creation on every render
  const sharedTextStyle = useMemo(
    () => ({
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
    }),
    []
  );

  const inputTextStyle = useMemo(
    () => ({
      ...sharedTextStyle,
      fontFamily: 'var(--chinese-text-font, var(--lk-font-chinese))',
      fontSize: 'var(--chinese-text-size, var(--lk-chinese-size))',
      letterSpacing: 'var(--chinese-text-spacing, normal)',
      lineHeight: 'var(--chinese-text-line-height, var(--lk-reading-line-height))',
      flex: 1,
      overflowY: 'auto',
      whiteSpace: 'pre-wrap',
    }),
    [sharedTextStyle]
  );

  const outputTextStyle = useMemo(
    () => ({
      ...sharedTextStyle,
      fontFamily: 'var(--full-translation-font, var(--lk-font-reading-serif))',
      fontSize: 'var(--full-translation-size, var(--lk-reading-size))',
      letterSpacing: 'var(--full-translation-spacing, normal)',
      fontWeight: 'var(--full-translation-weight, 400)',
      wordSpacing: 'var(--full-translation-word-spacing, normal)',
      lineHeight: 'var(--full-translation-line-height, var(--lk-reading-line-height))',
      flex: 2,
      overflowY: 'auto',
      whiteSpace: 'pre-wrap',
    }),
    [sharedTextStyle]
  );

  const characterOnlyTextStyle = useMemo(
    () => ({
      ...sharedTextStyle,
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
    }),
    [sharedTextStyle]
  );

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
            still open, but the Reader may not work correctly until a restart.
          </div>
          <div className={styles.errorMessage}>
            <strong>Recommended action:</strong>{' '}
            {poisoning.recommendation ||
              'Save your work and restart the application to ensure data integrity.'}
          </div>
          <div className={styles.errorActions}>
            <button onClick={() => window.location.reload()} className={styles.errorButton}>
              Restart Application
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
        inputTextStyle={inputTextStyle}
        outputTextStyle={outputTextStyle}
        characterOnlyTextStyle={characterOnlyTextStyle}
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
