import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { DictionaryContextInterface, DictionaryData } from '../types/DictionaryTypes';
import { entryRefKey, type EntryRef } from '../utils/dictionary/DictionaryEdit';

export interface SelectionState {
  selectedCount: number;
  onBulkDelete: () => Promise<void>;
  isDeleting: boolean;
  showBulkDeleteConfirm: boolean;
  setShowBulkDeleteConfirm: (show: boolean) => void;
  onBulkMove?: () => void;
}

interface UseEntrySelectionDeps {
  /** Every row the view shows after its filters, which select-all selects. */
  entries: EntryRef[];
  dictionaries: Record<string, DictionaryData>;
  /** `onBulkMove` is `undefined` when false, and the parent then offers no Move. False for a
   * lookup table (`getMoveFamily`). */
  canBulkMove: boolean;
  withScrollPreservation: (asyncFn: () => Promise<void>) => Promise<void>;
  bulkDeleteEntries: DictionaryContextInterface['bulkDeleteEntries'];
  onSelectionChange?: (state: SelectionState) => void;
}

/** Keyed by `entryRefKey`. */
type Selection = Map<string, EntryRef>;

/** The Dictionary table's multi-select, bulk delete and bulk move. */
export function useEntrySelection({
  entries,
  dictionaries,
  canBulkMove,
  withScrollPreservation,
  bulkDeleteEntries,
  onSelectionChange,
}: UseEntrySelectionDeps) {
  const [selection, setSelection] = useState<Selection>(new Map());
  const selectionRef = useRef<Selection>(selection);
  selectionRef.current = selection;

  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [showBulkMoveDialog, setShowBulkMoveDialog] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const resetSelection = useCallback(() => {
    setSelection(new Map());
    setShowBulkDeleteConfirm(false);
    setShowBulkMoveDialog(false);
    setIsDeleting(false);
  }, []);

  // A selected entry can go without the selection hearing of it (context menu, undo, a new
  // source). Kept, it leaves the toolbar count too high and a bulk delete reports it as "not
  // found". An entry merely hidden by the search or a filter stays selected.
  useEffect(() => {
    setSelection((prev) => {
      if (prev.size === 0) return prev;
      const next: Selection = new Map();
      for (const [k, ref] of prev) {
        if (dictionaries[ref.dictionaryId]?.[ref.key] !== undefined) next.set(k, ref);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [dictionaries]);

  const isSelected = useCallback(
    (ref: EntryRef): boolean => selection.has(entryRefKey(ref)),
    [selection]
  );

  /** Every row shown is selected; one hidden by the search or a filter does not count. */
  const isAllSelected = useMemo(
    () => entries.length > 0 && entries.every(isSelected),
    [entries, isSelected]
  );

  const setSelected = useCallback(
    (ref: EntryRef, on: boolean): void => {
      void withScrollPreservation(async () => {
        setSelection((prev) => {
          const next = new Map(prev);
          if (on) next.set(entryRefKey(ref), ref);
          else next.delete(entryRefKey(ref));
          return next;
        });
      });
    },
    [withScrollPreservation]
  );

  const handleSelectAll = useCallback(
    (on: boolean): void => {
      void withScrollPreservation(async () => {
        setSelection(on ? new Map(entries.map((ref) => [entryRefKey(ref), ref])) : new Map());
      });
    },
    [entries, withScrollPreservation]
  );

  const handleBulkDelete = useCallback(async (): Promise<void> => {
    const current = selectionRef.current;
    if (current.size === 0) return;

    setIsDeleting(true);
    try {
      const { count } = await bulkDeleteEntries([...current.values()]);
      if (count > 0) {
        setSelection(new Map());
        setShowBulkDeleteConfirm(false);
      }
    } catch {
      // Already logged and toasted by `bulkDeleteEntries`; the selection stays for a retry.
    } finally {
      setIsDeleting(false);
    }
  }, [bulkDeleteEntries]);

  const handleBulkMove = useCallback((): void => {
    if (selectionRef.current.size === 0) return;
    setShowBulkMoveDialog(true);
  }, []);

  useEffect(() => {
    if (onSelectionChange) {
      onSelectionChange({
        selectedCount: selection.size,
        onBulkDelete: handleBulkDelete,
        isDeleting,
        showBulkDeleteConfirm,
        setShowBulkDeleteConfirm,
        onBulkMove: canBulkMove ? handleBulkMove : undefined,
      });
    }
  }, [
    canBulkMove,
    selection,
    isDeleting,
    showBulkDeleteConfirm,
    onSelectionChange,
    handleBulkDelete,
    handleBulkMove,
  ]);

  const selectedRefs = useMemo(() => [...selection.values()], [selection]);

  return {
    isSelected,
    isAllSelected,
    selectedRefs,
    selectedCount: selection.size,
    isDeleting,
    showBulkDeleteConfirm,
    setShowBulkDeleteConfirm,
    showBulkMoveDialog,
    setShowBulkMoveDialog,
    setSelected,
    handleSelectAll,
    handleBulkDelete,
    handleBulkMove,
    resetSelection,
  };
}
