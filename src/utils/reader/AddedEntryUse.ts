/**
 * Whether an entry added from selected text is used where it was selected, and what won there if
 * not (spec #153, section 5). Read off the spans of the text's new full reading; nothing new is
 * asked of the engine.
 */

import type { SavedEntry } from '../../types/DictionaryTypes';
import type { NativeOrigin, NativeRange, NativeSpan } from '../../types/NativeEngineTypes';
import { isPatternsDict } from '../dictionary/DictionaryIdClassifier';
import type { SelectedPlace } from '../highlighting/SelectionMapping';

/** Entries named before the rest are only counted. */
const NAMED = 3;

const overlaps = (a: NativeRange, b: NativeRange): boolean => a.start < b.end && b.start < a.end;

/** Whether the key stands somewhere over the selected place. A pattern's cannot be looked up. */
function isOfThisPlace({ dictionaryId, source }: SavedEntry, place: SelectedPlace): boolean {
  if (isPatternsDict(dictionaryId)) return true;
  for (let at = place.text.indexOf(source); at >= 0; at = place.text.indexOf(source, at + 1)) {
    if (overlaps({ start: at, end: at + source.length }, place)) return true;
  }
  return false;
}

function nameOf({ source, kind, origin }: NativeSpan, text: string): string {
  const what = kind === 'pattern' && origin ? `pattern ${origin.key}` : kind;
  const where = origin ? ` in ${origin.dictionary}` : '';
  return `“${text.slice(source.start, source.end)}” (${what}${where})`;
}

/**
 * The message for a saved entry that the new reading does not use at `place`, or `null` when it is
 * used: by itself, or inside a pattern. `null` too when the key was changed in the form to text
 * that is not there.
 */
export function unusedEntryMessage(
  saved: SavedEntry,
  place: SelectedPlace,
  spans: readonly NativeSpan[]
): string | null {
  const isSaved = (origin: NativeOrigin | null): boolean =>
    origin !== null &&
    origin.dictionary === saved.dictionaryId &&
    origin.key.normalize('NFC') === saved.source.normalize('NFC');
  const here = spans.filter(({ source }) => overlaps(source, place));
  const isUsed = here.some(
    ({ origin, variables }) =>
      isSaved(origin) ||
      variables.some(
        (variable) =>
          overlaps(variable.source, place) &&
          (isSaved(variable.origin) || variable.within?.some(isSaved))
      )
  );
  if (isUsed || !isOfThisPlace(saved, place)) return null;

  const winners = here.filter(
    ({ kind }) => kind !== 'punctuation' && kind !== 'plain' && kind !== 'untranslated'
  );
  if (winners.length === 0) return 'Saved, but no entry is used here. Is its dictionary turned on?';
  const names = winners.slice(0, NAMED).map((span) => nameOf(span, place.text));
  const rest = winners.length - names.length;
  if (rest > 0) names.push(`${rest} more`);
  return `Saved, but ${names.join(' + ')} ${winners.length === 1 ? 'was' : 'were'} used here`;
}
