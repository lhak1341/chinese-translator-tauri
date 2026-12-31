import type { NativeReading } from '../../types/NativeEngineTypes';

export interface LinePart {
  text: string;
  /** The candidate itself in a context line, or its translation in a gloss. */
  match: boolean;
}

/** Occurrences do not overlap. A line without `needle`, or an empty one, is one plain part. */
export function splitAroundMatches(line: string, needle: string): LinePart[] {
  if (!needle) return [{ text: line, match: false }];
  const parts: LinePart[] = [];
  let from = 0;
  for (let at = line.indexOf(needle); at !== -1; at = line.indexOf(needle, from)) {
    if (at > from) parts.push({ text: line.slice(from, at), match: false });
    parts.push({ text: needle, match: true });
    from = at + needle.length;
  }
  if (from < line.length || parts.length === 0)
    parts.push({ text: line.slice(from), match: false });
  return parts;
}

/** In code points, cut marks not counted. */
export const MAX_CONTEXT_CHARS = 60;

/** `source` is the book's own text, untouched, so the gloss can translate it as is. The cut marks
 * are the panel's to draw: a `…` in `source` is one the book itself wrote. */
export interface ClippedLine {
  source: string;
  cutBefore: boolean;
  cutAfter: boolean;
}

/** Cuts `line` to `max` code points around the first `needle`; a line with none keeps its head. */
export function clipAroundMatch(
  line: string,
  needle: string,
  max = MAX_CONTEXT_CHARS
): ClippedLine {
  const chars = Array.from(line);
  if (chars.length <= max) return { source: line, cutBefore: false, cutAfter: false };
  const needleLength = Array.from(needle).length;
  const at = needle ? Array.from(line.slice(0, Math.max(line.indexOf(needle), 0))).length : 0;
  const room = Math.max(max - needleLength, 0);
  let start = Math.max(at - Math.floor(room / 2), 0);
  const end = Math.min(start + max, chars.length);
  start = Math.max(end - max, 0);
  return {
    source: chars.slice(start, end).join(''),
    cutBefore: start > 0,
    cutAfter: end < chars.length,
  };
}

export interface GlossUnit {
  /** The Chinese. */
  original: string;
  /** `start` and `end` are places in the gloss's text. */
  start: number;
  end: number;
}

export interface CandidateGloss {
  text: string;
  /** In source order. */
  units: readonly GlossUnit[];
}

export function glossOfReading(source: string, { text, spans }: NativeReading): CandidateGloss {
  const units: GlossUnit[] = [];
  for (const { source: from, output } of spans) {
    if (output) units.push({ original: source.slice(from.start, from.end), ...output });
  }
  return { text, units };
}

/** Marks each stretch whose units, read in source order, spell `needle` exactly: the engine's own
 * units, rather than a guess from the Vietnamese. One plain part when none do. */
export function glossParts({ text, units }: CandidateGloss, needle: string): LinePart[] {
  if (!needle) return [{ text, match: false }];
  const parts: LinePart[] = [];
  let from = 0;
  for (let first = 0; first < units.length; first++) {
    let spelled = '';
    let last = first;
    for (; last < units.length && spelled.length < needle.length; last++) {
      spelled += units[last].original;
    }
    if (spelled !== needle) continue;
    const start = units[first].start;
    const end = units[last - 1].end;
    if (start < from) continue;
    if (start > from) parts.push({ text: text.slice(from, start), match: false });
    parts.push({ text: text.slice(start, end), match: true });
    from = end;
    first = last - 1;
  }
  if (from < text.length || parts.length === 0)
    parts.push({ text: text.slice(from), match: false });
  return parts;
}
