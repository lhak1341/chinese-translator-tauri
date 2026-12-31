import { useState, useEffect, useMemo, useRef } from 'react';
import { extractErrorMessage, formatErrorMessage } from '../../utils/errorHelpers';
import { logger } from '../../utils/logger';
import {
  activeAfterPreset,
  presetNameProblem,
  withPresetDeleted,
  withPresetRenamed,
  withPresetSaved,
} from '../../utils/dictionary/DictionaryPresets';
import { transformAppConfig } from '../../utils/appConfig';
import { toProperNounsDictionaryId, dictionaryNameProblem } from '../../utils/dictionary';
import { createMissingPatternHalves } from '../../utils/dictionary/DictionaryPairs';
import {
  bareNameOf,
  inDisplayOrder,
  isProperNounsDict,
} from '../../utils/dictionary/DictionaryIdClassifier';
import { categorizeDictionaries } from '../../utils/dictionary/DictionaryListOrganizer';
import { useAppConfig } from '../../hooks/useAppConfig';
import { useDictionary } from '../dictionary/DictionaryContext';
import { useBookBindingActions, useBookBindingSelector } from '../BookBindingContext';
import { selectBoundFictionDictionary, selectIsBookOpen } from '../BookBindingStore';
import {
  activeProperNounsAfterToggle,
  activeProperNounsForBinding,
  configurationBindingView,
} from '../../utils/reader/records/BindingActivation';

type PresetDialog = { mode: 'save' } | { mode: 'rename'; name: string };

/**
 * An error has one of two homes. What refuses a typed name stays with its form (`createError`,
 * `renameError`, `presetError`) and leaves as the name is edited or the form closes. Everything
 * else, a half-done create or rename included, is `error`, the banner: each action clears it as
 * it starts and never as it succeeds, so a later success cannot hide an earlier failure.
 */
export function useDictionaryConfigManagement(isActive: boolean) {
  const { loadDictionary, dictionaryTypes, isLoading: dictionariesLoading } = useDictionary();
  // Hidden, the tab keeps the binding it last showed, so a publish (every reopen makes two) does
  // not re-render it out of sight; it reads the live one on its first render once shown (#111).
  // Nothing can act on its rows while hidden.
  const frozen = !isActive;
  const isBookOpen = useBookBindingSelector(selectIsBookOpen, { frozen });
  const boundFictionDictionary = useBookBindingSelector(selectBoundFictionDictionary, { frozen });
  const openBook = useBookBindingSelector((snapshot) => snapshot.openBook, { frozen });
  const isDictionarySetUnsaved = useBookBindingSelector(
    (snapshot) => snapshot.isDictionarySetUnsaved,
    { frozen }
  );
  const { createDictionary, renameDictionary, moveDictionaryTier } = useBookBindingActions();
  const { config, isLoading: configLoading } = useAppConfig();
  const activeDictionaries = config.engine.activeProperNouns;
  const savedDefaultQuickAddDictionary = config.ui.defaultQuickAddDictionary;
  const presets = config.ui.dictionaryPresets;
  const [isMigrating, setIsMigrating] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [showNewDictionaryModal, setShowNewDictionaryModal] = useState<boolean>(false);
  const [newDictionaryName, setNewDictionaryName] = useState<string>('');
  const [createError, setCreateError] = useState<string | null>(null);

  const [renamingDictionaryId, setRenamingDictionaryId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [renameError, setRenameError] = useState<string | null>(null);

  // A create, a rename or a preset's save holds its form until it answers: a second submit would report the first
  // one's own result as "already exists", and a form closed early leaves a refusal nowhere to
  // show. The ref is the guard (two Enters can come before a render), the state is for the screen.
  const namingRef = useRef(false);
  const [isNaming, setIsNaming] = useState<boolean>(false);
  const holdForm = (held: boolean): void => {
    namingRef.current = held;
    setIsNaming(held);
  };

  const [presetDialog, setPresetDialog] = useState<PresetDialog | null>(null);
  const [presetName, setPresetName] = useState<string>('');
  const [presetError, setPresetError] = useState<string | null>(null);

  /**
   * The Dictionary Store re-lists on each create and rename, so a dictionary made from the
   * Reader's binding dialog gets its row here without this hook keeping a list of its own
   * (ADR-062).
   */
  const allDictionaries = useMemo(
    () => inDisplayOrder(Object.keys(dictionaryTypes).filter(isProperNounsDict)),
    [dictionaryTypes]
  );

  const categorizedDictionaries = useMemo(
    () => categorizeDictionaries(allDictionaries),
    [allDictionaries]
  );

  /**
   * With a book open this is the binding, not the last thing saved to config: the two agree on
   * disk, but a binding change made in the Reader shows here immediately instead of waiting for
   * the config subscription to catch up.
   */
  const view = useMemo(
    () =>
      configurationBindingView(
        {
          activeProperNouns: activeDictionaries,
          defaultQuickAddDictionary: savedDefaultQuickAddDictionary,
        },
        isBookOpen ? { bound: boundFictionDictionary } : null
      ),
    [activeDictionaries, savedDefaultQuickAddDictionary, isBookOpen, boundFictionDictionary]
  );

  // Runs once: the migration loads dictionaries, which changes the list this effect reads.
  const startedRef = useRef(false);
  useEffect(() => {
    if (dictionariesLoading || startedRef.current) return;
    startedRef.current = true;

    const loadConfiguration = async (): Promise<void> => {
      try {
        await createMissingPatternHalves(allDictionaries, { loadDictionary });
      } finally {
        setIsMigrating(false);
      }
    };

    void loadConfiguration();
  }, [dictionariesLoading, allDictionaries, loadDictionary]);

  const openCreateModal = (): void => {
    setError(null);
    setShowNewDictionaryModal(true);
  };

  const endCreate = (): void => {
    setShowNewDictionaryModal(false);
    setNewDictionaryName('');
    setCreateError(null);
  };

  const closeCreateModal = (): void => {
    if (!namingRef.current) endCreate();
  };

  const updateDraftName = (name: string): void => {
    setNewDictionaryName(name);
    setCreateError(null);
  };

  const updateRenameValue = (value: string): void => {
    setRenameValue(value);
    setRenameError(null);
  };

  const handleToggleDictionary = async (dictionaryId: string): Promise<void> => {
    // The open book is the authority on its fiction dictionary. Refusing here rather than
    // disabling the input alone means a toggle can never write a fiction entry the Reader
    // would then silently overwrite on its next apply.
    if (view.isRowLocked(dictionaryId)) return;
    setError(null);
    try {
      // Decided against the config as it is when this write's turn comes, not against the
      // React state at click time: a second click before the first save resolved would
      // otherwise start from the list the first had not yet changed and overwrite it.
      await transformAppConfig((config) => {
        const activeProperNouns = activeProperNounsAfterToggle(
          config.engine.activeProperNouns,
          dictionaryId,
          isBookOpen ? { bound: boundFictionDictionary } : null
        );
        return {
          value: { ...config, engine: { ...config.engine, activeProperNouns } },
          result: undefined,
        };
      });
    } catch (err) {
      setError(formatErrorMessage('Configuration update', err));
    }
  };

  const handleCreateDictionary = async (): Promise<void> => {
    if (namingRef.current || !newDictionaryName.trim()) return;
    const problem = dictionaryNameProblem(newDictionaryName);
    if (problem) {
      setCreateError(problem);
      return;
    }

    setError(null);
    setCreateError(null);
    holdForm(true);
    try {
      const dictionaryId = toProperNounsDictionaryId(newDictionaryName);

      // Through the binding context, which queues the create behind any book apply.
      const result = await createDictionary(dictionaryId);

      if (result.success) {
        endCreate();
        if (result.warning) setError(result.warning);
      } else {
        setCreateError(extractErrorMessage(result.error));
      }
    } catch (err) {
      setCreateError(extractErrorMessage(err));
    } finally {
      holdForm(false);
    }
  };

  const handleStartRename = (dictionaryId: string): void => {
    if (dictionaryId === 'properNouns') return;
    if (namingRef.current) return;

    setError(null);
    setRenameError(null);
    const name = bareNameOf(dictionaryId);
    setRenamingDictionaryId(dictionaryId);
    setRenameValue(name);
  };

  const endRename = (): void => {
    setRenamingDictionaryId(null);
    setRenameValue('');
    setRenameError(null);
  };

  const handleCancelRename = (): void => {
    if (!namingRef.current) endRename();
  };

  const handleConfirmRename = async (): Promise<void> => {
    if (namingRef.current || !renamingDictionaryId || !renameValue.trim()) return;
    const problem = dictionaryNameProblem(renameValue);
    if (problem) {
      setRenameError(problem);
      return;
    }
    const newDictionaryId = toProperNounsDictionaryId(renameValue);
    if (newDictionaryId === renamingDictionaryId) {
      endRename();
      return;
    }

    setError(null);
    setRenameError(null);
    holdForm(true);
    try {
      // A fiction dictionary's name also lives in every book bound to it, which only the
      // binding context can reach.
      const result = await renameDictionary(renamingDictionaryId, newDictionaryId);

      // A fiction rename can fail after the files already moved (the book records could
      // not be updated), so the row follows the files, and the error goes to the banner.
      if (result.filesMoved) {
        endRename();
        if (!result.success) setError(formatErrorMessage('Dictionary rename', result.error));
      } else {
        setRenameError(extractErrorMessage(result.error));
      }
    } catch (err) {
      setRenameError(extractErrorMessage(err));
    } finally {
      holdForm(false);
    }
  };

  /** Through the binding context, which reaches the book records and the engine. */
  const handleMoveTier = async (dictionaryId: string): Promise<void> => {
    setError(null);
    try {
      const result = await moveDictionaryTier(dictionaryId);
      if (!result.success) throw new Error(result.error);
    } catch (err) {
      setError(formatErrorMessage('Dictionary move', err));
    }
  };

  const handleSetDefaultQuickAdd = async (dictionaryId: string): Promise<void> => {
    if (view.isDefaultLocked) return;
    setError(null);
    try {
      // Decided against the saved config, not this hook's mirror of it, which a book opening
      // may have moved.
      await transformAppConfig((current) => {
        const next = current.ui.defaultQuickAddDictionary === dictionaryId ? null : dictionaryId;
        return {
          value: { ...current, ui: { ...current.ui, defaultQuickAddDictionary: next } },
          result: undefined,
        };
      });
    } catch (err) {
      setError(formatErrorMessage('Default dictionary configuration', err));
    }
  };

  /** With a book open, the list its binding implies, so a stale fiction entry is never added
   * or saved. */
  const shownActive = (current: readonly string[]): string[] =>
    isBookOpen ? activeProperNounsForBinding(current, boundFictionDictionary) : [...current];

  const handleApplyPreset = async (name: string): Promise<void> => {
    setError(null);
    try {
      const skipped = await transformAppConfig((current) => {
        const preset = current.ui.dictionaryPresets.find((p) => p.name === name);
        if (!preset) return { value: current, result: [] as string[] };
        const outcome = activeAfterPreset(
          shownActive(current.engine.activeProperNouns),
          preset,
          (id) => allDictionaries.includes(id)
        );
        return {
          value: outcome.changed
            ? {
                ...current,
                engine: { ...current.engine, activeProperNouns: outcome.activeProperNouns },
              }
            : current,
          result: outcome.skipped,
        };
      });
      if (skipped.length > 0) {
        logger.info(`Preset "${name}" skipped dictionaries that no longer exist:`, skipped);
      }
    } catch (err) {
      setError(formatErrorMessage('Applying the preset', err));
    }
  };

  const openSavePreset = (): void => {
    setError(null);
    setPresetDialog({ mode: 'save' });
    setPresetName('');
    setPresetError(null);
  };

  const openRenamePreset = (name: string): void => {
    setError(null);
    setPresetDialog({ mode: 'rename', name });
    setPresetName(name);
    setPresetError(null);
  };

  const endPreset = (): void => {
    setPresetDialog(null);
    setPresetError(null);
  };

  const closePresetDialog = (): void => {
    if (!namingRef.current) endPreset();
  };

  const updatePresetName = (name: string): void => {
    setPresetName(name);
    setPresetError(null);
  };

  /** The name is checked again under the config lock, against the presets as saved. */
  const handleSubmitPreset = async (): Promise<void> => {
    if (namingRef.current || !presetDialog) return;
    const except = presetDialog.mode === 'rename' ? presetDialog.name : undefined;
    holdForm(true);
    try {
      const problem = await transformAppConfig((current) => {
        const saved = current.ui.dictionaryPresets;
        const refusal = presetNameProblem(saved, presetName, except);
        if (refusal) return { value: current, result: refusal };
        const next =
          presetDialog.mode === 'rename'
            ? withPresetRenamed(saved, presetDialog.name, presetName)
            : withPresetSaved(saved, presetName, shownActive(current.engine.activeProperNouns));
        return {
          value: { ...current, ui: { ...current.ui, dictionaryPresets: next } },
          result: null,
        };
      });
      if (problem) setPresetError(problem);
      else endPreset();
    } catch (err) {
      setPresetError(formatErrorMessage('Saving the preset', err));
    } finally {
      holdForm(false);
    }
  };

  const handleDeletePreset = async (name: string): Promise<void> => {
    setError(null);
    try {
      await transformAppConfig((current) => ({
        value: {
          ...current,
          ui: {
            ...current.ui,
            dictionaryPresets: withPresetDeleted(current.ui.dictionaryPresets, name),
          },
        },
        result: undefined,
      }));
    } catch (err) {
      setError(formatErrorMessage('Deleting the preset', err));
    }
  };

  return {
    availableDictionaries: allDictionaries,
    presets,
    presetDialog,
    presetName,
    presetError,
    handleApplyPreset,
    openSavePreset,
    openRenamePreset,
    closePresetDialog,
    updatePresetName,
    handleSubmitPreset,
    handleDeletePreset,
    activeDictionaries: view.activeProperNouns,
    isFictionLockedByBook: isBookOpen,
    /** The open book's dictionaries could not be applied, so a change here is not saved into it. */
    isDictionarySetUnsaved,
    isRowLocked: view.isRowLocked,
    openBookTitle: openBook?.title ?? null,
    isLoading: isMigrating || configLoading,
    error,
    showNewDictionaryModal,
    openCreateModal,
    closeCreateModal,
    newDictionaryName,
    updateDraftName,
    createError,
    isNaming,
    renamingDictionaryId,
    renameValue,
    renameError,
    updateRenameValue,
    defaultQuickAddDictionary: view.defaultQuickAddDictionary,
    isDefaultLockedByBook: view.isDefaultLocked,
    categorizedDictionaries,
    handleToggleDictionary,
    handleCreateDictionary,
    handleStartRename,
    handleCancelRename,
    handleConfirmRename,
    handleSetDefaultQuickAdd,
    handleMoveTier,
  };
}
