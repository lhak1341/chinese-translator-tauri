import React, { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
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
  Search,
  X,
  RotateCw,
  Layers,
} from 'lucide-react';
import { Select } from '@lhak/style/react';
import { dictionaryOptionLabel } from './DictionaryTypes';
import { useDictionary } from './DictionaryContext';
import EnhancedVirtualizedDictionaryTable from './EnhancedVirtualizedDictionaryTable';
import DictionaryEntry from './DictionaryEntry';
import HotkeyHandler from '../HotkeyHandler';
import type { DictionaryTypesCollection } from '../../types/ComponentTypes';
import styles from '../../styles/DictionaryManager.module.css';
import { logger } from '../../utils/logger';
import { findConflictingEntries, type DuplicateRow } from '../../utils/dictionary';
import { inDisplayOrder } from '../../utils/dictionary/DictionaryIdClassifier';
import { quickAddChoices } from '../../utils/dictionary/QuickAddTarget';
import { useActiveView } from '../../hooks/useActiveView';
import toast from '../../utils/toast';
import type { SelectionState } from '../../hooks/useEntrySelection';
import { useBookBinding } from '../BookBindingContext';
import { dictionaryTabNavigation } from '../../utils/dictionary/DictionaryTabNavigation';
import { createCrossDictionaryWorkspace } from './CrossDictionaryWorkspace';
import WorklistView from './WorklistView';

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
  } = useDictionary();
  const { loadQuickAddView } = useBookBinding();

  // Local state management for UI controls and feedback
  const [showAddEntry, setShowAddEntry] = useState<boolean>(false);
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
      },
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

  // Duplicate detection mode. The rows are derived from live dictionary state rather than
  // snapshotted, so an edit / move / delete made from the duplicate view shows up immediately
  // (a resolved conflict simply disappears) without reloading every dictionary from disk or
  // remounting the table — which is what used to lose the scroll position.
  const [showDuplicatesMode, setShowDuplicatesMode] = useState<boolean>(false);
  // A dictionary chosen while duplicates are shown (Cmd-1..6; the selector is disabled) leaves
  // the duplicate view for that dictionary, as the key does in the normal view. Decided during
  // render, not in an effect, so the duplicate view never renders against the new dictionary.
  const [dictionaryShown, setDictionaryShown] = useState(selectedDictionary);
  if (dictionaryShown !== selectedDictionary) {
    setDictionaryShown(selectedDictionary);
    if (showDuplicatesMode) setShowDuplicatesMode(false);
  }
  // A dictionary chosen another way (the selector) leaves the workspace too. An effect, not
  // the render-time block above: leaving publishes to the workspace's subscribers.
  useEffect(() => {
    workspace.leave();
  }, [workspace, selectedDictionary]);
  const duplicateRows = React.useMemo<DuplicateRow[]>(
    () => (showDuplicatesMode ? findConflictingEntries(_dictionaries) : []),
    [showDuplicatesMode, _dictionaries]
  );

  useEffect(() => {
    if (showDuplicatesMode && duplicateRows.length === 0) {
      toast.success('No duplicate entries found! All entries are unique across dictionaries.');
    }
  }, [showDuplicatesMode, duplicateRows.length]);

  // If the selected dictionary no longer exists (renamed), switch to the first one that does.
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
      setError(`Open folder error: ${(error as Error).message}`);
      logger.error('Error opening dictionary folder:', error);
    }
  };

  // Handle export all dictionaries
  const handleExportDictionaries = async (): Promise<void> => {
    try {
      setError(null);
      const result = await window.electronAPI.exportDictionaries();
      if (result.success) {
        toast.success(result.message ?? 'Export complete');
      } else {
        setError(`Export failed: ${result.error}`);
      }
    } catch (error) {
      setError(`Export error: ${(error as Error).message}`);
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
      toast.success(outcome.message ?? 'Import complete');
      if (outcome.status === 'reload-failed') {
        setError('Imported, but the dictionaries could not be reloaded. Use Reload Dictionary.');
      }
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

  const handleOpenWorkspace = useCallback((): void => {
    setError(null);
    setShowDuplicatesMode(false);
    workspace.open();
  }, [workspace]);

  // Enter duplicate mode. Every dictionary is already in memory (ADR-005), and the rows are
  // derived from it, so there is nothing to load.
  const handleFindDuplicates = useCallback((): void => {
    setError(null);
    setShowDuplicatesMode(true);
  }, []);

  // Handle exiting duplicate mode
  const handleExitDuplicateMode = (): void => {
    setShowDuplicatesMode(false);
    setError(null);
  };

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
      }}
      canUndo={canUndo}
      canRedo={canRedo}
      workspaceOpen={workspaceOpen}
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
            if (value !== null) setSelectedDictionary(value);
          }}
          disabled={isLoadingDictionary || showDuplicatesMode}
        />

        <label
          className={styles.filterLabel}
          title="Show all proper nouns dictionaries, including inactive ones"
          style={showDuplicatesMode ? { opacity: 0.5, pointerEvents: 'none' } : {}}
          aria-disabled={showDuplicatesMode}
        >
          <input
            type="checkbox"
            checked={showAllDictionaries}
            onChange={(e) => setShowAllDictionaries(e.target.checked)}
            className={`lk-checkbox ${styles.filterCheckbox}`}
            disabled={showDuplicatesMode}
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
            disabled={isLoadingDictionary || showDuplicatesMode || workspaceOpen}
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
              title="Work through duplicates across every dictionary (Cmd-7)"
            >
              <Layers size={15} />
              Workspace
            </button>
          )}

          {!showDuplicatesMode ? (
            <button
              onClick={() => handleFindDuplicates()}
              className={`primary ${styles.button}`}
              disabled={isLoadingDictionary || workspaceOpen}
              title="Find entries with same source but different translations across all dictionaries"
            >
              <Search size={15} />
              Find Duplicates
            </button>
          ) : (
            <button
              onClick={handleExitDuplicateMode}
              className={`secondary ${styles.button}`}
              title="Return to normal dictionary view"
            >
              <X size={15} />
              Exit Duplicate View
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

      {!showDuplicatesMode &&
        !workspaceOpen &&
        unreadDictionaryIds.includes(selectedDictionary) && (
          <div className={styles.error} role="alert">
            <AlertCircle size={15} />
            <span>
              Couldn&apos;t read {selectedDictionary}.json, so it shows no entries and edits to it
              are refused rather than saved over the file. Fix the file, then Reload.
            </span>
            <button
              type="button"
              className={`secondary ${styles.button}`}
              onClick={() => void loadDictionary(selectedDictionary)}
              tabIndex={0}
            >
              <RotateCw size={15} />
              Reload
            </button>
          </div>
        )}

      {showDuplicatesMode && duplicateRows.length > 0 && (
        <div className={styles.duplicateInfoBanner}>
          <Search size={16} />
          <span>
            Showing <strong>{duplicateRows.length}</strong> duplicate entries from{' '}
            <strong>{new Set(duplicateRows.map((r) => r.dictionaryId)).size}</strong> dictionaries
          </span>
        </div>
      )}

      {workspaceOpen ? (
        <WorklistView
          workspace={workspace}
          snapshot={workspaceSnapshot}
          isActive={isActive}
          searchRef={searchRef}
        />
      ) : (
        <div className={styles.tableContainer}>
          {/* Keyed by mode: switching modes remounts the table, which is what clears a selection
            spanning several dictionaries when the duplicate view closes. */}
          <EnhancedVirtualizedDictionaryTable
            key={showDuplicatesMode ? 'duplicates' : 'dictionary-table'}
            selectedDictionary={selectedDictionary}
            searchRef={searchRef}
            onSelectionChange={setSelectionState}
            isActive={isActive}
            showDuplicatesMode={showDuplicatesMode}
            duplicateRows={duplicateRows}
          />
        </div>
      )}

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
