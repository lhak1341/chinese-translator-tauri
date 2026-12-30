import {
  isFictionProperNounsId,
  renameKind,
  type DictionaryRename,
} from '../../dictionary/DictionaryIdClassifier';
import type { QuickAddView } from '../../dictionary/QuickAddTarget';
import type { BookBinding, BookDictionarySet, BookRecord } from '../../../types/ReaderTypes';

/**
 * Turning a book's binding into the config the engine initializes from.
 *
 * The open book is **authoritative for the fiction slice** of `activeProperNouns` through its
 * binding. The rest of the list (root, custom, generic and theme entries) is the book's
 * **dictionary set**: applied on open like the binding, but changed in the Configuration tab,
 * and saved back into the book as it changes (GLOSSARY.md "Book dictionary set"). Everything
 * here is the arithmetic, kept out of React so the rules are testable without an engine, a
 * config file, or a mounted tab.
 */

/** What a book's record says it reads with (GLOSSARY.md "Dictionary Binding", "Book dictionary
 * set"); `null` for one the reader never gave. */
export type BookAnswers = Pick<BookRecord, 'binding' | 'dictionarySet'>;

/** What a book with no dictionary set saved reads with: `properNouns` only, no default. */
export const DEFAULT_DICTIONARY_SET: BookDictionarySet = Object.freeze({
  activeProperNouns: Object.freeze(['properNouns']),
  defaultQuickAddDictionary: null,
});

/**
 * The dictionary set config holds now, for the open book: the non-fiction entries of the
 * active list in order, and the default when it is non-fiction. A fiction default is the
 * binding's (Cmd-5 follows a bound book), not a choice the set records, so `previous`'s
 * default stands then.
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
 * A book's answers after `renames`, for its record and for the open book in memory alike. A rename
 * keeps each answer under the new id. A book binds only to fiction and a set never names it, so a
 * promotion answers the binding "none" and moves the dictionary into the set, and a demotion takes
 * it out of the set.
 *
 * `answers` itself when no rename names a dictionary in them, and each answer the same object when
 * it did not change: both callers read that as "nothing to save or publish".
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

/** Whether two dictionary sets hold the same list, in the same order, and the same default. */
export function sameDictionarySet(a: BookDictionarySet, b: BookDictionarySet): boolean {
  return (
    a.defaultQuickAddDictionary === b.defaultQuickAddDictionary &&
    a.activeProperNouns.length === b.activeProperNouns.length &&
    a.activeProperNouns.every((id, index) => id === b.activeProperNouns[index])
  );
}

/** `set` without the dictionaries `exists` says are gone — what a book applies on open
 * (GLOSSARY.md "Book dictionary set": a missing one is skipped, the record left alone). */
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
 * The `activeProperNouns` list a book's binding implies: every non-fiction entry kept in
 * place, and the fiction slice replaced by exactly the bound dictionary — or by nothing,
 * which is what the remembered answer "no fiction dictionary" means.
 *
 * Replacing rather than adding is the point. A list left over from the previous book (or
 * from years of Configuration checkbox toggles) can carry several fiction dictionaries;
 * leaving those active would translate this book's proper nouns against another novel's
 * names, which is exactly the silent wrong-dictionary failure the binding exists to stop.
 */
export function activeProperNounsForBinding(
  current: readonly string[],
  bound: string | null,
  dictionarySet?: BookDictionarySet
): string[] {
  // With the book's dictionary set the non-fiction part is replaced too, for the same reason:
  // the list left over is the previous book's.
  const kept = dictionarySet
    ? dictionarySet.activeProperNouns.filter((id) => !isFictionProperNounsId(id))
    : current.filter((id) => !isFictionProperNounsId(id));
  return bound ? [...kept, bound] : kept;
}

/**
 * The name dictionaries a book is read with, in order, from its answers alone: its dictionary
 * set (the default one when none is saved), then its bound fiction dictionary.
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
 * The `activeProperNouns` list after the Configuration tab toggles `dictionaryId` on or off.
 *
 * With a book open the toggle starts from the list that book's binding implies, not the
 * saved one: a saved list can still carry the previous book's fiction dictionary, and
 * toggling a generic entry on top of it would write that dictionary back into config. With no
 * book open (`openBook` null) the saved list is the starting point as it stands.
 *
 * Only the list changes. A toggle never touches the quick-add default, which is why this is
 * not a `bindingConfigChange` edit — that one moves both fields together.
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
 * The default quick-add dictionary a binding implies.
 *
 * Binding a fiction dictionary points quick-add at it — that is the setting the reader
 * would otherwise have to remember to change per book. Binding *nothing* only clears a
 * default that pointed at some fiction dictionary (it would now be inactive, and
 * `quickAddTarget` would fall through to its tier order instead); a
 * generic or theme default is left alone (on an answer, the book's set supplies it).
 */
export function quickAddTargetForBinding(
  bound: string | null,
  currentDefault: string | null
): string | null {
  if (bound) return bound;
  return currentDefault && isFictionProperNounsId(currentDefault) ? null : currentDefault;
}

/**
 * The fiction dictionary in use for the open book: the recorded answer, unless its dictionary
 * no longer exists on disk (`missing`), in which case the book reads with none. What
 * anything filing or reading "this book's names" decides from — never `binding` itself.
 */
export function dictionaryInUse(
  binding: BookBinding | null,
  missing: string | null
): string | null {
  return missing ? null : (binding?.fictionDictionary ?? null);
}

/**
 * A book's answer as a config edit: `bound` for the fiction slice, and — on open and on an
 * answer, never on a tier move — `dictionarySet` for the rest of the list and the default.
 */
export interface BindingEdit {
  bound: string | null;
  dictionarySet?: BookDictionarySet;
}

/** The two config fields a binding writes. */
export interface BindingConfigFields {
  activeProperNouns: readonly string[];
  defaultQuickAddDictionary: string | null;
}

export interface BindingConfigChange {
  activeProperNouns: string[];
  defaultQuickAddDictionary: string | null;
  /** The active list differs from `current`'s: the engine's dictionary set changed. */
  activeChanged: boolean;
  /** Either field differs from `current`'s. A quick-add default that moved on its own is a
   * config write with no engine consequence — the engine never reads that key. */
  changed: boolean;
}

/**
 * The active list after `edit`, and whether it differs from `current` — the one place the
 * list's diff lives. Changes are measured against `current`, not against the list after
 * `activate`.
 *
 * `activate` adds a dictionary when it is not there (promoting a fiction dictionary
 * activates the generic it becomes, so its books keep its names; creating one activates it).
 * `binding` then applies a book's answer to the fiction slice; leave it out when no book is
 * open, since only an open book is authoritative for that slice.
 *
 * Only the list: an operation that must leave the quick-add default alone (creating a
 * dictionary) calls this rather than `bindingConfigChange`, which moves both.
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
 * The config a binding implies, from `current`, and what that changed — the "diff the active
 * list and the quick-add default" step, for an answer (`binding`) and for a tier move
 * (`activate`, then the binding if a book is open). The list half is `activeListChange`; this
 * adds the quick-add default, which a binding points at the bound dictionary.
 */
export function bindingConfigChange(
  current: BindingConfigFields,
  edit: { activate?: string; binding?: BindingEdit }
): BindingConfigChange {
  const { activeProperNouns, changed: activeChanged } = activeListChange(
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
    activeChanged,
    changed: activeChanged || defaultQuickAddDictionary !== current.defaultQuickAddDictionary,
  };
}

/** Whether `bound` names a fiction dictionary. A binding can only ever name one, but the
 * record is read off disk and repaired rather than trusted, so check rather than assume. */
function isBoundToFiction(bound: string | null): bound is string {
  return bound !== null && isFictionProperNounsId(bound);
}

/**
 * The quick-add view while a book is open: config as the open book's binding implies it —
 * the same arithmetic `BookBindingContext` writes into config on bind. Every Add in the app
 * decides over it while a book is open (the provider's `loadQuickAddView`); feed it to
 * `quickAddTarget` (utils/dictionary/QuickAddTarget.ts).
 *
 * The fiction slice and a fiction default come only from the binding, never from config.
 * The fiction slice of config is a value the binding itself wrote on open, and when that
 * write fails (`BookBindingContext` logs it and carries on, because a book that will not
 * bind must still be readable) config still names the *previous* book's dictionary. Asking
 * it would file this novel's names under the last novel — the silent wrong-dictionary
 * failure the binding exists to stop. What config does still own is everything
 * non-fiction: the active root, custom and generic dictionaries (the Add dropdown offers
 * them) and a non-fiction default (`properNouns`, or a theme like
 * `properNouns-_Cultivation`) — a standing Configuration choice right for any book.
 *
 * `openBook` is the open book's dictionary in use (`null` when no book is open). With no book
 * open config is the view as it is, so this is the one place that decides whether the
 * binding applies: the provider's loader, the Configuration screen and the Dictionary tab's
 * selector all read it.
 *
 * `config` may be `null` (it failed to load): with a book open the view is then built from
 * the binding alone, which loses the non-fiction dictionaries — so callers read config for a
 * bound book too. With no book open it stays `null`.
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

/**
 * What the Configuration screen shows and locks, given the saved config and whether a book
 * is open (`openBook`, in the shape `activeProperNounsAfterToggle` takes; `null` when none).
 *
 * With no book open the saved config is the view and nothing is locked. With one open the
 * binding is the authority for the fiction slice, and `bound` is read as `quickAddViewForBinding`
 * reads it: a value that does not name a fiction dictionary means none. Two locks follow, and
 * they differ on purpose:
 *
 * - **A fiction row is locked while any book is open**, bound or not. An unbound book's answer
 *   is "no fiction dictionary", so its rows are not the place to add one.
 * - **The default is locked only for a book bound to fiction**, because Cmd-5 then follows the
 *   book, so a default written here would change nothing and be overwritten by the next bind.
 *   An unbound book leaves a generic default in force, which stays editable.
 *
 * `isRowLocked` is for the checkbox's disabled state and the toggle's refusal alike, so the
 * two cannot disagree.
 */
export interface ConfigurationBindingView extends QuickAddView {
  isDefaultLocked: boolean;
  isRowLocked: (dictionaryId: string) => boolean;
}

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
