import type { SelectedPlace } from '../highlighting/SelectionMapping';
import type { ActionId } from '../ui/HotkeyDispatchTable';

/**
 * GLOSSARY.md "Reader Commands". Named by the dispatch table's own action types, so a palette row,
 * a hotkey and a button that mean the same action share one name.
 */
export type ReaderActionId = ActionId<
  | 'openChapterOutline'
  | 'previousChapter'
  | 'nextChapter'
  | 'bindDictionaries'
  | 'reloadDictionary'
  | 'quickAddCharacter'
  | 'quickAddPhrase'
  | 'quickAddProperNoun'
  | 'quickAddPattern'
  | 'quickAddCustomProperNoun'
  | 'quickAddCustomStructuralPattern'
  | 'openCommandPalette'
  | 'pageDown'
  | 'pageUp'
>;

/** Only the Add actions take the text to pre-fill, and the place it was selected at. */
export type ReaderAction = (text?: string, place?: SelectedPlace) => void | Promise<void>;

export type ReaderActions = Record<ReaderActionId, ReaderAction>;
