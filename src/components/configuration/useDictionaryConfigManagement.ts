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

/** The preset name dialog: saving the active dictionaries under a new name, or renaming one. */
type PresetDialog = { mode: 'save' } | { mode: 'rename'; name: string };

/**
 * All state, load/migration effect, and CRUD/rename/quick-add handlers for the
 * Configuration screen's proper-noun dictionary list. ConfigurationManager.tsx
 * keeps rendering only.
 *
 * An error has one of two homes. What refuses a typed name stays with its form (`createError`,
 * `renameError`, `presetError`) and leaves as the name is edited or the form closes. Everything
 * else, a half-done create or rename included, is `error`, the banner: each action clears it as
 * it starts and never as it succeeds, so a later success cannot hide an earlier failure.
 */
export function useDictionaryConfigManagement(isActive: boolean) {
  const { loadDictionary, dictionaryTypes, isLoading: dictionariesLoading } = useDictionary();
  // While a book is open it owns the fiction slice — see `BindingActivation` — and every
  // other row's change is saved into that book (GLOSSARY.md "Book dictionary set"). Generic
  // and theme dictionaries stay fully editable here either way.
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
  /** The banner. */
  const [error, setError] = useState<string | null>(null);
  const [showNewDictionaryModal, setShowNewDictionaryModal] = useState<boolean>(false);
  const [newDictionaryName, setNewDictionaryName] = useState<string>('');
  const [createError, setCreateError] = useState<string | null>(null);

  const [renamingDictionaryId, setRenamingDictionaryId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [renameError, setRenameError] = useState<string | null>(null);

  // A create or rename holds its form until it answers: a second submit would report the first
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
   * The rows this screen shows: every proper-nouns dictionary the Dictionary Store lists. The
   * store re-lists on each create and rename, so a dictionary made from the Reader's binding
   * dialog gets its row here without this hook keeping a list of its own (ADR-062).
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
   * What the checkboxes, the default and the locks render from.
   *
   * With a book open this is the binding, not the last thing saved to config — the two agree
   * on disk, but deriving it means a binding change made in the Reader is reflected here
   * immediately instead of waiting for the config subscription to catch up. The rule (what the
   * binding implies, what it locks) lives in `configurationBindingView`; this only feeds it.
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

  // Once the Dictionary Store has listed everything, give pre-existing dictionaries their
  // missing patterns half. Runs once — the migration loads dictionaries, which changes the
  // list this effect reads.
  const startedRef = useRef(false);
  useEffect(() => {
    if (dictionariesLoading || startedRef.current) return;
    startedRef.current = true;

    const loadConfiguration = async (): Promise<void> => {
      try {
        // Migration: pre-existing fiction and generic dictionaries get their missing patterns
        // half (ADR-027, ADR-048). Non-fatal — see `createMissingPatternHalves`.
        await createMissingPatternHalves(allDictionaries, { loadDictionary });
      } finally {
        setIsMigrating(false);
      }
    };

    loadConfiguration();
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
      // otherwise start from the list the first had not yet changed and overwrite it. The
      // `useAppConfig` carries the result back into `activeDictionaries`.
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

      // The binding context creates every kind: it queues the create behind any book apply,
      // and the Dictionary Store re-lists it, so the row appears without this hook. It also
      // activates the new dictionary (in config, not Rust); the config subscription (`useAppConfig`)
      // carries that into `activeDictionaries`. A `warning` means it exists but is not active.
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
    if (dictionaryId === 'properNouns') return; // Cannot rename default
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
      // binding context can reach. It moves the files and the Dictionary Store re-lists, so
      // the row follows them; Rust's config rewrite reaches the active list and the default
      // through the config subscription.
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

  /**
   * Promote a fiction dictionary to generic, or demote a generic one to fiction. The binding
   * context does the move (it reaches book records and the engine). The move can change the
   * active list and the Cmd-5 default in ways that depend on the open book; this screen picks
   * those up from the config subscription, and the Dictionary Store re-lists the row.
   */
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
      // Clicking the current default unsets it (toggle off). Decided against the saved
      // config, not this hook's mirror of it, which a book opening may have moved. The
      // config subscription carries the result back into `defaultQuickAddDictionary`.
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

  /** The active list as this screen shows it, from `current`: with a book open, the one its
   * binding implies, so a stale fiction entry is never added or saved (as for a toggle). */
  const shownActive = (current: readonly string[]): string[] =>
    isBookOpen ? activeProperNounsForBinding(current, boundFictionDictionary) : [...current];

  /** Add a preset's dictionaries to the active ones, turning nothing off. One that no longer
   * exists is skipped and logged; the preset keeps it. */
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

  const closePresetDialog = (): void => {
    setPresetDialog(null);
    setPresetError(null);
  };

  const updatePresetName = (name: string): void => {
    setPresetName(name);
    setPresetError(null);
  };

  /** Save the active non-fiction dictionaries as a new preset, or rename one. The name is
   * checked again under the config lock, against the presets as saved. */
  const handleSubmitPreset = async (): Promise<void> => {
    if (!presetDialog) return;
    const except = presetDialog.mode === 'rename' ? presetDialog.name : undefined;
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
      else closePresetDialog();
    } catch (err) {
      setPresetError(formatErrorMessage('Saving the preset', err));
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
    /** True while the Reader has a book open: fiction rows reflect its binding and cannot
     * be toggled here. */
    /** True while the Reader has a book open: fiction rows reflect its binding (see `isRowLocked`). */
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
    /** True while a create or rename runs: its form takes no edit, submit or cancel. */
    isNaming,
    renamingDictionaryId,
    renameValue,
    renameError,
    updateRenameValue,
    defaultQuickAddDictionary: view.defaultQuickAddDictionary,
    /** True while a book bound to fiction is open: Cmd-5 follows the book, so the default
     * shown is the book's and cannot be changed here. */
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
