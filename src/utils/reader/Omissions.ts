/**
 * GLOSSARY.md "Omission": text hidden from one book, such as a source site's branding injected into
 * the novel, even in the middle of a word. Applied where the book's lines enter the frontend
 * (`BookLinesStore`), so all three panels read the same text and highlighting needs no mapping.
 */

/** The list as stored. The reader's order is kept. */
export function normalizeOmissions(raw: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const entry of raw) {
    const text = entry.trim();
    if (text !== '') seen.add(text);
  }
  return [...seen];
}

export function parseOmissionsText(text: string): string[] {
  return normalizeOmissions(text.split(/\r?\n/));
}

/** Order does not matter: it changes nothing that is hidden. Both lists are normalized. */
export function sameOmissions(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((text) => set.has(text));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Where two omissions start at the same place the longer one wins, so a short entry that begins a
 * longer one never leaves the longer one's tail behind. A line left with only whitespace becomes
 * `''`, a blank line: line numbers stay the file's own, so it is never dropped.
 */
export function compileOmissions(omissions: readonly string[]): (line: string) => string {
  const list = normalizeOmissions(omissions);
  if (list.length === 0) return (line) => line;
  const byLength = [...list].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(byLength.map(escapeRegExp).join('|'), 'g');
  return (line) => {
    const hidden = line.replace(pattern, '');
    if (hidden === line) return line;
    return hidden.trim() === '' ? '' : hidden;
  };
}
