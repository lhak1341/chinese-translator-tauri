/**
 * The 1-based line the reader typed, as a 0-based index clamped into the book; `null` when it is no
 * whole number. `,` and `.` both separate thousands (Vietnamese writes 12.345) and count only as
 * that, so `1.5` is not line 15. An IME's full-width digits are accepted.
 */
export function parseLineJump(raw: string, lineCount: number): number | null {
  const text = raw.normalize('NFKC').replace(/\s/g, '');
  if (lineCount <= 0 || !/^(\d+|\d{1,3}([,.]\d{3})+)$/.test(text)) return null;
  const typed = Number(text.replace(/[,.]/g, ''));
  return Math.min(Math.max(typed, 1), lineCount) - 1;
}
