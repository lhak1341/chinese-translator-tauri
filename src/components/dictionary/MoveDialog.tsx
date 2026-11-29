import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useDictionary } from './DictionaryContext';
import { AlertTriangle, Loader } from 'lucide-react';
import { Dialog, DialogClose, DialogPopup, Select } from '@lhak/style/react';
import styles from '../../styles/MoveDialog.module.css';
import { logger } from '../../utils/logger';
import { buildEntryMetadata, entryFields } from '../../utils/dictionary';
import { overwrittenByMove, planMove } from '../../utils/dictionary/DictionaryEdit';
import { useMoveTargetDictionaries } from '../../hooks/useMoveTargetDictionaries';
import type { DictionaryEntryMetadata } from '../../types/DictionaryTypes';
import { SEMANTIC_TYPE_LABELS } from '../../constants/SemanticTypes';
import type { SemanticType } from '../../constants/SemanticTypes';
// PROTOTYPE (wayfinder #57, branch prototype/dictionary-picker only)
import DictionaryPickerPrototype, {
  NEW_PREFIX,
  newTargetLabel,
  rememberTarget,
  usePickerVariant,
} from './prototype-picker/DictionaryPickerPrototype';
import protoStyles from '../../styles/DictionaryPickerPrototype.module.css';
import { getMoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';

/**
 * Full entry data with all metadata extracted from dictionary
 */
interface FullEntryData {
  source: string;
  translation: string;
  metadata?: DictionaryEntryMetadata;
}

export interface MoveDialogProps {
  entries: string[];
  currentDictionary: string;
  onClose: () => void;
  onSuccess?: () => void;
}

function hasMetadata(metadata: DictionaryEntryMetadata | undefined): boolean {
  if (!metadata) return false;
  return Boolean(
    metadata.allowAsPatternVariable === true ||
    metadata.semanticType ||
    (metadata.allowedVariableTypes && Object.keys(metadata.allowedVariableTypes).length > 0)
  );
}

const MoveDialog: React.FC<MoveDialogProps> = ({
  entries,
  currentDictionary,
  onClose,
  onSuccess,
}) => {
  const [selectedDictionary, setSelectedDictionary] = useState<string>('');
  const [isMoving, setIsMoving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  // Mounted means wanted: the parent mounts the dialog to open it and unmounts it in
  // `onClose`. Closing first sets `open` false so the kit dialog can play its exit, then
  // `onOpenChangeComplete` hands over to the parent (and `onSuccess` after a move).
  const [open, setOpen] = useState(true);
  const moved = useRef(false);
  const selectRef = useRef<HTMLButtonElement>(null);

  const { moveEntries, dictionaries, loadDictionary } = useDictionary();
  const { availableDictionaries, sourceLabel: sourceDictionaryLabel } =
    useMoveTargetDictionaries(currentDictionary);
  const targetItems = useMemo(
    () => availableDictionaries.map(({ id, label }) => ({ value: id, label })),
    [availableDictionaries]
  );

  const isSingle = entries.length === 1;
  // PROTOTYPE: the picker's view of the selection, and the plan a prototype "move" shows.
  const pickerVariant = usePickerVariant();
  const pickerSelection = useMemo(
    () => entries.map((source) => ({ id: currentDictionary, source })),
    [entries, currentDictionary]
  );
  const [planned, setPlanned] = useState<string | null>(null);

  // Full entry data (with metadata) for every entry being moved, read from current dictionary state.
  const fullEntries = useMemo<FullEntryData[]>(() => {
    const currentDict = dictionaries?.[currentDictionary];
    return entries.map((source) => {
      const value = currentDict?.[source];
      if (value === undefined) {
        logger.warn('Entry not found in dictionary:', source);
        return { source, translation: source };
      }
      const { translation, ...metadataFields } = entryFields(value);
      return { source, translation, metadata: buildEntryMetadata(metadataFields) };
    });
  }, [entries, dictionaries, currentDictionary]);

  // Targets are loaded lazily (fiction dicts are only in memory once opened). Load the chosen
  // target on selection so the overwrite check below can see it and moveEntries doesn't reject it
  // as "does not exist".
  const [isLoadingTarget, setIsLoadingTarget] = useState<boolean>(false);
  const targetLoaded = Boolean(selectedDictionary && dictionaries?.[selectedDictionary]);
  useEffect(() => {
    if (!selectedDictionary || targetLoaded || selectedDictionary.startsWith(NEW_PREFIX)) return;
    let cancelled = false;
    setIsLoadingTarget(true);
    loadDictionary(selectedDictionary)
      .catch((err: unknown) => logger.error('Failed to load move target:', err))
      .finally(() => {
        if (!cancelled) setIsLoadingTarget(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDictionary, targetLoaded, loadDictionary]);

  // What the move would overwrite, read from the move's own plan. A target that is not loaded
  // yet plans as invalid, which reads as nothing to warn about.
  const warning = useMemo<string | null>(() => {
    if (!dictionaries || !selectedDictionary) return null;

    const existing = overwrittenByMove(
      planMove(dictionaries, currentDictionary, selectedDictionary, entries)
    );
    if (existing.length === 0) return null;

    if (isSingle) {
      const existingTranslation = entryFields(existing[0].before).translation;
      return `Entry "${existing[0].key}" already exists in target dictionary with translation "${existingTranslation}". Moving will overwrite it.`;
    }
    return `${existing.length} ${existing.length === 1 ? 'entry' : 'entries'} already exist in target and will be overwritten.`;
  }, [selectedDictionary, dictionaries, currentDictionary, entries, isSingle]);

  const getSelectedLabel = useCallback((): string => {
    if (selectedDictionary.startsWith(NEW_PREFIX)) return newTargetLabel(selectedDictionary);
    return (
      availableDictionaries.find((d) => d.id === selectedDictionary)?.label ?? selectedDictionary
    );
  }, [availableDictionaries, selectedDictionary]);

  const handleMove = useCallback(async (): Promise<void> => {
    if (!selectedDictionary || fullEntries.length === 0) return;

    if (import.meta.env.DEV) {
      // PROTOTYPE: read-only. Show the plan, remember the target for "Recent", write nothing.
      rememberTarget(selectedDictionary);
      setPlanned(
        `Prototype: would move ${fullEntries.length} ${fullEntries.length === 1 ? 'entry' : 'entries'} from ${sourceDictionaryLabel} into ${getSelectedLabel()} (${selectedDictionary}). Nothing was written.`
      );
      return;
    }
    setIsMoving(true);
    setError(null);

    try {
      await moveEntries(
        currentDictionary,
        selectedDictionary,
        fullEntries.map((e) => e.source),
        getSelectedLabel()
      );
      moved.current = true;
      setOpen(false);
    } catch (err) {
      logger.error('Move operation failed:', err);
      const message = (err as Error)?.message || 'Unknown error';
      setError(`Failed to move ${isSingle ? 'entry' : 'entries'}: ${message}`);
      setIsMoving(false);
    }
  }, [
    selectedDictionary,
    fullEntries,
    isSingle,
    moveEntries,
    currentDictionary,
    getSelectedLabel,
    sourceDictionaryLabel,
  ]);

  // Escape, outside press and Close are the kit dialog's; Enter submits.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      if (e.key === 'Enter' && selectedDictionary && !isMoving && !isLoadingTarget) {
        e.preventDefault();
        handleMove();
      }
    },
    [selectedDictionary, isMoving, isLoadingTarget, handleMove]
  );

  const previewEntries = fullEntries.slice(0, 3);
  const hasMorePreview = fullEntries.length > 3;
  const title = isSingle ? 'Move Entry' : `Move ${fullEntries.length} Entries`;
  const buttonLabel = isSingle ? 'Move Entry' : `Move ${fullEntries.length} Entries`;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isMoving) setOpen(false);
      }}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return;
        onClose();
        if (moved.current) onSuccess?.();
      }}
    >
      <DialogPopup
        title={title}
        className={`${styles.modal} ${import.meta.env.DEV && pickerVariant === 'C' ? protoStyles.wide : ''}`}
        closeDisabled={isMoving}
        initialFocus={() =>
          selectRef.current ??
          (document.querySelector('[data-picker-focus]') as HTMLElement | null) ??
          true
        }
        onKeyDown={handleKeyDown}
      >
        {/* Entry context display */}
        <div className={styles.content}>
          {isSingle && fullEntries[0] && (
            <div className={styles.entryPreview}>
              <div className={styles.previewLabel}>Moving:</div>
              <div className={styles.previewText}>
                <span className={styles.previewSource}>"{fullEntries[0].source}"</span>
                <span className={styles.previewArrow}>→</span>
                <span className={styles.previewTranslation}>"{fullEntries[0].translation}"</span>
              </div>
              {hasMetadata(fullEntries[0].metadata) && (
                <div className={styles.previewMetadata}>
                  {fullEntries[0].metadata?.allowAsPatternVariable && (
                    <span className={styles.metadataTag}>Variable</span>
                  )}
                  {fullEntries[0].metadata?.semanticType && (
                    <span className={styles.metadataTag}>
                      {SEMANTIC_TYPE_LABELS[fullEntries[0].metadata.semanticType as SemanticType] ??
                        fullEntries[0].metadata.semanticType}
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {!isSingle && (
            <div className={styles.entryPreview}>
              <div className={styles.previewLabel}>Moving:</div>
              <div className={styles.previewList}>
                {previewEntries.map((e) => (
                  <div key={e.source} className={styles.previewListItem}>
                    <span className={styles.previewSource}>"{e.source}"</span>
                    <span className={styles.previewArrow}>→</span>
                    <span className={styles.previewTranslation}>"{e.translation}"</span>
                  </div>
                ))}
              </div>
              {hasMorePreview && (
                <div className={styles.previewMore}>
                  ...and {fullEntries.length - 3} more{' '}
                  {fullEntries.length - 3 === 1 ? 'entry' : 'entries'}
                </div>
              )}
            </div>
          )}

          {/* Source dictionary */}
          <div className={styles.formGroup}>
            <label className={styles.label}>From:</label>
            <div className={styles.readOnlyField}>{sourceDictionaryLabel}</div>
          </div>

          {/* Destination dictionary */}
          <div className={styles.formGroup}>
            <label htmlFor="move-target-dict" className={styles.label}>
              To:
            </label>
            {import.meta.env.DEV ? (
              <DictionaryPickerPrototype
                family={getMoveFamily(currentDictionary)}
                selection={pickerSelection}
                exclude={currentDictionary}
                value={selectedDictionary}
                onChange={(v) => {
                  setPlanned(null);
                  setSelectedDictionary(v);
                }}
              />
            ) : availableDictionaries.length === 0 ? (
              <div className={styles.emptyState}>
                No compatible dictionaries. Patterns move only between pattern dictionaries; phrases
                and proper nouns move between each other.
              </div>
            ) : (
              // The kit Select: a native <select>'s open list is drawn by macOS in the system
              // font, which no CSS reaches (style-kit issue 15).
              <Select
                id="move-target-dict"
                triggerRef={selectRef}
                items={targetItems}
                value={selectedDictionary || null}
                onValueChange={(value) => setSelectedDictionary(value ?? '')}
                placeholder="Choose destination dictionary..."
                disabled={isMoving}
                className={`${styles.select} ${error ? styles.selectWithError : ''}`}
              />
            )}
          </div>

          {/* Overwrite warning */}
          {warning && (
            <div className={styles.notification}>
              <div className={`${styles.notificationContent} ${styles.notificationWarning}`}>
                <AlertTriangle size={16} className={styles.notificationIcon} />
                <div className={styles.notificationText}>{warning}</div>
              </div>
            </div>
          )}

          {planned && (
            <div className={styles.notification}>
              <div className={`${styles.notificationContent} ${styles.notificationInfo}`}>
                <div className={styles.notificationText}>{planned}</div>
              </div>
            </div>
          )}

          {/* Error display */}
          {error && <div className={styles.error}>{error}</div>}
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <DialogClose disabled={isMoving} className={styles.cancelButton}>
            Cancel
          </DialogClose>
          <button
            onClick={handleMove}
            className={styles.moveButton}
            disabled={
              isMoving ||
              isLoadingTarget ||
              !selectedDictionary ||
              availableDictionaries.length === 0
            }
            title={!selectedDictionary ? 'Select a destination dictionary first' : undefined}
          >
            {isMoving ? (
              <>
                <Loader size={16} className="animate-spin" />
                <span>Moving...</span>
              </>
            ) : (
              buttonLabel
            )}
          </button>
        </div>
      </DialogPopup>
    </Dialog>
  );
};

export default MoveDialog;
