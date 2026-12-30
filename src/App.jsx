import { useEffect, useRef } from 'react';
import TabbedInterface from './components/TabbedInterface';
import { DictionaryProvider } from './components/dictionary/DictionaryContext';
import ErrorBoundary from './components/ErrorBoundary';
import { BookBindingProvider } from './components/BookBindingContext';
import { useBackupSchedule } from './hooks/useBackupSchedule';
import { useEngineIndex } from './hooks/useEngineIndex';
import { VisibleTabProvider } from './components/VisibleTabContext';
import { ToastProvider, useToast, setGlobalToast } from './components/ToastContext';
import { logger } from './utils/logger';
import { applyAppearanceToCssVars } from './utils/ui/AppearanceReducer';
import { loadAppearanceConfig } from './utils/appearanceConfig';

const TAB_FAILURE_DESCRIPTION =
  'A tab failed to display. Every tab shares this one error screen, so the whole ' +
  'application is down until it reloads.';

function App() {
  // Mounted-ref guards async work (loadAppearanceSettings) from applying
  // CSS variable changes after unmount during StrictMode dev double-mount.
  const isMountedRef = useRef(true);

  // Load and apply appearance settings on app start
  useEffect(() => {
    isMountedRef.current = true;

    const loadAppearanceSettings = async () => {
      try {
        const appearance = await loadAppearanceConfig();
        if (!isMountedRef.current) return;
        applyAppearanceToCssVars(appearance);
      } catch (error) {
        if (!isMountedRef.current) return;
        logger.error('Failed to load appearance settings:', error);
      }
    };

    void loadAppearanceSettings();

    return () => {
      isMountedRef.current = false;
    };
  }, []);

  return (
    <ToastProvider>
      <DictionaryProvider>
        <AppContent />
      </DictionaryProvider>
    </ToastProvider>
  );
}

// The native engine's index follows the saved dictionaries and the active list. Its own
// component, so what it subscribes to re-renders nothing else.
function EngineIndex() {
  useEngineIndex();
  return null;
}

// Inner component to register global toast API
function AppContent() {
  const toast = useToast();
  useBackupSchedule();

  useEffect(() => {
    setGlobalToast(toast);
  }, [toast]);

  return (
    <div style={{ height: '100vh', width: '100vw' }}>
      <VisibleTabProvider>
        <ErrorBoundary description={TAB_FAILURE_DESCRIPTION}>
          {/* The binding is the authority on the fiction slice of activeProperNouns for every
              tab, not just the Reader — so it lives above the tab container. */}
          <BookBindingProvider>
            <EngineIndex />
            <TabbedInterface />
          </BookBindingProvider>
        </ErrorBoundary>
      </VisibleTabProvider>
    </div>
  );
}

export default App;
