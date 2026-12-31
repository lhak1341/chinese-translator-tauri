/**
 * Deriving a fiction-dictionary suggestion from a book's file name.
 *
 * The library's file names are `<Vietnamese title> <Chinese title>.txt`, and its fiction
 * dictionaries are the Vietnamese title with diacritics folded away and the words run
 * together: `Tạp đồ 卡徒.txt` → `properNouns-f_TapDo`.
 *
 * **The result is a suggestion, never a rule.** On the 23 real file names in this module's test it
 * finds the right dictionary for 15 of the 21 that have one. The other six are deliberate
 * hand-shortenings (a franchise name for a fan work, a dropped trailing "truyện", a spin-off
 * sharing its parent series' set) that no derivation recovers. So in the binding dialog, picking
 * a different existing dictionary has to be as cheap as accepting the suggestion.
 */

import { FICTION_PROPER_NOUNS_PREFIX as FICTION_PREFIX } from '../dictionary/DictionaryIdClassifier';
import type { BookBinding } from '../../types/ReaderTypes';
import { foldDiacritics } from '../text/foldDiacritics';

/**
 * Only each word's first letter changes case, so `DotA` keeps its own. `null` when nothing
 * survives, which is a real case: the library holds a file with a Chinese-only name.
 */
function toSlug(title: string): string | null {
  const words = foldDiacritics(title)
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  return words.map((word) => word[0].toUpperCase() + word.slice(1)).join('');
}

/** `Ác ma pháp tắc 恶魔法则.txt` → `AcMaPhapTac`. */
export function deriveFictionSlug(fileName: string): string | null {
  return toSlug(fileName.replace(/\.[^./\\]+$/, ''));
}

export interface FictionSuggestion {
  /** The suggested `properNouns-f_*` id, or `null` when no slug could be derived. */
  dictionaryId: string | null;
  exists: boolean;
}

export function suggestFictionDictionary(
  fileName: string,
  existingFictionIds: readonly string[]
): FictionSuggestion {
  const slug = deriveFictionSlug(fileName);
  if (!slug) return { dictionaryId: null, exists: false };
  const dictionaryId = `${FICTION_PREFIX}${slug}`;
  return { dictionaryId, exists: existingFictionIds.includes(dictionaryId) };
}

export type BindingChoice = 'existing' | 'new' | 'none';

export interface BindingDraft {
  choice: BindingChoice;
  /** `''` when nothing is chosen yet. */
  selected: string;
  newName: string;
}

/**
 * What the binding dialog opens on.
 *
 * Whatever answer the book already has; failing that, the suggestion.
 *
 * A recorded dictionary that no longer exists (`missing`) is no answer to open on: the select
 * has no option for it, so it would show another dictionary while Save re-bound the dead one,
 * and the banner that offered "Choose" would lead to a dialog that cannot fix the book. It
 * opens as if the book had never answered. The answer "none" is an answer, and keeps the
 * suggestion pre-selected behind it, so switching to "existing" lands on the best guess.
 */
export function initialBindingDraft({
  binding,
  missing,
  suggestion,
  fileName,
}: {
  binding: BookBinding | null;
  /** The recorded dictionary that no longer exists, or `null`. */
  missing: string | null;
  suggestion: FictionSuggestion;
  fileName: string;
}): BindingDraft {
  const answer = missing !== null && binding?.fictionDictionary === missing ? null : binding;
  const suggested = suggestion.exists && suggestion.dictionaryId ? suggestion.dictionaryId : '';
  const newName = suggestion.exists ? '' : (deriveFictionSlug(fileName) ?? '');

  if (answer?.fictionDictionary) {
    return { choice: 'existing', selected: answer.fictionDictionary, newName };
  }
  if (answer) return { choice: 'none', selected: suggested, newName };
  if (suggestion.exists) return { choice: 'existing', selected: suggested, newName };
  return { choice: suggestion.dictionaryId ? 'new' : 'none', selected: '', newName };
}

export function fictionDisplayName(dictionaryId: string): string {
  return dictionaryId.startsWith(FICTION_PREFIX)
    ? dictionaryId.slice(FICTION_PREFIX.length)
    : dictionaryId;
}

/**
 * A `null` binding means the book never answered, kept distinct on purpose from the answer "none"
 * (GLOSSARY.md, "Dictionary Binding"). Each caller words `unanswered` its own way: "Bind
 * dictionaries" on the Reader's button is a prompt, "Not bound" on the shelf a fact.
 */
export function bindingLabel(binding: BookBinding | null, unanswered: string): string {
  if (!binding) return unanswered;
  return binding.fictionDictionary
    ? fictionDisplayName(binding.fictionDictionary)
    : 'No fiction dictionary';
}

/**
 * The id for a name the reader typed: `Tạp đồ` → `properNouns-f_TapDo`. `null` when no slug can be
 * built from it.
 *
 * Folded by the same `toSlug` as the file name, so that the title typed in full names the
 * dictionary `suggestFictionDictionary` looks for. Unfolded, an accented name is no valid id
 * (`isValidDictionaryId`).
 */
export function toFictionDictionaryId(rawName: string): string | null {
  const slug = toSlug(rawName);
  return slug ? `${FICTION_PREFIX}${slug}` : null;
}
