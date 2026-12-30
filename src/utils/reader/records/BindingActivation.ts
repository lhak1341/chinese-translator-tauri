import {
  isFictionProperNounsId,
  renameKind,
  type DictionaryRename,
} from '../../dictionary/DictionaryIdClassifier';
import type { QuickAddView } from '../../dictionary/QuickAddTarget';
import type { BookBinding, BookDictionarySet, BookRecord } from '../../../types/ReaderTypes';

/**
 * A book's answers as the config that names its dictionaries. The open book is **authoritative for
 * the fiction slice** of `activeProperNouns` through its binding; the rest of the list is its
 * **dictionary set**, applied on open and saved back into the book as it changes (GLOSSARY.md "Book
 * dictionary set"). Kept out of React so the rules are testable without an engine, a config file or
 * a mounted tab.
 */

/** What a book's record says it reads with; `null` for an answer the reader never gave. */
export type BookAnswers = Pick<BookRecord, 'binding' | 'dictionarySet'>;

/** What a book with no dictionary set saved reads with. */
export const DEFAULT_DICTIONARY_SET: BookDictionarySet = Object.freeze({
  activeProperNouns: Object.freeze(['properNouns']),
  defaultQuickAddDictionary: null,
});

/**
 * The dictionary set config holds now, for the open book. A fiction default is the binding's (Cmd-5
 * follows a bound book), not a choice the set records, so `previous`'s default stands then.
 */
export function dictionarySetFromConfig(
  current: BindingConfigFields,
  previous: BookDictionarySet
): BookDictionarySet {
  const defaultId = current.defaultQuickAddDictionary;
  return {
    activeProperNouns: current.activeProperNouns.filter((id) => !isFictionProperNounsId(id)),
    defaultQuickAddDictionary:
      defaultId && isFictionProperNounsId(defaultId)
        ? previous.defaultQuickAddDictionary
        : defaultId,
  };
}

/**
 * A book's answers after `renames`. A book binds only to fiction and a set never names it, so a
 * promotion answers the binding "none" and moves the dictionary into the set, and a demotion takes
 * it out of the set.
 *
 * `answers` itself when no rename names a dictionary in them, and each answer the same object when
 * it did not change: the callers read that as "nothing to save or publish".
 */
export function answersAfterRename(
  answers: BookAnswers,
  renames: readonly DictionaryRename[]
): BookAnswers {
  return renames.reduce<BookAnswers>(afterOneRename, answers);
}

function afterOneRename(answers: BookAnswers, [oldId, newId]: DictionaryRename): BookAnswers {
  const { binding, dictionarySet } = answers;
  const isBound = binding?.fictionDictionary === oldId;
  const isInSet =
    dictionarySet !== null &&
    (dictionarySet.activeProperNouns.includes(oldId) ||
      dictionarySet.defaultQuickAddDictionary === oldId);

  switch (renameKind(oldId, newId)) {
    case 'promote': {
      if (!isBound) return answers;
      const kept = dictionarySet ?? DEFAULT_DICTIONARY_SET;
      return {
        binding: { fictionDictionary: null },
        dictionarySet: kept.activeProperNouns.includes(newId)
          ? kept
          : { ...kept, activeProperNouns: [...kept.activeProperNouns, newId] },
      };
    }
    case 'demote':
      if (!isInSet) return answers;
      return { binding, dictionarySet: existingDictionarySet(dictionarySet, (id) => id !== oldId) };
    case 'rename':
      if (!isBound && !isInSet) return answers;
      return {
        binding: isBound ? { fictionDictionary: newId } : binding,
        dictionarySet: isInSet
          ? {
              activeProperNouns: dictionarySet.activeProperNouns.map((id) =>
                id === oldId ? newId : id
              ),
              defaultQuickAddDictionary:
                dictionarySet.defaultQuickAddDictionary === oldId
                  ? newId
                  : dictionarySet.defaultQuickAddDictionary,
            }
          : dictionarySet,
      };
  }
}

export function sameDictionarySet(a: BookDictionarySet, b: BookDictionarySet): boolean {
  return (
    a.defaultQuickAddDictionary === b.defaultQuickAddDictionary &&
    a.activeProperNouns.length === b.activeProperNouns.length &&
    a.activeProperNouns.every((id, index) => id === b.activeProperNouns[index])
  );
}

/**
 * On open a missing dictionary is skipped and the record left alone (GLOSSARY.md "Book dictionary
 * set").
 */
export function existingDictionarySet(
  set: BookDictionarySet,
  exists: (dictionaryId: string) => boolean
): BookDictionarySet {
  const defaultId = set.defaultQuickAddDictionary;
  return {
    activeProperNouns: set.activeProperNouns.filter(exists),
    defaultQuickAddDictionary: defaultId && exists(defaultId) ? defaultId : null,
  };
}

/**
 * Replaces the fiction slice rather than adding to it: a list left over from the previous book, or
 * from Configuration, would translate this book's proper nouns against another novel's names. With
 * the book's `dictionarySet` the non-fiction part is replaced too, for the same reason.
 */
export function activeProperNounsForBinding(
  current: readonly string[],
  bound: string | null,
  dictionarySet?: BookDictionarySet
): string[] {
  const kept = dictionarySet
    ? dictionarySet.activeProperNouns.filter((id) => !isFictionProperNounsId(id))
    : current.filter((id) => !isFictionProperNounsId(id));
  return bound ? [...kept, bound] : kept;
}

/**
 * The name dictionaries a book is read with, in order, from its answers alone.
 *
 * `answers` is a repaired record's (`validateBookRecord`). Rust reads `books.json` itself and
 * has its own copy (`active_names` in src-tauri/src/word_counts.rs); both are held to
 * src/test/fixtures/book-active-names.json.
 *
 * Whether a dictionary still exists is not asked: an id with no file adds no names. Opening a
 * book does ask, since it writes the list to config (`existingDictionarySet`, `dictionaryInUse`).
 */
export function activeProperNounsOfBook(answers: BookAnswers): string[] {
  return activeProperNounsForBinding(
    [],
    answers.binding?.fictionDictionary ?? null,
    answers.dictionarySet ?? DEFAULT_DICTIONARY_SET
  );
}

/**
 * The active list after the Configuration tab toggles `dictionaryId`. With a book open the toggle
 * starts from the list its binding implies: the saved one can still carry the previous book's
 * fiction dictionary, and the toggle would write that back into config. `openBook` is `null` when
 * no book is open.
 */
export function activeProperNounsAfterToggle(
  current: readonly string[],
  dictionaryId: string,
  openBook: { bound: string | null } | null
): string[] {
  const start = openBook ? activeProperNounsForBinding(current, openBook.bound) : [...current];
  return start.includes(dictionaryId)
    ? start.filter((id) => id !== dictionaryId)
    : [...start, dictionaryId];
}

/**
 * Binding a fiction dictionary points quick-add at it, so the reader need not change the default
 * per book. Binding none clears only a fiction default, which would now be inactive.
 */
export function quickAddTargetForBinding(
  bound: string | null,
  currentDefault: string | null
): string | null {
  if (bound) return bound;
  return currentDefault && isFictionProperNounsId(currentDefault) ? null : currentDefault;
}

/**
 * The fiction dictionary in use for the open book: the recorded answer, or none when its dictionary
 * no longer exists on disk (`missing`). Whatever files or reads "this book's names" decides from
 * this, never from `binding` itself.
 */
export function dictionaryInUse(
  binding: BookBinding | null,
  missing: string | null
): string | null {
  return missing ? null : (binding?.fictionDictionary ?? null);
}

/** Without `dictionarySet` the non-fiction part of the list stays as it is. */
export interface BindingEdit {
  bound: string | null;
  dictionarySet?: BookDictionarySet;
}

export interface BindingConfigFields {
  activeProperNouns: readonly string[];
  defaultQuickAddDictionary: string | null;
}

export interface BindingConfigChange {
  activeProperNouns: string[];
  defaultQuickAddDictionary: string | null;
  /** Either field differs from `current`'s. */
  changed: boolean;
}

/**
 * `activate` adds a dictionary when it is not there; `binding` then applies a book's answer. Leave
 * `binding` out when no book is open: only an open book is authoritative for the fiction slice.
 *
 * `changed` is measured against `current`, not against the list after `activate`. The quick-add
 * default is left alone; `bindingConfigChange` moves both.
 */
export function activeListChange(
  current: readonly string[],
  edit: { activate?: string; binding?: BindingEdit }
): { activeProperNouns: string[]; changed: boolean } {
  let activeProperNouns = [...current];
  if (edit.activate && !activeProperNouns.includes(edit.activate)) {
    activeProperNouns.push(edit.activate);
  }
  if (edit.binding) {
    activeProperNouns = activeProperNounsForBinding(
      activeProperNouns,
      edit.binding.bound,
      edit.binding.dictionarySet
    );
  }
  const changed =
    activeProperNouns.length !== current.length ||
    activeProperNouns.some((id, index) => id !== current[index]);
  return { activeProperNouns, changed };
}

/**
 * `activeListChange`, plus the quick-add default, which a binding points at the bound dictionary.
 */
export function bindingConfigChange(
  current: BindingConfigFields,
  edit: { activate?: string; binding?: BindingEdit }
): BindingConfigChange {
  const { activeProperNouns, changed: listChanged } = activeListChange(
    current.activeProperNouns,
    edit
  );
  const defaultQuickAddDictionary = edit.binding
    ? quickAddTargetForBinding(
        edit.binding.bound,
        edit.binding.dictionarySet
          ? edit.binding.dictionarySet.defaultQuickAddDictionary
          : current.defaultQuickAddDictionary
      )
    : current.defaultQuickAddDictionary;
  return {
    activeProperNouns,
    defaultQuickAddDictionary,
    changed: listChanged || defaultQuickAddDictionary !== current.defaultQuickAddDictionary,
  };
}

/** A binding only ever names a fiction dictionary, but it comes from a file, so check. */
function isBoundToFiction(bound: string | null): bound is string {
  return bound !== null && isFictionProperNounsId(bound);
}

/**
 * Config as the open book's binding implies it: the view every Add decides over (`quickAddTarget`).
 *
 * The fiction slice and a fiction default come only from the binding, never from config. Config's
 * own are what the binding wrote on open, and when that write fails (`BookBindingStore` carries on,
 * because a book that will not bind must still be readable) they still name the *previous* book's
 * dictionary: asking config would file this novel's names under the last novel. Everything
 * non-fiction is still config's.
 *
 * `openBook` holds the dictionary in use, and is `null` when no book is open: config is then the
 * view as it is.
 *
 * `config` is `null` when it failed to load. With a book open the view is then built from the
 * binding alone, which loses the non-fiction dictionaries.
 */
export function quickAddViewForBinding(
  config: QuickAddView,
  openBook: { bound: string | null } | null
): QuickAddView;
export function quickAddViewForBinding(
  config: QuickAddView | null,
  openBook: { bound: string | null } | null
): QuickAddView | null;
export function quickAddViewForBinding(
  config: QuickAddView | null,
  openBook: { bound: string | null } | null
): QuickAddView | null {
  if (!openBook) return config;
  const fiction = isBoundToFiction(openBook.bound) ? openBook.bound : null;
  return {
    defaultQuickAddDictionary: quickAddTargetForBinding(
      fiction,
      config?.defaultQuickAddDictionary ?? null
    ),
    activeProperNouns: activeProperNounsForBinding(config?.activeProperNouns ?? [], fiction),
  };
}

export interface ConfigurationBindingView extends QuickAddView {
  isDefaultLocked: boolean;
  /**
   * For the checkbox's disabled state and the toggle's refusal alike, so the two cannot disagree.
   */
  isRowLocked: (dictionaryId: string) => boolean;
}

/**
 * What the Configuration screen shows and locks. The two locks differ on purpose:
 *
 * - **A fiction row is locked while any book is open**, bound or not. An unbound book's answer
 *   is "no fiction dictionary", so its rows are not the place to add one.
 * - **The default is locked only for a book bound to fiction**, because Cmd-5 then follows the
 *   book, so a default written here would change nothing and be overwritten by the next bind.
 *   An unbound book leaves a generic default in force, which stays editable.
 */
export function configurationBindingView(
  config: QuickAddView,
  openBook: { bound: string | null } | null
): ConfigurationBindingView {
  return {
    ...quickAddViewForBinding(config, openBook),
    isDefaultLocked: openBook !== null && isBoundToFiction(openBook.bound),
    isRowLocked: openBook ? isFictionProperNounsId : () => false,
  };
}
