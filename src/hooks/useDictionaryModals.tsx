import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import DictionaryEntry from '../components/dictionary/DictionaryEntry';
import ModalErrorBoundary from '../components/ModalErrorBoundary';
import { useDictionaryActions } from '../components/dictionary/DictionaryContext';
import { useBookBindingActions } from '../components/BookBindingContext';
import {
  quickAddTarget,
  quickAddMissMessage,
  quickAddShortlist,
  type QuickAddKind,
  type QuickAddShortlist,
  type QuickAddView,
} from '../utils/dictionary/QuickAddTarget';
import { getEngineIndexVersion } from '../utils/dictionary/EngineIndexVersion';
import type { SelectedPlace } from '../utils/highlighting/SelectionMapping';
import { logger } from '../utils/logger';
import type { WhatWon } from '../utils/reader/ReaderEngine';
import toast from '../utils/toast';
import type { QuickAddAction } from '../utils/ui/HotkeyDispatchTable';
import type { SavedEntry } from '../types/DictionaryTypes';
import type { TranslatePreview } from './useFullTranslationPreview';

interface QuickAddModalState {
  isOpen: boolean;
  dictionaryId: string;
  source: string;
  /** Where `source` was selected, when that is known. */
  place?: SelectedPlace;
  view: QuickAddView | null;
  shortlist: QuickAddShortlist | null;
  /** New on every open, and the dialog's key: the form seeds once per mount, so an Add opened
   * over an open one needs a fresh form. */
  openId: number;
}

const CLOSED: QuickAddModalState = {
  isOpen: false,
  dictionaryId: 'properNouns',
  source: '',
  view: null,
  shortlist: null,
  openId: 0,
};

type OpenQuickAdd = (source?: string, place?: SelectedPlace) => Promise<void>;

export interface DictionaryModals {
  handlers: Record<QuickAddAction, OpenQuickAdd>;
  /** `null` while no Add is open. */
  dialog: React.ReactNode;
}

/** The session's last shortlist pick per kind, shared by every surface. */
const sharedShortlistMemory = new Map<QuickAddKind, string>();

export interface DictionaryModalsOptions {
  /** Defaults to the session's shared memory. */
  shortlistMemory?: Map<QuickAddKind, string>;
  /** What the form's "Full" line asks. Must be stable: another function asks again. */
  translatePreview: TranslatePreview;
  /** Asked after an Add from selected text is saved and the engine's index holds it; its answer
   * is shown. */
  whatWon: WhatWon;
}

/**
 * The quick-add dialog: its openers, keyed by Add action, and the dialog itself. See
 * GLOSSARY.md "Quick-add dialog".
 *
 * Every opener loads the view once and stores it with the target, so the form's dropdown
 * (`quickAddChoices`) reads the same view the target came from. The dictionaries are read from
 * the store as an opener runs, never while rendering, so a write does not re-render the Reader
 * (ADR-117 addendum).
 */
export function useDictionaryModals({
  shortlistMemory = sharedShortlistMemory,
  translatePreview,
  whatWon,
}: DictionaryModalsOptions): DictionaryModals {
  const { getDictionarySnapshot, betweenWrites } = useDictionaryActions();
  const { loadQuickAddView: loadView } = useBookBindingActions();
  const [modalState, setModalState] = useState<QuickAddModalState>(CLOSED);
  const shortlistRef = useRef<QuickAddShortlist | null>(null);
  const openCountRef = useRef(0);

  // All of the modal's state is set in one update, after the dictionary is resolved, so the
  // dialog never opens with the source set and the dictionary not (empty fields).
  const present = useCallback(
    (
      view: QuickAddView | null,
      dictionaryId: string,
      source: string,
      shortlist: QuickAddShortlist | null,
      place?: SelectedPlace
    ): void => {
      shortlistRef.current = shortlist;
      setModalState({
        isOpen: true,
        dictionaryId,
        source,
        place,
        view,
        shortlist,
        openId: ++openCountRef.current,
      });
    },
    []
  );

  const openQuickAdd = useCallback(
    async (dictionaryId: string, source = '', place?: SelectedPlace): Promise<void> => {
      present(await loadView(), dictionaryId, source, null, place);
    },
    [loadView, present]
  );

  const openQuickAddShortlist = useCallback(
    async (kind: QuickAddKind, source = '', place?: SelectedPlace): Promise<void> => {
      const view = await loadView();
      const { dictionaries } = getDictionarySnapshot();
      const shortlist = quickAddShortlist(kind, view, dictionaries);
      const remembered = shortlistMemory.get(kind);
      const dictionaryId =
        remembered !== undefined && shortlist.ids.includes(remembered)
          ? remembered
          : shortlist.ids[0];
      present(view, dictionaryId, source, shortlist, place);
    },
    [getDictionarySnapshot, loadView, present, shortlistMemory]
  );

  const openQuickAddCharacter = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAdd('characters', source, place),
    [openQuickAdd]
  );

  const openQuickAddPhrase = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAdd('phrases', source, place),
    [openQuickAdd]
  );

  const openQuickAddProperNoun = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAddShortlist('properNoun', source, place),
    [openQuickAddShortlist]
  );

  const openQuickAddPattern = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAddShortlist('structuralPattern', source, place),
    [openQuickAddShortlist]
  );

  const openQuickAddTarget = useCallback(
    async (kind: QuickAddKind, source = '', place?: SelectedPlace): Promise<void> => {
      const view = await loadView();
      const { dictionaries, unreadDictionaryIds } = getDictionarySnapshot();
      const target = quickAddTarget(kind, view, dictionaries, unreadDictionaryIds);
      if (target.kind === 'none') {
        toast.error(quickAddMissMessage(target));
        return;
      }
      present(view, target.dictionaryId, source, null, place);
    },
    [getDictionarySnapshot, loadView, present]
  );

  const openQuickAddCustomProperNoun = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAddTarget('properNoun', source, place),
    [openQuickAddTarget]
  );

  const openQuickAddCustomStructuralPattern = useCallback<OpenQuickAdd>(
    (source = '', place) => openQuickAddTarget('structuralPattern', source, place),
    [openQuickAddTarget]
  );

  /** Closes the Add opened as `openId`, and no Add opened over it since: a save can finish late. */
  const close = useCallback((openId: number): void => {
    if (openCountRef.current !== openId) return;
    shortlistRef.current = null;
    setModalState(CLOSED);
  }, []);

  const changeDictionary = useCallback(
    (dictionaryId: string): void => {
      const shortlist = shortlistRef.current;
      if (shortlist?.ids.includes(dictionaryId)) shortlistMemory.set(shortlist.kind, dictionaryId);
      setModalState((prev) => ({ ...prev, dictionaryId }));
    },
    [shortlistMemory]
  );

  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  /** Says what won when the entry just saved is not used where its text was selected. */
  const reportUnused = async (
    saved: SavedEntry,
    place: SelectedPlace,
    written: boolean
  ): Promise<void> => {
    const before = getEngineIndexVersion();
    try {
      // A turn of the store's queue comes once the index was rebuilt from this save.
      await betweenWrites(async () => {});
      // The rebuild failed: the engine cannot use what it does not hold. An entry that was stored
      // already starts no rebuild: the index has it, unless an earlier rebuild failed.
      if (written && getEngineIndexVersion() === before) return;
      const message = await whatWon(saved, place);
      if (message !== null && isMountedRef.current) toast.warning(message);
    } catch (error) {
      logger.error('Could not check whether the added entry is used:', error);
    }
  };

  const { place, openId } = modalState;
  const closeThis = (): void => close(openId);
  const dialog = modalState.isOpen ? (
    <ModalErrorBoundary key={openId} onClose={closeThis} title="❌ Failed to load Add">
      <DictionaryEntry
        onClose={closeThis}
        onSaved={place && ((saved, written) => void reportUnused(saved, place, written))}
        selectedDictionary={modalState.dictionaryId}
        quickAddView={modalState.view}
        shortlist={modalState.shortlist}
        onDictionaryChange={changeDictionary}
        initialSource={modalState.source}
        translatePreview={translatePreview}
      />
    </ModalErrorBoundary>
  ) : null;

  const handlers = useMemo<Record<QuickAddAction, OpenQuickAdd>>(
    () => ({
      quickAddCharacter: openQuickAddCharacter,
      quickAddPhrase: openQuickAddPhrase,
      quickAddProperNoun: openQuickAddProperNoun,
      quickAddPattern: openQuickAddPattern,
      quickAddCustomProperNoun: openQuickAddCustomProperNoun,
      quickAddCustomStructuralPattern: openQuickAddCustomStructuralPattern,
    }),
    [
      openQuickAddCharacter,
      openQuickAddPhrase,
      openQuickAddProperNoun,
      openQuickAddPattern,
      openQuickAddCustomProperNoun,
      openQuickAddCustomStructuralPattern,
    ]
  );

  return { handlers, dialog };
}
