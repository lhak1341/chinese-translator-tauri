import {
  matchWordSegments,
  type WordSegmentSemanticArrays,
} from '../highlighting/WordSegmentMatcher';
import type { NativeReading } from '../../types/NativeEngineTypes';

/** One stretch of a context line: `match` marks the candidate's own occurrences. */
export interface LinePart {
  text: string;
  match: boolean;
}

/** Splits `line` around every occurrence of `needle`, left to right and non-overlapping, so
 * the panel can mark where the candidate sits in its context. A line without it (or an empty
 * needle) comes back as one plain part. */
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

/** Longest stretch of a context line the panel shows, in characters, cut marks not counted. */
export const MAX_CONTEXT_CHARS = 60;

/** A context line cut to the panel's width. `source` is the book's own text inside the window,
 * untouched, so the gloss can translate it as is; the flags say whether text was dropped before
 * or after it. The cut marks are the panel's to draw: a `…` the book itself wrote is part of
 * `source`, and one added for a cut never is. */
export interface ClippedLine {
  source: string;
  cutBefore: boolean;
  cutAfter: boolean;
}

/** Cuts `line` to `max` characters (code points) around the first occurrence of `needle`, so
 * the candidate stays in view whichever end it sits at. A line with no `needle` keeps its head.
 * A line already within `max` comes back whole, with neither flag set. */
export function clipAroundMatch(
  line: string,
  needle: string,
  max = MAX_CONTEXT_CHARS
): ClippedLine {
  const chars = Array.from(line);
  if (chars.length <= max) return { source: line, cutBefore: false, cutAfter: false };
  const needleLength = Array.from(needle).length;
  const at = needle ? Array.from(line.slice(0, Math.max(line.indexOf(needle), 0))).length : 0;
  // Centre the needle in the window, then slide the window back inside the line.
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

/** A stretch of a gloss and the Chinese it translates. */
export interface GlossUnit {
  original: string;
  /** Where it sits in the gloss's text. */
  start: number;
  end: number;
}

/** A character-only gloss of one string, whichever engine made it. */
export interface CandidateGloss {
  text: string;
  /** In source order. */
  units: readonly GlossUnit[];
}

/** Today's engine's gloss: its units are found by matching its semantic arrays to the text. */
export function glossOfArrays(
  translatedText: string,
  arrays: WordSegmentSemanticArrays | null
): CandidateGloss {
  const text = translatedText.normalize('NFC');
  const units: GlossUnit[] = [];
  for (const segment of arrays ? matchWordSegments(arrays, text) : []) {
    if (segment.type !== 'semantic') continue;
    units.push({ original: segment.originalText, start: segment.start, end: segment.end });
  }
  return { text, units };
}

/** The native engine's gloss of `source`: its spans already say where each piece sits. */
export function glossOfReading(source: string, { text, spans }: NativeReading): CandidateGloss {
  const units: GlossUnit[] = [];
  for (const { source: from, output } of spans) {
    if (output) units.push({ original: source.slice(from.start, from.end), ...output });
  }
  return { text, units };
}

/** Splits a gloss around the candidate: the stretch whose units, read in source order, spell
 * `needle` exactly. This follows the engine's own units rather than guessing from the Vietnamese.
 * Returns one plain part when the units do not cover `needle`. */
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
