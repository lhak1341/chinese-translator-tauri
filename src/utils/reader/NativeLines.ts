/**
 * The native engine's answer for a Reader window, read into the rows the three panels show
 * (GLOSSARY.md "Native engine").
 *
 * A window is sent as whole file lines joined by line breaks. The engine cuts its text at line
 * breaks and keeps every one, so a line reads the same whatever is sent with it, and line N of the
 * finished text is line N of the request. Every place comes from the spans; nothing is searched for.
 *
 * All three panels name an entry by the Chinese it covers in the **full** reading. That is what
 * makes a click in one light the same entry in the others, the character-only panel included, whose
 * own spans are single characters.
 *
 * Pure: no engine, no DOM, no React.
 */

import type { NativeReading, NativeSpan, NativeTranslation } from '../../types/NativeEngineTypes';
import { rowAt } from './PanelRows';
import type { Panel, PanelRow, PanelRowsSnapshot } from './PanelRows';

/** An entry of the full reading: a file line, and the UTF-16 range it covers there. */
export interface NativeEntry {
  line: number;
  start: number;
  end: number;
}

/** One run of text in one row. The runs of a row concatenate to exactly its text. */
export interface NativeRun {
  text: string;
  /** Offset in the row: the React key. */
  lineStart: number;
  /** The entry a click lights; `null` for punctuation, spaces and text no entry claims. */
  entry: NativeEntry | null;
  /** For the hover title: the entry's Chinese, what it became, and where that came from. */
  originalText?: string;
  translatedText?: string;
  source?: string;
  /** Never set: a line lands whole. */
  isPending?: undefined;
}

/** A line of the book as it is sent. */
export interface SentLine {
  line: number;
  text: string;
}

/** One translated line, ready for the three panels. */
export interface NativeLine {
  line: number;
  /** The index it was made with. */
  indexVersion: number;
  rows: Readonly<Record<Panel, { text: string; runs: readonly NativeRun[] }>>;
}

export const windowText = (lines: readonly SentLine[]): string =>
  lines.map(({ text }) => text).join('\n');

const isClickable = ({ kind }: NativeSpan): boolean => kind !== 'punctuation' && kind !== 'plain';

/** What a run says about the entry that holds it. */
type Holder = Required<Omit<NativeRun, 'text' | 'lineStart' | 'isPending'>>;

/** Collects a row's runs. Neighbours that belong to no entry become one run. */
class Row {
  readonly runs: NativeRun[] = [];
  private length = 0;

  add(text: string, holder: Holder | null): void {
    if (text === '') return;
    const last = this.runs[this.runs.length - 1];
    if (holder === null && last?.entry === null) last.text += text;
    else this.runs.push({ text, lineStart: this.length, ...(holder ?? { entry: null }) });
    this.length += text.length;
  }
}

/** A reading cut into the lines that were sent. */
interface LineReading {
  /** The line's finished text, and where it starts in the whole. */
  text: string;
  outputStart: number;
  spans: NativeSpan[];
}

function byLine(reading: NativeReading, lines: readonly SentLine[]): LineReading[] {
  const texts = reading.text.split('\n');
  if (texts.length !== lines.length) {
    throw new Error(`The engine returned ${texts.length} lines for ${lines.length}`);
  }
  let [sourceEnd, outputStart, at] = [-1, 0, 0];
  return texts.map((text, index) => {
    const start = outputStart;
    outputStart += text.length + 1;
    sourceEnd += 1 + lines[index].text.length;
    const spans: NativeSpan[] = [];
    for (; at < reading.spans.length && reading.spans[at].source.start < sourceEnd; at += 1) {
      spans.push(reading.spans[at]);
    }
    // The line break itself.
    while (at < reading.spans.length && reading.spans[at].source.start === sourceEnd) at += 1;
    return { text, outputStart: start, spans };
  });
}

/** The row of a Vietnamese panel; `holderOf` answers each span's entry. Spaces the engine added
 * belong to no span, and are what is left between them. */
function vietnameseRow(
  { text, outputStart, spans }: LineReading,
  holderOf: (span: NativeSpan) => Holder | null
): { text: string; runs: NativeRun[] } {
  const row = new Row();
  let written = 0;
  for (const span of spans) {
    if (span.output === null) continue;
    const start = span.output.start - outputStart;
    const end = span.output.end - outputStart;
    row.add(text.slice(written, start), null);
    row.add(text.slice(start, end), holderOf(span));
    written = end;
  }
  row.add(text.slice(written), null);
  return { text, runs: row.runs };
}

export function readNativeLines(
  lines: readonly SentLine[],
  { indexVersion, full, characterOnly }: NativeTranslation
): NativeLine[] {
  if (full === null) throw new Error('The engine returned no full reading');
  const fullLines = byLine(full, lines);
  const characterLines = byLine(characterOnly, lines);
  let lineStart = 0;

  return lines.map(({ line, text }, index) => {
    const sourceStart = lineStart;
    lineStart += text.length + 1;
    const reading = fullLines[index];

    const original = new Row();
    const holders = new Map<NativeSpan, Holder>();
    for (const span of reading.spans) {
      const [start, end] = [span.source.start - sourceStart, span.source.end - sourceStart];
      const originalText = text.slice(start, end);
      if (isClickable(span)) {
        const { origin, output, kind } = span;
        holders.set(span, {
          entry: { line, start, end },
          originalText,
          translatedText: output ? full.text.slice(output.start, output.end) : '',
          // A pattern's own text is not in the line as such, so it is named too.
          source: !origin
            ? kind
            : [origin.dictionary, kind === 'pattern' && origin.key].filter(Boolean).join(' '),
        });
      }
      original.add(originalText, holders.get(span) ?? null);
    }

    // Both readings are in source order, so one walk pairs each character with its entry.
    const entries = [...holders];
    let at = 0;
    const holding = ({ source }: NativeSpan): Holder | null => {
      while (at < entries.length && entries[at][0].source.end <= source.start) at += 1;
      return at < entries.length && entries[at][0].source.start < source.end
        ? entries[at][1]
        : null;
    };

    return {
      line,
      indexVersion,
      rows: {
        original: { text, runs: original.runs },
        translation: vietnameseRow(reading, (span) => holders.get(span) ?? null),
        characterOnly: vietnameseRow(characterLines[index], holding),
      },
    };
  });
}

const isWhole = ({ isPending, segments }: PanelRow): boolean =>
  !isPending && !segments?.some((run) => run.isPending);

/** What both engines have for the lines, and which one the Reader reads with. */
export interface BothEngines {
  isNativeOn: boolean;
  native: ReadonlyMap<number, NativeLine>;
  today: PanelRowsSnapshot;
}

/**
 * Panel `panel`'s row for file line `index`: from the engine in use, or from the other while that
 * one does not have the whole line, so changing the setting never takes text off the screen.
 *
 * Chosen for the line, not for the panel: a highlight names one engine's unit, so rows of both
 * engines side by side would not light together, nor map a selection.
 */
export function shownRow(
  { isNativeOn, native, today }: BothEngines,
  panel: Panel,
  index: number,
  line: string | undefined
): PanelRow {
  const todaysRow = (of: Panel): PanelRow => rowAt(today, of, index, line);
  const translated = native.get(index);
  const isNativeShown =
    translated &&
    (isNativeOn || !isWhole(todaysRow('translation')) || !isWhole(todaysRow('characterOnly')));
  return (isNativeShown ? nativeRowAt(translated, panel, line) : null) ?? todaysRow(panel);
}

/** Panel `panel`'s row for a translated line, or `null` when there is none to show: the line is not
 * translated, or its page is gone and the original panel has no text. */
export function nativeRowAt(
  translated: NativeLine | undefined,
  panel: Panel,
  line: string | undefined
): PanelRow | null {
  if (!translated || (panel === 'original' && line === undefined)) return null;
  const { text, runs } = translated.rows[panel];
  const lang = panel === 'original' ? 'zh' : 'vi';
  return { text, isPending: false, lang, isBlank: false, segments: runs };
}
