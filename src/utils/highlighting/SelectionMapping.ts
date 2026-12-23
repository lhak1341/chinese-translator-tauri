/**
 * Selection mapping — turning a selection in a panel into the Chinese it came from, and where.
 *
 * The quick-add keys (Cmd-1..7) read the selection as the new entry's Source. When that
 * selection sits in a translation panel it is Vietnamese, so each surface registers a mapper
 * that snaps it to the whole units it touches and returns their **covering span** of the
 * original Chinese: everything from the earliest unit's start to the latest unit's end, gaps
 * included, because a dictionary entry is one contiguous run of source text however the
 * translation reordered it.
 *
 * Registered mappers, not a hotkey option: Cmd-1..6 belong to the Translator and Reader
 * registrations but Cmd-7 belongs to the tab container's, which knows no panel. Every
 * registration asks the same registry, and only the mapper whose panel holds the selection
 * answers.
 *
 * The Reader's Original panel is mapped too, exactly as selected, only for the selected place.
 *
 * `resolveQuickAddSource` is the whole question every Add route asks — the keys and the
 * Reader's palette alike: the mapped Chinese, else the plain selected text, else the
 * clipboard. It never writes the clipboard.
 */

import type { SemanticArrays } from '../../types/SemanticTypes';
import { entryKey } from '../reader/ReaderHighlight';
import type { RowRun } from '../reader/ReaderHighlight';
import { precomputeOriginalSegments } from './SegmentPrecomputer';
import { logger } from '../logger';

/** One unit's run over the source text: `key` identifies the unit within its surface. */
export interface SourceRun {
  key: string;
  start: number;
  end: number;
}

/** Where in the book or the input a selection is: a text, and the UTF-16 range selected there. */
export interface SelectedPlace {
  text: string;
  start: number;
  end: number;
}

export type SelectionMapping =
  | { kind: 'mapped'; source: string; place?: SelectedPlace }
  | { kind: 'refused'; reason: string }
  /** Not a selection the panel can place — the caller keeps the raw selected text. */
  | { kind: 'unmapped' };

export type SelectionMapper = (range: Range) => SelectionMapping;

const UNMAPPED: SelectionMapping = { kind: 'unmapped' };

export const CROSSES_LINE_REASON = 'Selection spans more than one line — select within one line';

/**
 * The covering span of the units named by `keys`, over `sourceText`. Exported as the pure
 * test seam of `mapTranslatorSelection` and `mapReaderSelection` (ADR-049 addendum).
 *
 * Refused when the span crosses a line break: no dictionary entry spans lines, so a span
 * that does is a drag that went further than meant.
 */
export function mapSelectedUnits(
  keys: readonly string[],
  runs: readonly SourceRun[],
  sourceText: string
): SelectionMapping {
  const wanted = new Set(keys);
  let start = Infinity;
  let end = -Infinity;
  for (const run of runs) {
    if (!wanted.has(run.key)) continue;
    start = Math.min(start, run.start);
    end = Math.max(end, run.end);
  }
  if (start === Infinity) return UNMAPPED;
  if (sourceText.slice(start, end).includes('\n')) {
    return { kind: 'refused', reason: CROSSES_LINE_REASON };
  }
  return mappedRange(sourceText, start, end);
}

/** The text of a range without the spaces around it, and the place that leaves. */
function mappedRange(text: string, start: number, end: number): SelectionMapping {
  const span = text.slice(start, end);
  const source = span.trim();
  if (!source) return UNMAPPED;
  const from = start + span.indexOf(source);
  return { kind: 'mapped', source, place: { text, start: from, end: from + source.length } };
}

/**
 * The unit elements a range touches inside `container`, in document order — a unit only
 * partly selected counts whole.
 *
 * Null when the range is not wholly inside the container, or touches no unit — both mean
 * "not a translation-panel selection", which the caller answers with the raw text. A unit
 * is an element carrying a non-negative `data-unit-index`, or a `data-entry` where the native
 * engine translated; runs no unit produced carry -1 or no attribute at all.
 * Exported as the DOM test seam of the two mappers (ADR-049 addendum).
 */
export function touchedUnits(range: Range, container: HTMLElement): HTMLElement[] | null {
  if (!container.contains(range.commonAncestorContainer)) return null;
  const elements = Array.from(
    container.querySelectorAll<HTMLElement>('[data-unit-index], [data-entry]')
  )
    .filter(({ dataset }) => dataset.entry !== undefined || Number(dataset.unitIndex) >= 0)
    .filter((element) => range.intersectsNode(element));
  return elements.length === 0 ? null : elements;
}

/**
 * The Translator's Full Translation panel: units are keyed by `data-unit-index`, and their
 * runs over the input are the ones the Original Chinese panel draws.
 */
export function mapTranslatorSelection(
  range: Range,
  container: HTMLElement | null,
  originalText: string,
  semanticArrays: SemanticArrays | null | undefined
): SelectionMapping {
  if (!container || !semanticArrays) return UNMAPPED;
  const selected = touchedUnits(range, container);
  if (!selected) return UNMAPPED;
  const runs = precomputeOriginalSegments(originalText, semanticArrays)
    .filter((segment) => segment.unitIndex >= 0)
    .map((segment) => ({ key: String(segment.unitIndex), start: segment.start, end: segment.end }));
  const keys = selected.map((element) => element.dataset.unitIndex ?? '');
  return mapSelectedUnits(keys, runs, originalText);
}

/** A Reader row's Chinese, as its Original panel draws it. */
interface ReaderOriginalRow {
  text: string | undefined;
  segments?: readonly RowRun[];
}

const readerKey = (chunkKey: string, unitIndex: number | string): string =>
  `${chunkKey}:${unitIndex}`;

/**
 * The Reader's Translation panel: a unit index is only unique within its chunk, so units
 * are keyed by chunk and index, and matched against the same row of the Original panel. The native
 * engine's entries are keyed by the Chinese they cover.
 * A selection over more than one row is refused — rows are the book's lines.
 */
export function mapReaderSelection(
  range: Range,
  container: HTMLElement | null,
  originalRow: (index: number) => ReaderOriginalRow | undefined
): SelectionMapping {
  if (!container) return UNMAPPED;
  const selected = touchedUnits(range, container);
  if (!selected) return UNMAPPED;
  const rows = new Set(
    selected.map((element) => element.closest<HTMLElement>('[data-index]')?.dataset.index)
  );
  if (rows.size > 1) return { kind: 'refused', reason: CROSSES_LINE_REASON };
  const [rowIndex] = rows;
  const row = rowIndex === undefined ? undefined : originalRow(Number(rowIndex));
  if (!row?.text || !row.segments) return UNMAPPED;
  const runs = row.segments.flatMap((segment): SourceRun[] => {
    const start = segment.lineStart;
    const end = start + segment.text.length;
    if ('entry' in segment)
      return segment.entry ? [{ key: entryKey(segment.entry), start, end }] : [];
    if (segment.chunkKey === '') return [];
    return [{ key: readerKey(segment.chunkKey, segment.unitIndex), start, end }];
  });
  const keys = selected.map(
    ({ dataset }) => dataset.entry ?? readerKey(dataset.chunkKey ?? '', dataset.unitIndex ?? '')
  );
  return mapSelectedUnits(keys, runs, row.text);
}

/**
 * The Reader's Original panel: the selected Chinese itself, exactly as selected, with its place in
 * the line. Unmapped when it is not inside one row, or the row's text is not what is on the page;
 * the caller then keeps the selected text, which knows no place.
 */
export function mapOriginalSelection(
  range: Range,
  container: HTMLElement | null,
  originalRow: (index: number) => ReaderOriginalRow | undefined
): SelectionMapping {
  const { commonAncestorContainer: node } = range;
  if (!container?.contains(node)) return UNMAPPED;
  const element = node instanceof Element ? node : node.parentElement;
  const rowElement = element?.closest<HTMLElement>('[data-index]');
  if (!rowElement) return UNMAPPED;
  const text = originalRow(Number(rowElement.dataset.index))?.text;
  const before = document.createRange();
  before.selectNodeContents(rowElement);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  const selected = range.toString();
  if (!text || text.slice(start, start + selected.length) !== selected) return UNMAPPED;
  return mappedRange(text, start, start + selected.length);
}

const mappers = new Set<SelectionMapper>();

/** Registers a surface's mapper; returns the function that removes it. */
export function registerSelectionMapper(mapper: SelectionMapper): () => void {
  mappers.add(mapper);
  return () => {
    mappers.delete(mapper);
  };
}

/**
 * The first registered mapper's answer that is not `unmapped`. A mapper that throws — its
 * surface's state went stale under it — counts as not recognising the selection, so the
 * key still falls back to the raw text instead of failing.
 */
function mapSelectionRange(range: Range | null): SelectionMapping {
  if (!range || range.collapsed) return UNMAPPED;
  for (const mapper of mappers) {
    try {
      const mapping = mapper(range);
      if (mapping.kind !== 'unmapped') return mapping;
    } catch {
      // Treated as unmapped — see above.
    }
  }
  return UNMAPPED;
}

/** The text an Add starts from, or why the selection cannot give one. */
export type QuickAddSource =
  /** `place` is where the text was selected, when a mapper knows. */
  { kind: 'source'; text: string; place?: SelectedPlace } | { kind: 'refused'; reason: string };

/**
 * What an Add (Cmd-1..7, or a Reader palette Add row) starts from: a selection in a mapped
 * panel as its Chinese; a selection the mappers refuse, refused; any other selection as
 * its plain text; and with nothing selected, the clipboard — "add what I'm pointing at, else
 * what I copied". Reads the clipboard only in that last case and never writes it, so the
 * user's copied text survives the key press. A clipboard that cannot be read gives `''`.
 */
export async function resolveQuickAddSource(
  selection: Selection | null = window.getSelection(),
  readClipboard: () => Promise<string> = () => navigator.clipboard.readText()
): Promise<QuickAddSource> {
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const mapping = mapSelectionRange(range);
  if (mapping.kind === 'refused') return mapping;
  if (mapping.kind === 'mapped') {
    return { kind: 'source', text: mapping.source, place: mapping.place };
  }
  const selected = selection?.toString().trim() ?? '';
  if (selected) return { kind: 'source', text: selected };
  try {
    return { kind: 'source', text: (await readClipboard()).trim() };
  } catch (cause) {
    logger.warn('Could not read the clipboard for an Add:', cause);
    return { kind: 'source', text: '' };
  }
}
