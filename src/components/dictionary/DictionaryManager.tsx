import React, { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import {
  PlusCircle,
  Undo2,
  Redo2,
  Folder,
  AlertCircle,
  Loader,
  Download,
  Upload,
  Trash2,
  ArrowRightLeft,
  X,
  RotateCw,
  Layers,
  History,
} from 'lucide-react';
import { Select } from '@lhak/style/react';
import { dictionaryOptionLabel } from './DictionaryTypes';
import { useDictionary, useDictionaryActions } from './DictionaryContext';
import EnhancedVirtualizedDictionaryTable from './EnhancedVirtualizedDictionaryTable';
import DictionaryEntry from './DictionaryEntry';
import BackupsDialog from './BackupsDialog';
import HotkeyHandler from '../HotkeyHandler';
import type { DictionaryTypesCollection } from '../../types/ComponentTypes';
import styles from '../../styles/DictionaryManager.module.css';
import { logger } from '../../utils/logger';
import { inDisplayOrder, isValidDictionaryId } from '../../utils/dictionary/DictionaryIdClassifier';
import { unreadAdvice } from '../../utils/dictionary/DictionaryLoadClassifier';
import { quickAddChoices } from '../../utils/dictionary/QuickAddTarget';
import { useActiveView } from '../../hooks/useActiveView';
import { bookRecordsFile } from '../../utils/reader/records/BookRecordsBackend';
import toast from '../../utils/toast';
import type { SelectionState } from '../../hooks/useEntrySelection';
import { useBookBindingActions } from '../BookBindingContext';
import { dictionaryTabNavigation } from '../../utils/dictionary/DictionaryTabNavigation';
import { createCrossDictionaryWorkspace } from './CrossDictionaryWorkspace';
import WorkspaceView from './WorkspaceView';
import { describeMove, describeOperationError, type MoveKind } from './CommitFeedback';
import {
  intentionalMarksFile,
  markIntentional,
  unmarkIntentional,
} from '../../utils/dictionary/IntentionalMarksBackend';
import { extractErrorMessage } from '../../utils/errorHelpers';

/**
 * Props for DictionaryManager component
 */
interface DictionaryManagerProps {
  /** Optional ref for search input (for keyboard shortcut focus) */
  searchRef?: React.RefObject<HTMLInputElement>;
  /** Whether this tab is currently showing (passed to the table) */
  isActive?: boolean;
}

/**
 * DictionaryManager Component
 *
 * Main dictionary management interface with:
 * - Dictionary selection dropdown
 * - Undo/redo controls
 * - Add entry functionality
 * - Bulk operations (in enhanced mode)
 * - Export/import all dictionaries
 * - Show in Finder functionality
 * - Virtualized table display (standard or enhanced)
 *
 * @param props - Component props
 * @returns Dictionary management interface
 */
const DictionaryManager: React.FC<DictionaryManagerProps> = ({ searchRef, isActive }) => {
  // Get dictionary operations and state from context
  const {
    undo,
    redo,
    canUndo,
    canRedo,
    isLoading,
    dictionaries: _dictionaries,
    unreadDictionaryIds,
    dictionaryTypes,
    loadDictionary,
    importDictionaries,
    selectedDictionary,
    setSelectedDictionary,
    getDictionaries,
    subscribeDictionaries,
    subscribeRenames,
    commitEdit,
  } = useDictionary();
  const { betweenWrites } = useDictionaryActions();
  const { loadQuickAddView, createDictionary, keepReading } = useBookBindingActions();
  // The workspace is made once; the create and the "keep them" it calls are read at call time.
  const createDictionaryRef = useRef(createDictionary);
  createDictionaryRef.current = createDictionary;
  const keepReadingRef = useRef(keepReading);
  keepReadingRef.current = keepReading;

  // Local state management for UI controls and feedback
  const [showAddEntry, setShowAddEntry] = useState<boolean>(false);
  const [showBackups, setShowBackups] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingDictionary, setIsLoadingDictionary] = useState<boolean>(false);
  const [selectionState, setSelectionState] = useState<SelectionState | null>(null);

  // Filter state for showing all dictionaries
  const [showAllDictionaries, setShowAllDictionaries] = useState<boolean>(false);
  // What is active, as every Add sees it (`useActiveView`). `null` until config has first
  // loaded: the selector then lists every dictionary.
  const activeView = useActiveView();

  // The cross-dictionary workspace (Cmd-7): one per tab for the session, following the
  // Dictionary Store. While it is open it replaces the table.
  const [workspace] = useState(() =>
    createCrossDictionaryWorkspace({
      dictionaries: {
        getSnapshot: () => ({ dictionaries: getDictionaries() }),
        subscribe: subscribeDictionaries,
        onRename: subscribeRenames,
      },
      commit: commitEdit,
      marks: { file: intentionalMarksFile, mark: markIntentional, unmark: unmarkIntentional },
      // A gather's new target: created inactive and bound to no book (#70).
      createDictionary: (properNounsId) =>
        createDictionaryRef.current(properNounsId, { activate: false }),
      notify: (message) => toast.success(message),
      // Each dictionary's Reach is read from the book records; "keep them" writes them (#71).
      books: bookRecordsFile,
      keepReading: (dictionaryId, fingerprints) =>
        keepReadingRef.current(dictionaryId, fingerprints),
    })
  );
  useEffect(() => {
    workspace.attach();
    return () => workspace.detach();
  }, [workspace]);
  useEffect(() => {
    workspace.setActiveProperNouns(activeView?.activeProperNouns ?? null);
  }, [workspace, activeView]);
  const workspaceSnapshot = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const workspaceOpen = workspaceSnapshot.isOpen;

  // If the selected dictionary no longer exists (an import or a reload without it), switch to
  // the first one that does. A rename carries the selection along (`DictionaryContext`). Neither
  // is a choice, so neither leaves the workspace: only the selector and the Cmd digits do.
  useEffect(() => {
    const ids = Object.keys(dictionaryTypes);
    if (ids.length > 0 && !dictionaryTypes[selectedDictionary]) {
      setSelectedDictionary(ids[0]);
    }
  }, [dictionaryTypes, selectedDictionary, setSelectedDictionary]);

  // Handle undo operation with error handling
  const handleUndo = async (): Promise<void> => {
    try {
      setError(null);
      await undo();
    } catch (error) {
      setError('Failed to undo last change. Please try again.');
      logger.error('Undo error:', error);
    }
  };

  // Handle redo operation with error handling
  const handleRedo = async (): Promise<void> => {
    try {
      setError(null);
      await redo();
    } catch (error) {
      setError('Failed to redo change. Please try again.');
      logger.error('Redo error:', error);
    }
  };

  // Handle opening dictionary folder
  const handleOpenFolder = async (): Promise<void> => {
    try {
      setError(null);
      const result = await window.electronAPI.openDictionaryFolder();
      if (!result.success) {
        logger.error('Failed to open folder:', result.error);
        setError(`Open folder failed: ${result.error}`);
      }
    } catch (error) {
      setError(`Open folder error: ${extractErrorMessage(error)}`);
      logger.error('Error opening dictionary folder:', error);
    }
  };

  // Handle export all dictionaries. Between two saves, so the ZIP never holds half of an edit;
  // edits wait while the file dialog is open, as they do for an import.
  const handleExportDictionaries = async (): Promise<void> => {
    try {
      setError(null);
      const result = await betweenWrites(() => window.electronAPI.exportDictionaries());
      if (!result.success) setError(`Export failed: ${result.error}`);
      // A file was left out: the banner stays, where a toast would go.
      else if (result.error) setError(result.message ?? `Left out: ${result.error}`);
      else toast.success(result.message ?? 'Export complete');
    } catch (error) {
      setError(`Export error: ${extractErrorMessage(error)}`);
      logger.error('Error exporting dictionaries:', error);
    }
  };

  // Handle import all dictionaries. The store runs the whole thing as one operation (the file
  // dialog, the rewrite, then re-reading every dictionary, not only the selected one, or the
  // next edit to another would save its stale copy over the imported file), so this only shows
  // what happened.
  const handleImportDictionaries = async (): Promise<void> => {
    setError(null);
    setIsLoadingDictionary(true);
    try {
      const outcome = await importDictionaries();
      if (outcome.status === 'failed') {
        setError(`Import failed: ${outcome.error}`);
        return;
      }
      const problems: string[] = [];
      if (outcome.incomplete)
        problems.push(`${outcome.message ?? 'Some files were not imported'}.`);
      else toast.success(outcome.message ?? 'Import complete');
      if (outcome.status === 'reload-failed') {
        problems.push(
          'Imported, but the dictionaries could not be reloaded. Use Reload Dictionary.'
        );
      }
      if (problems.length > 0) setError(problems.join(' '));
    } finally {
      setIsLoadingDictionary(false);
    }
  };

  // Cmd-1..6: which dictionary a digit means, and when Cmd-6 has nowhere to go, is
  // `dictionaryTabNavigation`'s; this applies the answer, and a digit pressed in the workspace
  // leaves it for that dictionary, the one already selected included.
  const handleDictionaryTabHotkey = useCallback(
    async (key: string): Promise<void> => {
      const navigation = await dictionaryTabNavigation(key, {
        loadView: loadQuickAddView,
        dictionaries: _dictionaries,
        unreadDictionaryIds,
      });
      if (navigation?.kind === 'select') {
        workspace.leave();
        setSelectedDictionary(navigation.dictionaryId);
      } else if (navigation?.kind === 'refused') toast.error(navigation.message);
    },
    [setSelectedDictionary, _dictionaries, unreadDictionaryIds, loadQuickAddView, workspace]
  );

  // A consolidation (Enter or the card's button) or a gather (the button or Cmd+Enter): one
  // commit, and its outcome, or what it threw, as one toast.
  const runMove = useCallback(
    async (kind: MoveKind): Promise<void> => {
      try {
        const outcome = await (kind === 'consolidation'
          ? workspace.consolidate()
          : workspace.gather());
        if (!outcome) return;
        const feedback = describeMove(kind, outcome);
        toast[feedback.level](feedback.message);
      } catch (error) {
        const verb = kind === 'consolidation' ? 'consolidate' : 'gather';
        const feedback = describeOperationError(error, verb);
        if (feedback) toast[feedback.level](feedback.message);
      }
    },
    [workspace]
  );
  const handleConsolidate = useCallback(() => runMove('consolidation'), [runMove]);
  const handleGather = useCallback(() => runMove('gather'), [runMove]);

  // I or the card's button: marks the group intentional, or unmarks it. Outside undo.
  const handleToggleIntentional = useCallback(async (): Promise<void> => {
    try {
      await workspace.toggleIntentional();
    } catch (error) {
      toast.error(`Could not change the intentional mark: ${extractErrorMessage(error)}`);
    }
  }, [workspace]);

  const handleOpenWorkspace = useCallback((): void => {
    setError(null);
    workspace.open();
  }, [workspace]);

  // The dropdown lists what the Add form would offer (`quickAddChoices`, one rule for both),
  // always including the selected dictionary, so the selector never shows a different one
  // from the table. A view that could not be loaded shows everything: this is the tab a user
  // comes to when something is wrong.
  const filteredDictionaryTypes = React.useMemo((): DictionaryTypesCollection => {
    if (showAllDictionaries || activeView === null) return dictionaryTypes;
    const visible = quickAddChoices(activeView, Object.keys(dictionaryTypes), selectedDictionary);
    return Object.fromEntries(visible.map((id) => [id, dictionaryTypes[id]]));
  }, [dictionaryTypes, showAllDictionaries, activeView, selectedDictionary]);

  // The dictionary display order, on both the filtered and the "Show all" list.
  const sortedDictionaryEntries = React.useMemo(
    () =>
      inDisplayOrder(Object.keys(filteredDictionaryTypes)).map(
        (id) => [id, filteredDictionaryTypes[id]] as const
      ),
    [filteredDictionaryTypes]
  );

  const dictionaryItems = React.useMemo(
    () =>
      sortedDictionaryEntries.map(([id, { label }]) => ({
        value: id,
        label: dictionaryOptionLabel(id, label, unreadDictionaryIds),
      })),
    [sortedDictionaryEntries, unreadDictionaryIds]
  );

  // String-only lookup tables (characters/conversion/punctuation) have no move targets.
  // A child, not a `useHotkeyHandler` call here: the hook reads the visible tab, and a
  // context read in this component would re-render the whole Dictionary tab on every
  // tab switch, defeating its `memo`.
  const hotkeys = (
    <HotkeyHandler
      handlers={{
        undo: handleUndo,
        redo: handleRedo,
        dictionaryTabHotkey: handleDictionaryTabHotkey,
        openWorkspace: handleOpenWorkspace,
        previousMoveFamily: () => workspace.stepFamily(-1),
        nextMoveFamily: () => workspace.stepFamily(1),
        worklistNext: () => workspace.moveCursor(1),
        worklistPrevious: () => workspace.moveCursor(-1),
        worklistSkip: workspace.skip,
        worklistIntentional: () => void handleToggleIntentional(),
        // A focused button answers Enter itself (it clicks); only the card's own Enter is ours.
        worklistConsolidate: () => {
          if (document.activeElement instanceof HTMLButtonElement) return;
          void handleConsolidate();
        },
        toggleWorkspaceMode: workspace.toggleMode,
        basketNext: () => workspace.moveResultCursor(1),
        basketPrevious: () => workspace.moveResultCursor(-1),
        basketAddGroup: workspace.addCurrentGroup,
        basketAddFirstCopy: workspace.addCurrentFirstCopy,
        basketChooseTarget: () => workspace.setChoosingTarget(true),
        // A focused button answers Enter itself (it clicks).
        basketAcceptConflict: () => {
          if (document.activeElement instanceof HTMLButtonElement) return;
          workspace.acceptConflict();
        },
        basketGather: () => void handleGather(),
      }}
      canUndo={canUndo}
      canRedo={canRedo}
      workspaceOpen={workspaceOpen}
      workspaceMode={workspaceSnapshot.mode}
      ownTab="dictionary"
    />
  );

  // Show loading state while dictionaries are being loaded
  if (isLoading) {
    return (
      <div className={`${styles.container} ${styles.loadingContainer}`}>
        {hotkeys}
        <Loader size={20} className={`animate-spin ${styles.loadingSpinner}`} />
        <span className={styles.loadingText}>Loading dictionary...</span>
      </div>
    );
  }

  // Main component render
  return (
    <div className={styles.container}>
      {hotkeys}
      <div className={styles.header}>
        {/* The kit Select (@lhak/style): a native <select>'s open list is drawn by macOS in
            the system font, which no CSS reaches (user report, style-kit issue 15). */}
        <Select
          aria-label="Dictionary"
          className={styles.select}
          items={dictionaryItems}
          value={selectedDictionary}
          onValueChange={(value) => {
            if (value === null) return;
            // Choosing a dictionary leaves the workspace for it, as a Cmd digit does.
            workspace.leave();
            setSelectedDictionary(value);
          }}
          disabled={isLoadingDictionary}
        />

        <label
          className={styles.filterLabel}
          title="Show all proper nouns dictionaries, including inactive ones"
        >
          <input
            type="checkbox"
            checked={showAllDictionaries}
            onChange={(e) => setShowAllDictionaries(e.target.checked)}
            className={`lk-checkbox ${styles.filterCheckbox}`}
          />
          Show all
        </label>

        <div className={styles.controls}>
          <button
            onClick={handleUndo}
            className={styles.iconButton}
            disabled={!canUndo || isLoadingDictionary}
            title="Undo last change"
          >
            <Undo2 size={15} />
          </button>
          <button
            onClick={handleRedo}
            className={styles.iconButton}
            disabled={!canRedo || isLoadingDictionary}
            title="Redo last change"
          >
            <Redo2 size={15} />
          </button>

          <button
            onClick={() => setShowAddEntry(true)}
            className={`primary ${styles.button}`}
            disabled={isLoadingDictionary || workspaceOpen}
            title="Add new entry"
          >
            <PlusCircle size={15} />
            Add Entry
          </button>

          {workspaceOpen ? (
            <button
              onClick={() => workspace.leave()}
              className={`secondary ${styles.button}`}
              title="Back to the selected dictionary (Cmd-1..6 leave for that dictionary)"
            >
              <X size={15} />
              Exit Workspace
            </button>
          ) : (
            <button
              onClick={handleOpenWorkspace}
              className={`secondary ${styles.button}`}
              disabled={isLoadingDictionary}
              title="Work across every dictionary: duplicates and gathering (Cmd-7)"
            >
              <Layers size={15} />
              Workspace
            </button>
          )}

          {!workspaceOpen && selectionState && selectionState.selectedCount > 0 && (
            <>
              {selectionState.onBulkMove && (
                <button
                  onClick={selectionState.onBulkMove}
                  className={`secondary ${styles.button}`}
                  title={`Move ${selectionState.selectedCount} selected entries to another dictionary`}
                >
                  <ArrowRightLeft size={15} />
                  Move ({selectionState.selectedCount})
                </button>
              )}

              {selectionState.showBulkDeleteConfirm ? (
                <>
                  <button
                    onClick={() => selectionState.setShowBulkDeleteConfirm(false)}
                    className={`secondary ${styles.button}`}
                    disabled={selectionState.isDeleting}
                    title="Cancel deletion"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => void selectionState.onBulkDelete()}
                    className={`danger ${styles.button}`}
                    disabled={selectionState.isDeleting}
                    title={`Confirm delete ${selectionState.selectedCount} entries`}
                  >
                    {selectionState.isDeleting ? (
                      <Loader size={15} className="animate-spin" />
                    ) : (
                      <Trash2 size={15} />
                    )}
                    Yes, Delete {selectionState.selectedCount}
                  </button>
                </>
              ) : (
                <button
                  onClick={() => selectionState.setShowBulkDeleteConfirm(true)}
                  className={`danger ${styles.button}`}
                  disabled={selectionState.isDeleting}
                  title={`Delete ${selectionState.selectedCount} selected entries`}
                >
                  <Trash2 size={15} />
                  Delete ({selectionState.selectedCount})
                </button>
              )}
            </>
          )}

          <button
            onClick={handleExportDictionaries}
            className={`secondary ${styles.button}`}
            title="Export all dictionaries to ZIP file"
            disabled={isLoadingDictionary}
          >
            <Download size={15} />
            Export All
          </button>

          <button
            onClick={handleImportDictionaries}
            className={`secondary ${styles.button}`}
            title="Import dictionaries from ZIP file"
            disabled={isLoadingDictionary}
          >
            <Upload size={15} />
            Import All
          </button>

          <button
            onClick={() => setShowBackups(true)}
            className={`secondary ${styles.button}`}
            title="See the dated backups and restore from one"
            disabled={isLoadingDictionary}
          >
            <History size={15} />
            Backups
          </button>

          <button
            onClick={handleOpenFolder}
            className={`secondary ${styles.button}`}
            title="Show dictionaries folder in Finder"
          >
            <Folder size={15} />
            Show in Finder
          </button>
        </div>
      </div>

      {error && (
        <div className={styles.error} role="alert">
          <AlertCircle size={15} />
          {error}
        </div>
      )}

      {!workspaceOpen && unreadDictionaryIds.includes(selectedDictionary) && (
        <div className={styles.error} role="alert">
          <AlertCircle size={15} />
          <span>
            Couldn&apos;t read {selectedDictionary}.json, so it shows no entries and edits to it are
            refused rather than saved over the file. {unreadAdvice([selectedDictionary])}
          </span>
          {isValidDictionaryId(selectedDictionary) && (
            <button
              type="button"
              className={`secondary ${styles.button}`}
              onClick={() => void loadDictionary(selectedDictionary)}
              tabIndex={0}
            >
              <RotateCw size={15} />
              Reload
            </button>
          )}
        </div>
      )}

      {workspaceOpen ? (
        <WorkspaceView
          workspace={workspace}
          snapshot={workspaceSnapshot}
          isActive={isActive}
          searchRef={searchRef}
          onConsolidate={() => void handleConsolidate()}
          onToggleIntentional={() => void handleToggleIntentional()}
          onGather={() => void handleGather()}
        />
      ) : (
        <div className={styles.tableContainer}>
          <EnhancedVirtualizedDictionaryTable
            selectedDictionary={selectedDictionary}
            searchRef={searchRef}
            onSelectionChange={setSelectionState}
            isActive={isActive}
          />
        </div>
      )}

      {showBackups && <BackupsDialog onClose={() => setShowBackups(false)} />}

      {showAddEntry && (
        <DictionaryEntry
          onClose={() => setShowAddEntry(false)}
          selectedDictionary={selectedDictionary}
        />
      )}
    </div>
  );
};

// Memoized: every tab stays mounted, so without it each tab switch re-renders this tab too.
export default React.memo(DictionaryManager);
