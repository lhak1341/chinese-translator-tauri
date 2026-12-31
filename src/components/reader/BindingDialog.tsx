import React, { useState } from 'react';
import { AlertCircle, Check, Loader, X } from 'lucide-react';
import { Button, Radio, RadioGroup, Select } from '@lhak/style/react';
import type { BookBinding, ChapterPatternId } from '../../types/ReaderTypes';
import type { ChapterOverride } from '../../hooks/useChapters';
import {
  CHAPTER_PATTERN_LABELS,
  formatMedianGap,
  formatRegularity,
} from '../../utils/reader/ChapterPatternLabels';
import {
  fictionDisplayName,
  initialBindingDraft,
  type BindingChoice,
  type FictionSuggestion,
} from '../../utils/reader/FictionDictionarySuggestion';
import styles from '../../styles/Reader.module.css';

interface BindingDialogProps {
  bookTitle: string;
  fileName: string;
  fictionDictionaries: string[];
  /** From `useBindingOffer` (`ReaderBinding.tsx`'s `BookBindingDialog`): the one derivation the
   * header button and the banner read too, so the three cannot suggest different dictionaries. */
  suggestion: FictionSuggestion;
  currentBinding: BookBinding | null;
  /** The recorded dictionary that no longer exists, if the book's is the one. */
  missingDictionary: string | null;
  isApplying: boolean;
  error: string | null;
  /** The chapter-structure choice — its election stats are the numbers that make an
   * override informed. */
  chapterOverride: ChapterOverride;
  onBind: (fictionDictionary: string | null) => void;
  onCreateAndBind: (rawName: string) => void;
  onClose: () => void;
}

/**
 * The binding dialog: which fiction dictionary this book uses, and — since it is the one
 * moment the reader is already looking at this book's metadata — what its chapter
 * structure was elected to be.
 *
 * Three answers, all equally reachable: use an existing dictionary, create a new pair, or say
 * there is none. Until the book has an answer, the suggestion decides which is pre-selected.
 * Picking a different existing dictionary is not a fallback path — the fiction namespace has
 * author and franchise sets shared across several books, so for a third of the library it is the
 * *right* answer, and it is one dropdown away rather than behind a mode switch.
 */
const BindingDialog: React.FC<BindingDialogProps> = ({
  bookTitle,
  fileName,
  fictionDictionaries,
  suggestion,
  currentBinding,
  missingDictionary,
  isApplying,
  error,
  chapterOverride,
  onBind,
  onCreateAndBind,
  onClose,
}) => {
  const { candidates, activePattern, isOverridden, set: onSetOverride } = chapterOverride;
  // One decision, three pieces of state: `initialBindingDraft` says what it opens on.
  const [initial] = useState(() =>
    initialBindingDraft({
      binding: currentBinding,
      missing: missingDictionary,
      suggestion,
      fileName,
    })
  );
  const [choice, setChoice] = useState<BindingChoice>(initial.choice);
  const [selected, setSelected] = useState<string>(initial.selected);
  const [newName, setNewName] = useState<string>(initial.newName);

  const canSave =
    !isApplying &&
    ((choice === 'existing' && selected !== '') ||
      (choice === 'new' && newName.trim() !== '') ||
      choice === 'none');

  const save = (): void => {
    if (!canSave) return;
    if (choice === 'new') onCreateAndBind(newName);
    else onBind(choice === 'none' ? null : selected);
  };

  return (
    <div
      className={styles.bindingOverlay}
      role="dialog"
      aria-modal="true"
      aria-label="Dictionaries for this book"
    >
      <div className={styles.bindingDialog}>
        <div className={styles.bindingHeader}>
          <div>
            <div className={styles.bindingTitle}>Dictionaries for this book</div>
            <div className={styles.bindingSubtitle} title={fileName}>
              {bookTitle}
            </div>
          </div>
          <button onClick={onClose} className={styles.iconButton} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className={styles.bindingBody}>
          <div className={styles.bindingSection}>
            <div className={styles.bindingSectionTitle}>Fiction dictionary</div>
            <p className={styles.bindingHint}>
              {suggestion.dictionaryId ? (
                <>
                  Derived from the file name:{' '}
                  <span className={styles.bindingSuggestion}>
                    {fictionDisplayName(suggestion.dictionaryId)}
                  </span>
                  {suggestion.exists
                    ? ' — this one already exists.'
                    : ' — no dictionary by that name yet.'}{' '}
                  It is a guess, not a rule; an author or franchise set shared with other books is
                  just as likely to be the right answer.
                </>
              ) : (
                'Nothing could be derived from this file name — pick or create one below.'
              )}
            </p>

            <RadioGroup
              aria-label="Fiction dictionary"
              value={choice}
              onValueChange={(value: BindingChoice) => setChoice(value)}
            >
              <div className={styles.bindingOption}>
                <Radio value="existing" disabled={fictionDictionaries.length === 0}>
                  Use an existing dictionary
                </Radio>
                <select
                  aria-label="Existing dictionary"
                  value={selected}
                  disabled={fictionDictionaries.length === 0}
                  onChange={(event) => {
                    setSelected(event.target.value);
                    setChoice('existing');
                  }}
                >
                  {/* Falling back to the alphabetically first dictionary would let Save bind
                    something nobody chose. An empty value cannot be saved (see canSave). */}
                  {selected === '' && (
                    <option value="">
                      {fictionDictionaries.length === 0 ? 'None exist yet' : 'Choose one…'}
                    </option>
                  )}
                  {fictionDictionaries.map((id) => (
                    <option key={id} value={id}>
                      {fictionDisplayName(id)}
                    </option>
                  ))}
                </select>
              </div>

              <div className={styles.bindingOption}>
                <Radio value="new">Create a new pair</Radio>
                <input
                  type="text"
                  aria-label="New pair name"
                  value={newName}
                  placeholder="e.g. TapDo"
                  onChange={(event) => {
                    setNewName(event.target.value);
                    setChoice('new');
                  }}
                  className={styles.bindingInput}
                />
              </div>

              <div className={styles.bindingOption}>
                <Radio value="none">No fiction dictionary — remember this and stop asking</Radio>
              </div>
            </RadioGroup>
          </div>

          <div className={styles.bindingSection}>
            <div className={styles.bindingSectionTitle}>Chapter structure</div>
            <p className={styles.bindingHint}>
              {activePattern
                ? `Using ${CHAPTER_PATTERN_LABELS[activePattern]}${isOverridden ? ' (your choice)' : ' (elected)'}.`
                : 'No structure was elected for this book.'}
            </p>

            {candidates.length === 0 ? (
              <div className={styles.bindingEmpty}>No candidates were scored for this book.</div>
            ) : (
              <table className={styles.bindingTable}>
                <thead>
                  <tr>
                    <th>Pattern</th>
                    <th>Hits</th>
                    <th>Median gap</th>
                    <th>Regularity</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((candidate) => (
                    <tr
                      key={candidate.pattern}
                      className={
                        candidate.pattern === activePattern ? styles.bindingTableActive : undefined
                      }
                    >
                      <td>
                        {candidate.pattern === activePattern && (
                          <Check size={12} aria-hidden="true" />
                        )}{' '}
                        {CHAPTER_PATTERN_LABELS[candidate.pattern]}
                      </td>
                      <td>{candidate.hitCount.toLocaleString()}</td>
                      <td>{formatMedianGap(candidate)}</td>
                      <td>{formatRegularity(candidate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            <Select<ChapterPatternId | null>
              label="Override"
              value={isOverridden && activePattern ? activePattern : null}
              onValueChange={onSetOverride}
              items={[
                { value: null, label: 'Auto — trust the election' },
                ...candidates.map((candidate) => ({
                  value: candidate.pattern,
                  label: CHAPTER_PATTERN_LABELS[candidate.pattern],
                })),
              ]}
            />
          </div>
        </div>

        {error && (
          <div className={styles.error}>
            <AlertCircle size={14} />
            {error}
          </div>
        )}

        <div className={styles.bindingFooter}>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} disabled={!canSave}>
            {isApplying && <Loader size={13} className="animate-spin" />}
            Save
          </Button>
        </div>
      </div>
    </div>
  );
};

export default BindingDialog;
