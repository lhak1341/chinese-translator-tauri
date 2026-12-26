/** What marks a dialog that covers the page: `aria-modal` on this app's own dialogs, the scrim
 * on the kit's (Base UI sets no `aria-modal`, and a non-modal drawer has no scrim).
 * `role="dialog"` alone would not do: the Chapters drawer carries it, and the book stays
 * usable beside it. */
const DIALOG_MARKS = '[aria-modal="true"], .lk-scrim';

/**
 * True while a dialog covers the page. Read from the DOM at the key press, so a new dialog
 * registers nowhere. Hidden ones do not count: every tab stays mounted, so an Add form left
 * open on a tab the user switched away from is still in the page.
 */
export function isDialogOpen(): boolean {
  return Array.from(document.querySelectorAll(DIALOG_MARKS)).some(
    (mark) => getComputedStyle(mark).visibility !== 'hidden'
  );
}
