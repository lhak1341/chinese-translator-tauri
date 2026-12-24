import { describe, expect, it } from 'vitest';
import {
  mapForcedReads,
  summarize,
  summarizeForcedReads,
  summarizePanels,
} from '../../../scripts/profile-summary.mjs';
import type { EventFields, LoggedEvent } from '../ProbeEvents';

const shown = (label: string, t: number): LoggedEvent => ({
  t,
  step: label,
  kind: 'shown',
  label,
  ms: 400,
  timedOut: false,
});

const rebuild = (step: string, fields: Partial<EventFields['rebuild']> = {}): LoggedEvent => ({
  t: 1200,
  step,
  kind: 'rebuild',
  panel: 'translation',
  rows: 100,
  from: 0,
  count: 100,
  ms: 5,
  inResize: false,
  ...fields,
});

const resize = (step: string, fields: Partial<EventFields['resize']> = {}): LoggedEvent => ({
  t: 1200,
  step,
  kind: 'resize',
  panel: 'translation',
  entries: 1,
  ms: 10,
  rebuilds: 0,
  rebuildRows: 0,
  rebuildMs: 0,
  ...fields,
});

const forcedRead = (
  step: string,
  t: number,
  fields: Partial<EventFields['forcedRead']> = {}
): LoggedEvent => ({
  t,
  step,
  kind: 'forcedRead',
  api: 'offsetHeight',
  ms: 3,
  styleMs: 2,
  layoutMs: 1,
  nodes: 900,
  stack: ['read'],
  ...fields,
});

describe('summarizePanels', () => {
  it('adds up a panel over the step and its -after window, and no other step', () => {
    const rows = summarizePanels([
      rebuild('open-back', { rows: 9000, ms: 90 }),
      rebuild('open', { rows: 100, ms: 5.2, inResize: true }),
      resize('open', { ms: 51 }),
      shown('open', 1400),
      rebuild('open-after', { rows: 40, ms: 7.1 }),
      resize('open-after', { ms: 50 }),
      rebuild('reopen', { rows: 7000, ms: 70 }),
    ]);
    expect(rows).toEqual([
      {
        step: 'open',
        panel: 'translation',
        rebuilds: 2,
        rebuildsInResize: 1,
        rowsWalked: 140,
        rebuildMs: 12.3,
        maxRebuildMs: 7.1,
        resizes: 2,
        resizeMs: 101,
        maxResizeMs: 51,
        resizesOver50: 1,
      },
    ]);
  });

  it('gives each panel its own row, one with no rebuilds included', () => {
    const rows = summarizePanels([
      rebuild('open', { panel: 'source' }),
      resize('open', { panel: 'other', ms: 4 }),
      shown('open', 1400),
    ]);
    expect(rows).toMatchObject([
      { panel: 'source', rebuilds: 1, resizes: 0, maxResizeMs: 0 },
      { panel: 'other', rebuilds: 0, maxRebuildMs: 0, resizes: 1, resizeMs: 4 },
    ]);
  });

  it('reads a scroll step, which ends in a scrolled event', () => {
    const events: LoggedEvent[] = [
      rebuild('scroll'),
      { t: 4000, step: 'scroll', kind: 'scrolled', px: 18000, frames: 180, pendingFrames: 12 },
    ];
    expect(summarizePanels(events)).toMatchObject([{ step: 'scroll', rebuilds: 1 }]);
    expect(summarize(events)).toMatchObject([{ step: 'scroll', chineseFrames: '12/180' }]);
  });
});

describe('summarize', () => {
  it("counts the native engine's windows apart from today's chunks", () => {
    const call = { t: 1200, step: 'open', chars: 9, waitMs: 0 };
    const events: LoggedEvent[] = [
      { ...call, kind: 'window', runMs: 12 },
      { ...call, kind: 'window', runMs: 30 },
      { ...call, kind: 'chunk', runMs: 5 },
      shown('open', 1400),
    ];
    expect(summarize(events)).toMatchObject([
      { windows: 2, windowRunMs: 42, chunks: 1, chunkRunMs: 5 },
    ]);
  });
});

describe('summarizeForcedReads', () => {
  /** Clicked at 1000, mounted at 1090. */
  const opened = (...reads: LoggedEvent[]): LoggedEvent[] => [
    { t: 1000, step: 'open', kind: 'click', label: 'open', book: '' },
    { t: 1092, step: 'open', kind: 'mounted', ms: 90 },
    ...reads,
    shown('open', 1400),
  ];
  const asLogged = (frame: string) => frame;

  it('times a read from the click, and marks those up to the mount', () => {
    const rows = summarizeForcedReads(
      opened(
        forcedRead('open', 1090),
        forcedRead('open', 1091),
        forcedRead('open-after', 1500),
        forcedRead('reopen', 1600)
      ),
      asLogged
    );
    expect(rows.map(({ atMs, inMount }) => [atMs, inMount])).toEqual([
      [90, true],
      [91, false],
      [500, false],
    ]);
  });

  it('times a read at boot, which has no click, from page load', () => {
    const rows = summarizeForcedReads([forcedRead('boot', 700), shown('boot', 1600)], asLogged);
    expect(rows).toMatchObject([{ step: 'boot', atMs: 700, inMount: false }]);
  });

  it('names the first mapped frame in src/ outside the probe as the caller', () => {
    const sources: Record<string, string> = {
      a: 'src/profiling/readerProbe.ts:500 timed',
      b: 'node_modules/@tanstack/virtual-core/src/index.ts:9 measure',
      c: 'src/hooks/useReaderPanels.ts:42 anchor',
      d: 'src/components/reader/BookReader.tsx:7 BookReader',
    };
    const rows = summarizeForcedReads(
      opened(
        forcedRead('open', 1050, {
          stack: ['a', 'b', 'c', 'd'],
          target: 'div.row[3]',
          panel: 'translation',
        }),
        forcedRead('open', 1060, { stack: ['b'], panel: null })
      ),
      (frame) => sources[frame] ?? frame
    );
    expect(rows).toEqual([
      {
        step: 'open',
        atMs: 50,
        inMount: true,
        api: 'offsetHeight',
        ms: 3,
        caller: sources.c,
        reader: sources.a,
        target: 'div.row[3]',
        panel: 'translation',
        nodes: 900,
      },
      expect.objectContaining({ caller: '', reader: sources.b, target: '', panel: '' }),
    ]);
  });
});

describe('mapForcedReads', () => {
  it('maps the stacks of a timed step only, and leaves the events as they were', () => {
    const inStep = forcedRead('open', 1050);
    const before = forcedRead('open-back', 900);
    const reads = mapForcedReads([before, inStep, shown('open', 1400)], (frame) => `src/${frame}`);
    expect(reads).toEqual([before, { ...inStep, mappedStack: ['src/read'] }]);
    expect(inStep).not.toHaveProperty('mappedStack');
  });
});
