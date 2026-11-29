/**
 * `intentional-duplicates.json` (GLOSSARY.md "App file", "Intentional duplicate"): the
 * Worklist's intentional marks, beside `books.json`. Rust owns its shape (an empty `{}`);
 * this module owns its defaults and parser (`IntentionalMarks.ts`), and every write is a
 * `transform` under the file's lock. A failed read hands back no marks, so the Worklist still
 * runs, and every write refuses until a load succeeds: an unread file is never saved over.
 */

import { createAppFile, type AppFileReadable } from '../appFile';
import {
  intentionalMarksAfterRename,
  NO_INTENTIONAL_MARKS,
  parseIntentionalMarks,
  withIntentionalMark,
  withoutIntentionalMark,
  type IntentionalMark,
  type IntentionalMarks,
} from './IntentionalMarks';

const marksFile = createAppFile<IntentionalMarks>({
  fileName: 'intentional-duplicates.json',
  what: 'Intentional duplicates (intentional-duplicates.json)',
  load: () => window.electronAPI.loadIntentionalMarks(),
  save: (marks) => window.electronAPI.saveIntentionalMarks(marks),
  parse: parseIntentionalMarks,
  onUnreadable: 'defaults',
  defaults: () => NO_INTENTIONAL_MARKS,
  saveError: 'Failed to save the intentional duplicates',
});

/** The marks as views read them (the workspace): `value` is `null` until loaded and while
 * the file is unreadable. */
export const intentionalMarksFile: AppFileReadable<IntentionalMarks> = marksFile.readable;

export async function loadIntentionalMarks(): Promise<IntentionalMarks> {
  return (await marksFile.read()).value;
}

export function invalidateIntentionalMarks(): void {
  marksFile.invalidate();
}

function update(fn: (marks: IntentionalMarks) => IntentionalMarks): Promise<void> {
  return marksFile.transform((current) => ({ value: fn(current), result: undefined }));
}

/** Marks a group intentional. Rejects while the file is unread. */
export function markIntentional(mark: IntentionalMark): Promise<void> {
  return update((marks) => withIntentionalMark(marks, mark));
}

/** Unmarks a group. Rejects while the file is unread. */
export function unmarkIntentional(mark: IntentionalMark): Promise<void> {
  return update((marks) => withoutIntentionalMark(marks, mark));
}

/** Carries a dictionary rename (a tier move too) into every mark, its pair's patterns half
 * included. Called by the Book Binding Store's rename, beside the book records and presets. */
export function renameMarkedDictionary(oldId: string, newId: string): Promise<void> {
  return update((marks) => intentionalMarksAfterRename(marks, oldId, newId));
}
