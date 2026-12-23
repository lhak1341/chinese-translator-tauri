import React from 'react';
import {
  PlusCircle,
  AlertCircle,
  Pencil,
  Check,
  X,
  Bookmark,
  CircleArrowUp,
  CircleArrowDown,
  Layers,
  Trash2,
} from 'lucide-react';
import {
  bareNameOf,
  tierOf,
  isFictionProperNounsId,
  otherPairedTierId,
} from '../../utils/dictionary/DictionaryIdClassifier';
import {
  Checkbox,
  ContextMenu,
  ContextMenuPopup,
  ContextMenuTrigger,
  Dialog,
  DialogClose,
  DialogPopup,
  EmptyState,
  MenuItem,
} from '@lhak/style/react';
import { configurationDictionaryName } from '../../utils/dictionary/DictionaryLabels';
import styles from '../../styles/ConfigurationManager.module.css';
import ReaderEngineSetting from './ReaderEngineSetting';
import { useDictionaryConfigManagement, type PresetDialog } from './useDictionaryConfigManagement';

interface TierMenuProps {
  dictionaryId: string;
  /** Every dictionary id listed, to refuse a move onto a name the other tier already has. */
  existingIds: readonly string[];
  onMove: (dictionaryId: string) => void;
}

/** Right-click menu for a fiction or generic row: promote to generic, or demote to fiction.
 * Either moves the pair — proper nouns and its patterns half — under the same name. The kit
 * context menu opens it at the pointer and gives it arrow keys, typeahead and Escape. */
const TierMenu: React.FC<TierMenuProps> = ({ dictionaryId, existingIds, onMove }) => {
  const targetId = otherPairedTierId(dictionaryId);
  if (!targetId) return null;
  const promoting = isFictionProperNounsId(dictionaryId);
  const taken = existingIds.includes(targetId);
  const targetName = bareNameOf(targetId);

  return (
    <ContextMenuPopup aria-label="Dictionary actions">
      <MenuItem
        icon={promoting ? CircleArrowUp : CircleArrowDown}
        disabled={taken}
        title={
          taken
            ? `${targetName} already exists`
            : promoting
              ? `Move to Generic as ${targetName}, with its patterns. Books bound to it are unbound and keep it as a generic dictionary.`
              : `Move to Fiction as ${targetName}, with its patterns. Books can then bind to it.`
        }
        onClick={() => onMove(dictionaryId)}
      >
        {promoting ? 'Promote to Generic' : 'Demote to Fiction'}
      </MenuItem>
    </ContextMenuPopup>
  );
};

interface PresetNameDialogProps {
  dialog: PresetDialog | null;
  name: string;
  error: string | null;
  onNameChange: (name: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/** Names a new preset (saving the active dictionaries) or renames one. Kept mounted with an
 * `open` prop, so its exit plays (src/styles/CLAUDE.md "Modal Overlays"). */
const PresetNameDialog: React.FC<PresetNameDialogProps> = ({
  dialog,
  name,
  error,
  onNameChange,
  onSubmit,
  onClose,
}) => (
  <Dialog
    open={dialog !== null}
    onOpenChange={(next) => {
      if (!next) onClose();
    }}
  >
    <DialogPopup title={dialog?.mode === 'rename' ? 'Rename Preset' : 'Save Active as Preset'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <div className={styles.formGroup}>
          <label className={styles.formLabel} htmlFor="preset-name">
            Preset Name
          </label>
          <input
            id="preset-name"
            type="text"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            placeholder="e.g., Cultivation"
            className={styles.formInput}
            autoFocus
          />
          {dialog?.mode === 'save' && (
            <div className={styles.presetHint}>
              Saves the active Base and Generic dictionaries. Fiction stays with each book.
            </div>
          )}
        </div>
        {error && (
          <div className={styles.error}>
            <AlertCircle size={15} />
            {error}
          </div>
        )}
        <div className={styles.buttonContainer}>
          <DialogClose className={styles.modalCancelButton}>Cancel</DialogClose>
          <button
            type="submit"
            className={`primary ${styles.modalSubmitButton}`}
            disabled={!name.trim()}
          >
            {dialog?.mode === 'rename' ? 'Rename' : 'Save'}
          </button>
        </div>
      </form>
    </DialogPopup>
  </Dialog>
);

/**
 * ConfigurationManager Component
 *
 * Manages application configuration including:
 * - WebAssembly acceleration settings
 * - Active proper nouns dictionaries
 * - Creating new custom dictionaries
 *
 * @param isActive - whether its tab is showing (`TabbedInterface`). Hidden, it keeps the open
 * book's binding as it last showed it, and catches up on the first render once shown.
 * @returns Configuration management interface
 */
const ConfigurationManager: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const {
    activeDictionaries,
    isLoading,
    error,
    showNewDictionaryModal,
    openCreateModal,
    closeCreateModal,
    newDictionaryName,
    updateDraftName,
    renamingDictionaryId,
    renameValue,
    updateRenameValue,
    defaultQuickAddDictionary,
    isDefaultLockedByBook,
    categorizedDictionaries,
    handleToggleDictionary,
    handleCreateDictionary,
    handleStartRename,
    handleCancelRename,
    handleConfirmRename,
    handleSetDefaultQuickAdd,
    isFictionLockedByBook,
    isRowLocked,
    openBookTitle,
    availableDictionaries,
    handleMoveTier,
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
  } = useDictionaryConfigManagement(isActive);

  // Render a single dictionary row (minimal style, no card borders)
  const renderDictionaryRow = (dictionaryId: string) => {
    const isChecked = activeDictionaries.includes(dictionaryId);
    const isRenaming = renamingDictionaryId === dictionaryId;
    const canRename = dictionaryId !== 'properNouns';
    const isDefaultQuickAdd = defaultQuickAddDictionary === dictionaryId;
    const isNonRootProperNoun = tierOf(dictionaryId) !== 'root';
    // A fiction row reflects the open book's binding while one is open; it stays visible
    // and readable, it just isn't the place to change it. Generic and theme rows are
    // untouched by this.
    const isLocked = isRowLocked(dictionaryId);

    return (
      <ContextMenu key={dictionaryId} disabled={!otherPairedTierId(dictionaryId) || isRenaming}>
        <ContextMenuTrigger className={styles.dictionaryRow}>
          {isRenaming ? (
            // Rename mode
            <div className={styles.renameContainer}>
              <input
                type="text"
                value={renameValue}
                onChange={(e) => updateRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleConfirmRename();
                  if (e.key === 'Escape') handleCancelRename();
                }}
                autoFocus
                className={styles.renameInput}
              />
              <button
                onClick={handleConfirmRename}
                className={styles.confirmButton}
                title="Confirm rename"
              >
                <Check size={14} />
              </button>
              <button
                onClick={handleCancelRename}
                className={styles.cancelButton}
                title="Cancel rename"
              >
                <X size={14} />
              </button>
            </div>
          ) : (
            // Normal mode
            <>
              <label
                className={`${styles.dictionaryLabel} ${isChecked ? styles.dictionaryLabelActive : styles.dictionaryLabelInactive}`}
                style={{
                  color: isChecked ? 'var(--primary-color)' : 'var(--text-color)',
                  fontWeight: isChecked ? 500 : 'normal',
                }}
              >
                <Checkbox
                  checked={isChecked}
                  disabled={isLocked}
                  onCheckedChange={() => handleToggleDictionary(dictionaryId)}
                  title={
                    isLocked
                      ? `Set by the book open in the Reader${openBookTitle ? `: ${openBookTitle}` : ''}`
                      : undefined
                  }
                />
                {configurationDictionaryName(dictionaryId)}
              </label>
              {/* Bookmark icon for setting Cmd-5 default (only for active custom proper noun dictionaries) */}
              {isChecked && isNonRootProperNoun && (
                <button
                  onClick={() => handleSetDefaultQuickAdd(dictionaryId)}
                  disabled={isDefaultLockedByBook}
                  className={`${styles.bookmarkButton} ${isDefaultQuickAdd ? styles.bookmarkButtonDefault : styles.bookmarkButtonInactive}`}
                  title={
                    isDefaultLockedByBook
                      ? `Cmd-5 follows the open book${openBookTitle ? `: ${openBookTitle}` : ''}`
                      : isDefaultQuickAdd
                        ? 'Default Cmd-5 dictionary (click to unset)'
                        : 'Set as default Cmd-5 dictionary'
                  }
                >
                  <Bookmark size={14} fill={isDefaultQuickAdd ? 'var(--error-color)' : 'none'} />
                </button>
              )}
              {canRename && (
                <button
                  onClick={() => handleStartRename(dictionaryId)}
                  className={styles.renameButton}
                  title="Rename dictionary"
                >
                  <Pencil size={14} />
                </button>
              )}
            </>
          )}
        </ContextMenuTrigger>
        <TierMenu
          dictionaryId={dictionaryId}
          existingIds={availableDictionaries}
          onMove={handleMoveTier}
        />
      </ContextMenu>
    );
  };

  if (isLoading) {
    return <EmptyState loading title="Loading configuration…" />;
  }

  return (
    <div className={styles.container}>
      {/* Dictionaries Section */}
      <div className={styles.dictionariesSection}>
        <div className={styles.dictionariesHeader}>
          <div className={styles.headerLeft}>
            <h2 className={styles.dictionariesTitle}>Proper Nouns Dictionaries</h2>
            <span className={styles.dictionariesCount}>
              {activeDictionaries.length} active
              {defaultQuickAddDictionary && (
                <>
                  {' • Add defaults to '}
                  <span className={styles.quickAddDefault}>
                    {configurationDictionaryName(defaultQuickAddDictionary)}
                  </span>
                </>
              )}
            </span>
          </div>
          <button onClick={openCreateModal} className={`primary ${styles.newButton}`}>
            <PlusCircle size={14} />
            New
          </button>
        </div>

        {error && (
          <div className={styles.error}>
            <AlertCircle size={15} />
            {error}
          </div>
        )}

        {/* While a book is open, every change below is saved into it (Base and Generic) or is
            its binding (Fiction). */}
        {isFictionLockedByBook && (
          <div className={styles.savedFor}>
            Saved for{' '}
            <span className={styles.savedForTitle}>{openBookTitle ?? 'the open book'}</span>
            {' — changes here apply to this book only'}
          </div>
        )}

        <div className={styles.presetsBar}>
          <span className={styles.presetsLabel}>Presets</span>
          {presets.map((preset) => (
            <ContextMenu key={preset.name}>
              <ContextMenuTrigger className={styles.presetTrigger}>
                <button
                  type="button"
                  onClick={() => handleApplyPreset(preset.name)}
                  className={styles.presetButton}
                  title={`Turn on: ${preset.dictionaries.map(configurationDictionaryName).join(', ') || 'nothing'}. Right-click to rename or delete.`}
                >
                  <Layers size={13} />
                  {preset.name}
                </button>
              </ContextMenuTrigger>
              <ContextMenuPopup aria-label="Preset actions">
                <MenuItem icon={Pencil} onClick={() => openRenamePreset(preset.name)}>
                  Rename
                </MenuItem>
                <MenuItem icon={Trash2} onClick={() => handleDeletePreset(preset.name)}>
                  Delete
                </MenuItem>
              </ContextMenuPopup>
            </ContextMenu>
          ))}
          <button type="button" onClick={openSavePreset} className={styles.savePresetButton}>
            <PlusCircle size={13} />
            Save active as preset…
          </button>
        </div>

        {/* 2-Column Layout: Left 25% (Base + Generic stacked) | Right 75% (Fiction in 3 cols) */}
        <div className={styles.layoutContainer}>
          {/* Left Column: Base + Generic stacked (25% width) */}
          <div className={styles.leftColumn}>
            {/* Base Section */}
            <div className={styles.categorySection}>
              <div className={styles.categoryHeader}>Base</div>
              <div className={styles.dictionaryList}>
                {categorizedDictionaries.base.map((dictionaryId) =>
                  renderDictionaryRow(dictionaryId)
                )}
                {categorizedDictionaries.base.length === 0 && (
                  <div className={styles.noDictionaries}>No dictionaries</div>
                )}
              </div>
            </div>

            {/* Generic Section */}
            <div>
              <div className={styles.categoryHeader}>Generic</div>
              <div className={styles.dictionaryList}>
                {categorizedDictionaries.generic.map((dictionaryId) =>
                  renderDictionaryRow(dictionaryId)
                )}
                {categorizedDictionaries.generic.length === 0 && (
                  <div className={styles.noDictionaries}>No dictionaries</div>
                )}
              </div>
            </div>
          </div>

          {/* Right Column: Fiction in 3 columns (75% width, column-first ordering) */}
          <div className={styles.rightColumn}>
            <div className={styles.categoryHeader}>
              Fiction
              {isFictionLockedByBook && (
                <span className={styles.categoryNote}>
                  {openBookTitle ? `set by ${openBookTitle}` : 'set by the open book'}
                </span>
              )}
            </div>
            {categorizedDictionaries.fiction.length === 0 ? (
              <div className={styles.noDictionaries}>No dictionaries</div>
            ) : (
              <div className={styles.fictionColumns}>
                {/* Split fiction into 3 columns for A-Z column-first ordering */}
                {(() => {
                  const fiction = categorizedDictionaries.fiction;
                  const itemsPerColumn = Math.ceil(fiction.length / 3);
                  const col1 = fiction.slice(0, itemsPerColumn);
                  const col2 = fiction.slice(itemsPerColumn, itemsPerColumn * 2);
                  const col3 = fiction.slice(itemsPerColumn * 2);

                  return (
                    <>
                      <div className={styles.fictionColumn}>
                        {col1.map((dictionaryId) => renderDictionaryRow(dictionaryId))}
                      </div>
                      <div className={styles.fictionColumn}>
                        {col2.map((dictionaryId) => renderDictionaryRow(dictionaryId))}
                      </div>
                      <div className={styles.fictionColumn}>
                        {col3.map((dictionaryId) => renderDictionaryRow(dictionaryId))}
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        </div>
      </div>

      <ReaderEngineSetting />

      <PresetNameDialog
        dialog={presetDialog}
        name={presetName}
        error={presetError}
        onNameChange={updatePresetName}
        onSubmit={handleSubmitPreset}
        onClose={closePresetDialog}
      />

      {showNewDictionaryModal && (
        <div className={styles.modalOverlay}>
          <div className={styles.modalContainer}>
            <h3 className={styles.modalHeading}>Create New Dictionary</h3>
            <form onSubmit={handleCreateDictionary}>
              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Dictionary Name</label>
                <input
                  type="text"
                  value={newDictionaryName}
                  onChange={(e) => updateDraftName(e.target.value)}
                  placeholder="e.g., HarryPotter, JourneyToTheWest"
                  className={styles.formInput}
                />
              </div>
              <div className={styles.buttonContainer}>
                <button
                  type="button"
                  onClick={closeCreateModal}
                  className={styles.modalCancelButton}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={`primary ${styles.modalSubmitButton}`}
                  disabled={!newDictionaryName.trim()}
                  style={{
                    cursor: newDictionaryName.trim() ? 'pointer' : 'not-allowed',
                    opacity: newDictionaryName.trim() ? 1 : 0.6,
                  }}
                >
                  Create
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

// Memoized: every tab stays mounted, so without it each tab switch re-renders this tab too.
export default React.memo(ConfigurationManager);
