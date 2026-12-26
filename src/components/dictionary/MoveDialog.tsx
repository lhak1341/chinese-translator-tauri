import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useDictionary } from './DictionaryContext';
import { AlertTriangle, Loader } from 'lucide-react';
import { Dialog, DialogClose, DialogPopup } from '@lhak/style/react';
import styles from '../../styles/MoveDialog.module.css';
import { logger } from '../../utils/logger';
import { extractErrorMessage } from '../../utils/errorHelpers';
import { isSubmitEnter } from '../../utils/ui/SubmitEnter';
import { buildEntryMetadata, entryFields } from '../../utils/dictionary';
import { overwrittenByMove, planMove } from '../../utils/dictionary/DictionaryEdit';
import { useMoveTargetDictionaries } from '../../hooks/useMoveTargetDictionaries';
import { getMoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import { rememberMoveTarget } from '../../utils/dictionary/RecentMoveTargets';
import DictionaryPicker from './DictionaryPicker';
import type { DictionaryEntryMetadata } from '../../types/DictionaryTypes';
import { SEMANTIC_TYPE_LABELS } from '../../constants/SemanticTypes';
import type { SemanticType } from '../../constants/SemanticTypes';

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
  const pickerRef = useRef<HTMLInputElement>(null);

  const { moveEntries, dictionaries, loadDictionary } = useDictionary();
  const { availableDictionaries, sourceLabel: sourceDictionaryLabel } =
    useMoveTargetDictionaries(currentDictionary);
  const targetIds = useMemo(
    () => availableDictionaries.map(({ id }) => id),
    [availableDictionaries]
  );
  const moveFamily = getMoveFamily(currentDictionary);
  const selection = useMemo(
    () => entries.map((key) => ({ dictionaryId: currentDictionary, key })),
    [entries, currentDictionary]
  );

  const isSingle = entries.length === 1;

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

  // Every listed dictionary is loaded at startup; a target is absent only when it is unread or
  // was created since (dictionary/CLAUDE.md). Load such a target on selection so the overwrite
  // check below can see it and moveEntries doesn't reject it as "does not exist".
  const [isLoadingTarget, setIsLoadingTarget] = useState<boolean>(false);
  const targetLoaded = Boolean(selectedDictionary && dictionaries?.[selectedDictionary]);
  useEffect(() => {
    if (!selectedDictionary || targetLoaded) return;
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
    return (
      availableDictionaries.find((d) => d.id === selectedDictionary)?.label ?? selectedDictionary
    );
  }, [availableDictionaries, selectedDictionary]);

  const handleMove = useCallback(async (): Promise<void> => {
    if (!selectedDictionary || fullEntries.length === 0) return;

    setIsMoving(true);
    setError(null);

    try {
      await moveEntries(
        currentDictionary,
        selectedDictionary,
        fullEntries.map((e) => e.source),
        getSelectedLabel()
      );
      rememberMoveTarget(selectedDictionary);
      moved.current = true;
      setOpen(false);
    } catch (err) {
      logger.error('Move operation failed:', err);
      const message = extractErrorMessage(err) || 'Unknown error';
      setError(`Failed to move ${isSingle ? 'entry' : 'entries'}: ${message}`);
      setIsMoving(false);
    }
  }, [selectedDictionary, fullEntries, isSingle, moveEntries, currentDictionary, getSelectedLabel]);

  // Escape, outside press and Close are the kit dialog's; Enter in the picker's field submits.
  // On a focused button Enter is that button's click.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      if (!isSubmitEnter(e) || !(e.target instanceof HTMLInputElement)) return;
      if (selectedDictionary && !isMoving && !isLoadingTarget) {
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
        className={styles.modal}
        closeDisabled={isMoving}
        initialFocus={() => pickerRef.current ?? true}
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
            {availableDictionaries.length === 0 || !moveFamily ? (
              <div className={styles.emptyState}>
                No compatible dictionaries. Patterns move only between pattern dictionaries; phrases
                and proper nouns move between each other.
              </div>
            ) : (
              <DictionaryPicker
                inputId="move-target-dict"
                inputRef={pickerRef}
                targets={targetIds}
                family={moveFamily}
                selection={selection}
                value={selectedDictionary}
                onChange={setSelectedDictionary}
                disabled={isMoving}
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
