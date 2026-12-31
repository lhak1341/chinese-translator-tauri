/**
 * `intentional-duplicates.json` (GLOSSARY.md "App file", "Intentional duplicate"). A failed read
 * hands back no marks, so the Worklist still runs, and every write refuses until a load succeeds:
 * an unread file is never saved over.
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

/** Rejects while the file is unread. */
export function markIntentional(mark: IntentionalMark): Promise<void> {
  return update((marks) => withIntentionalMark(marks, mark));
}

/** Rejects while the file is unread. */
export function unmarkIntentional(mark: IntentionalMark): Promise<void> {
  return update((marks) => withoutIntentionalMark(marks, mark));
}

/** A tier move is a rename too. Rejects while the file is unread. */
export function renameMarkedDictionary(oldId: string, newId: string): Promise<void> {
  return update((marks) => intentionalMarksAfterRename(marks, oldId, newId));
}
