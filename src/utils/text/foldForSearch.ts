/**
 * Text as a search compares it, on both sides: any case, and one form for an accented letter.
 * A title from a macOS file name holds "a" and a separate accent where the keyboard types "à".
 * Accents still count; `foldDiacritics` is the one that ignores them.
 */
export function foldForSearch(text: string): string {
  return text.normalize('NFC').toLowerCase();
}
