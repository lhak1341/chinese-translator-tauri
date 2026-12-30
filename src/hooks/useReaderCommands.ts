import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { requestDictionaryReload } from '../utils/dictionary';
import { logger } from '../utils/logger';
import toast from '../utils/toast';
import { resolveQuickAddSource, type QuickAddSource } from '../utils/highlighting/SelectionMapping';
import { buildPaletteCommands } from '../utils/reader/PaletteCommands';
import type { PaletteCommand, ShelfNavigation } from '../utils/reader/PaletteCommands';
import type { ReaderActions } from '../utils/reader/ReaderActions';
import type { WhatWon } from '../utils/reader/ReaderEngine';
import { useDictionaryModals } from './useDictionaryModals';
import type { TranslatePreview } from './useFullTranslationPreview';
import type { HotkeyHandlerOptions } from './useHotkeyHandler';

const EMPTY_SOURCE: QuickAddSource = { kind: 'source', text: '' };

export interface UseReaderCommandsOptions {
  shelf: ShelfNavigation;
  currentFileName: string;
  goToChapter: (direction: -1 | 1) => void;
  /** Open the chapter outline with its search focused. */
  openOutline: () => void;
  pageBy: (direction: 1 | -1) => void;
  openBindingDialog: () => void;
  /** Open the book's Omissions dialog, seeded with the palette's source text. */
  openOmissions: (seed: string) => void;
  /** Must be stable until the index changes: another function makes an open Add form ask again. */
  translatePreview: TranslatePreview;
  whatWon: WhatWon;
}

export interface ReaderCommands {
  /** Buttons that mean an action call it from here. */
  actions: ReaderActions;
  paletteCommands: PaletteCommand[];
  hotkeyProps: HotkeyHandlerOptions;
  palette: { isOpen: boolean; close: () => void };
  /** `useDictionaryModals`' dialog, for the Reader to render. */
  quickAddDialog: ReactNode;
}

/**
 * GLOSSARY.md "Reader Commands". The palette's rows and the hotkeys are both built from one action
 * record, so a row and the key its hint names cannot run different code.
 */
export function useReaderCommands({
  shelf,
  currentFileName,
  goToChapter,
  openOutline,
  pageBy,
  openBindingDialog,
  openOmissions,
  translatePreview,
  whatWon,
}: UseReaderCommandsOptions): ReaderCommands {
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  /** What the palette's Add rows start from. Resolved as the palette opens, not when a row runs:
   * focusing the palette's search collapses the document selection. */
  const [paletteSource, setPaletteSource] = useState<QuickAddSource>(EMPTY_SOURCE);
  // A slow clipboard read from an earlier opening must not overwrite the latest one's answer.
  const paletteRequestRef = useRef(0);

  const { handlers: quickAddHandlers, dialog: quickAddDialog } = useDictionaryModals({
    translatePreview,
    whatWon,
  });

  const openPalette = useCallback((): void => {
    const request = ++paletteRequestRef.current;
    setPaletteSource(EMPTY_SOURCE);
    // The selection is read synchronously, before this returns and the search takes focus;
    // only the clipboard fallback resolves later.
    void resolveQuickAddSource().then((source) => {
      if (paletteRequestRef.current === request) setPaletteSource(source);
    });
    setIsPaletteOpen(true);
  }, []);
  const closePalette = useCallback((): void => setIsPaletteOpen(false), []);

  const actions = useMemo<ReaderActions>(
    () => ({
      openChapterOutline: openOutline,
      previousChapter: () => goToChapter(-1),
      nextChapter: () => goToChapter(1),
      bindDictionaries: openBindingDialog,
      reloadDictionary: () => {
        // The reload toasts its own failures (`useForceReload`).
        requestDictionaryReload().catch((cause: unknown) => {
          logger.error('Reader-triggered dictionary reload failed:', cause);
        });
      },
      ...quickAddHandlers,
      openCommandPalette: openPalette,
      pageDown: () => pageBy(1),
      pageUp: () => pageBy(-1),
    }),
    [goToChapter, openBindingDialog, openOutline, openPalette, pageBy, quickAddHandlers]
  );

  const hotkeyProps = useMemo<HotkeyHandlerOptions>(
    () => ({ handlers: actions, ownTab: 'reader' }),
    [actions]
  );

  const paletteCommands = useMemo(
    () =>
      buildPaletteCommands({
        books: shelf.books,
        currentFileName,
        actions,
        source: paletteSource,
        onRefused: (reason) => toast.error(reason),
        onSwitchBook: shelf.switchBook,
        onReopenWithEncoding: shelf.reopenWithEncoding,
        onEditOmissions: openOmissions,
      }),
    [actions, shelf, currentFileName, paletteSource, openOmissions]
  );

  return {
    actions,
    paletteCommands,
    hotkeyProps,
    palette: { isOpen: isPaletteOpen, close: closePalette },
    quickAddDialog,
  };
}
