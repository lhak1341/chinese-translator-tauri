import { useState, useCallback } from 'react';
import { useRowMenu, type RowMenu } from '@lhak/style/react';

/** The entry a context menu acts on. `dictionaryId` travels with it because the Rules tab's
 * Matches view mixes rows from many dictionaries — a table's selected dictionary is not the owner. */
export interface ContextMenuEntry {
  source: string;
  translation: string;
  dictionaryId: string;
}

/** A row's `onContextMenu`: names the entry the menu opens on. The kit trigger around the
 * rows opens the menu and stops the WebView's own, so the row needs no event. */
export type OpenEntryMenu = (source: string, translation: string, dictionaryId: string) => void;

interface UseContextMenuActions {
  onEdit: (entry: ContextMenuEntry) => void;
  onMove: (entry: ContextMenuEntry) => void;
  /** Reports its own failure: the menu closes on a rejection and says nothing. */
  onDelete: (entry: ContextMenuEntry) => Promise<void>;
}

/** Which entry the right-click menu is for, and its two-step delete. `EntryContextMenu` renders
 * the menu; Base UI owns its position, focus, keys and the outside click. */
export function useContextMenu({ onEdit, onMove, onDelete }: UseContextMenuActions) {
  const menu: RowMenu<ContextMenuEntry> = useRowMenu<ContextMenuEntry>();
  const { openOn, close } = menu;
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const handleContextMenu: OpenEntryMenu = useCallback(
    (source, translation, dictionaryId) => {
      setConfirmingDelete(false);
      openOn({ source, translation, dictionaryId });
    },
    [openOn]
  );

  const handleContextMenuEdit = useCallback((): void => {
    if (menu.row) onEdit(menu.row);
  }, [menu.row, onEdit]);

  const handleContextMenuMove = useCallback((): void => {
    if (menu.row) onMove(menu.row);
  }, [menu.row, onMove]);

  /** The Delete item keeps the menu open (`closeOnClick={false}`): the first click arms it,
   * the second deletes and closes. */
  const handleContextMenuDelete = useCallback(async (): Promise<void> => {
    const entry = menu.row;
    if (!entry) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    try {
      await onDelete(entry);
    } catch {
      // Reported by `onDelete`.
    }
    close();
  }, [menu.row, confirmingDelete, onDelete, close]);

  return {
    menu,
    confirmingDelete,
    handleContextMenu,
    handleContextMenuEdit,
    handleContextMenuMove,
    handleContextMenuDelete,
  };
}
