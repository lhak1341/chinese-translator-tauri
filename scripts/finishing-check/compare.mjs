/**
 * Compares today's finished text with the native engine's, for `bun run finishing-check`: walks both
 * side by side and returns each place they differ, with what the source holds there. Pure.
 *
 * @typedef {{ start: number, end: number }} Range
 * @typedef {{ source: Range, output: Range | null, kind: string, translation: string | null }} Span
 * @typedef {object} Difference
 * @property {'space' | 'case' | 'text'} type
 * @property {string} today  What today's text has there.
 * @property {string} native What the native engine's has.
 * @property {number} at Where it is in the native engine's text.
 * @property {number} before Index of the span the place comes after, or is in; -1 at the start.
 * @property {number} after  Index of the span it comes before, or is in; the count at the end.
 */

const isSpace = (c) => c !== undefined && /\s/.test(c);

/** How far to look for where two texts agree again. */
const RESYNC = 12;

/** The least to skip in each text so that both go on alike, spaces and case aside. */
function resync(today, native) {
  const flat = (text) => text.replace(/\s/g, '').toLowerCase().slice(0, 4);
  for (let skip = 1; skip <= RESYNC * 2; skip++) {
    for (let a = Math.max(0, skip - RESYNC); a <= Math.min(skip, RESYNC); a++) {
      const rest = flat(today.slice(a, a + RESYNC));
      if (rest === flat(native.slice(skip - a, skip - a + RESYNC))) return [a, skip - a];
    }
  }
  return null;
}

/**
 * @param {string} today
 * @param {{ text: string, spans: Span[] }} native
 * @returns {Difference[]}
 */
export function differences(today, native) {
  const text = native.text;
  // The span each place of the text is in, or else the one that comes next.
  const written = native.spans.map((span, index) => ({ ...span, index })).filter((s) => s.output);
  let at = 0;
  const place = (j) => {
    while (at < written.length && written[at].output.end <= j) at++;
    const after = written[at]?.index ?? native.spans.length;
    const isInside = at < written.length && written[at].output.start < j;
    return {
      at: j,
      before: isInside ? after : (written[at - 1]?.index ?? -1),
      after,
    };
  };
  const found = [];
  let i = 0;
  let j = 0;
  while (i < today.length || j < text.length) {
    const from = [i, j];
    while (isSpace(today[i])) i++;
    while (isSpace(text[j])) j++;
    const [ours, theirs] = [today.slice(from[0], i), text.slice(from[1], j)];
    if (ours !== theirs) found.push({ type: 'space', today: ours, native: theirs, ...place(j) });
    if (i >= today.length && j >= text.length) break;
    if (today[i] !== text[j]) {
      const isCase = today[i]?.toLowerCase() === text[j]?.toLowerCase();
      const [a, b] = isCase ? [1, 1] : (resync(today.slice(i), text.slice(j)) ?? [1e9, 1e9]);
      const type = isCase ? 'case' : 'text';
      const [was, is] = [today.slice(i, i + a), text.slice(j, j + b)];
      found.push({ type, today: was, native: is, ...place(j) });
      i += a;
      j += b;
      continue;
    }
    i++;
    j++;
  }
  return found;
}
