import { describe, expect, it } from 'vitest';
import { formatVerdict, gateRefusal, judgeOpens } from '../../../scripts/profile-gate.mjs';
import type { LoggedEvent } from '../ProbeEvents';

/** What one step of a run did; its events are built from it. */
interface Step {
  /** Click to text, or null for a step that timed out. */
  shownMs: number | null;
  /** Long frames that ended before the text showed, in ms. */
  before: number[];
  /** Long frames logged in the same millisecond as the text. */
  atText: number[];
  /** Long frames in the `-after` window. */
  after: number[];
}
type Steps = Record<string, Step>;

/** What each engine's calls are logged as. */
const ENGINE_EVENT = { native: 'window', today: 'chunk' } as const;
type Engine = keyof typeof ENGINE_EVENT;

const step = (fields: Partial<Step> = {}): Step => ({
  shownMs: 430,
  before: [],
  atText: [],
  after: [],
  ...fields,
});

/** The events the probe logs for a run, in its order. */
function eventsOf(steps: Steps, engine: Engine): LoggedEvent[] {
  return Object.entries(steps).flatMap(([label, { shownMs, before, atText, after }], index) => {
    const clickedAt = index * 100_000;
    const shownAt = clickedAt + (shownMs ?? 30_000);
    const frames = (list: number[], t: number, name = label): LoggedEvent[] =>
      list.map((ms) => ({ t, step: name, kind: 'longFrame', ms }));
    return [
      { t: clickedAt, step: label, kind: 'click', label, book: '' },
      { t: clickedAt + 90, step: label, kind: 'mounted', ms: 90 },
      { t: clickedAt + 95, step: label, kind: ENGINE_EVENT[engine], chars: 9, waitMs: 0, runMs: 1 },
      ...frames(before, shownAt - 1),
      ...frames(atText, shownAt),
      { t: shownAt, step: label, kind: 'shown', label, ms: shownMs, timedOut: shownMs === null },
      ...frames(after, shownAt + 200, `${label}-after`),
    ];
  });
}

/**
 * `count` clean runs, whose only long frames are the launch's; `edits` changes the steps of the
 * runs it names (1-based).
 */
function runsOf(
  count: number,
  edits: Record<number, (steps: Steps) => Steps> = {},
  engineOf: (run: number) => Engine = () => 'today'
) {
  return Array.from({ length: count }, (_, index) => {
    const steps: Steps = {
      boot: step({ shownMs: 1600, before: [285, 138] }),
      openVia: step(),
      open: step(),
      reopen: step(),
    };
    return {
      run: index + 1,
      events: eventsOf(edits[index + 1]?.(steps) ?? steps, engineOf(index + 1)),
    };
  });
}

const set = (label: string, fields: Partial<Step>) => (steps: Steps) => ({
  ...steps,
  [label]: { ...steps[label], ...fields },
});
const frame = (label: string, ms: number) => set(label, { before: [ms] });
const timeOut = (label: string) => set(label, { shownMs: null });
const drop = (label: string) => (steps: Steps) =>
  Object.fromEntries(Object.entries(steps).filter(([name]) => name !== label));

/** The failed conditions, as `step: runs that missed`. */
const failures = (verdict: ReturnType<typeof judgeOpens>) =>
  verdict.conditions
    .filter((condition) => !condition.passed)
    .map((condition) => `${condition.step}: ${condition.misses.map((miss) => miss.run).join(',')}`);

describe('judgeOpens, the 12-run screen', () => {
  it('passes 12 clean runs, with long frames at launch only', () => {
    expect(judgeOpens(runsOf(12)).passed).toBe(true);
  });

  it.each(['open', 'reopen'])('fails on one 51 ms frame before text in %s', (step) => {
    const verdict = judgeOpens(runsOf(12, { 7: frame(step, 51) }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual([`${step}: 7`]);
  });

  it('passes a frame of exactly 50 ms', () => {
    expect(judgeOpens(runsOf(12, { 7: frame('open', 50) })).passed).toBe(true);
  });

  it('counts a frame logged in the same millisecond as the text', () => {
    const verdict = judgeOpens(runsOf(12, { 7: set('open', { atText: [51] }) }));
    expect(failures(verdict)).toEqual(['open: 7']);
  });
});

describe('judgeOpens, the 24-run full gate', () => {
  it.each(['open', 'reopen'])('allows one miss of 60 ms or less in %s', (step) => {
    expect(judgeOpens(runsOf(24, { 3: frame(step, 60) })).passed).toBe(true);
  });

  it('allows one miss in each step, not one in both together', () => {
    const verdict = judgeOpens(runsOf(24, { 3: frame('open', 55), 9: frame('reopen', 55) }));
    expect(verdict.passed).toBe(true);
  });

  it('fails on two misses in one step', () => {
    const verdict = judgeOpens(runsOf(24, { 3: frame('open', 51), 9: frame('open', 51) }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual(['open: 3,9']);
  });

  it('fails on one frame over 60 ms', () => {
    const verdict = judgeOpens(runsOf(24, { 3: frame('reopen', 61) }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual(['reopen: 3']);
  });
});

describe.each([12, 24])('judgeOpens at %i runs', (count) => {
  it.each([
    ['a text time of 1 s', set('open', { shownMs: 1000 })],
    ['a timed-out step', timeOut('open')],
    ['a missing step', drop('open')],
  ])('fails on %s', (_name, edit) => {
    const verdict = judgeOpens(runsOf(count, { 5: edit }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual(['open: 5']);
  });

  it('passes a text time of 999 ms', () => {
    expect(judgeOpens(runsOf(count, { 5: set('open', { shownMs: 999 }) })).passed).toBe(true);
  });

  it('does not judge a long frame after text', () => {
    const late = set('open', { after: [90, 90, 90] });
    expect(judgeOpens(runsOf(count, { 5: late, 6: late })).passed).toBe(true);
  });

  it('fails a run that logged no long frame at all, launch included', () => {
    const verdict = judgeOpens(runsOf(count, { 5: set('boot', { before: [] }) }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual(['whole run: 5']);
  });

  it.each([
    ['a long frame', frame('openVia', 90)],
    ['a slow text', set('openVia', { shownMs: 4000 })],
    ['a timeout', timeOut('openVia')],
    ['a missing row', drop('openVia')],
  ])('does not judge %s in openVia', (_name, edit) => {
    expect(judgeOpens(runsOf(count, { 5: edit, 6: edit })).passed).toBe(true);
  });
});

it('fails when a run timed another engine than the first', () => {
  const verdict = judgeOpens(runsOf(12, {}, (run) => (run === 4 ? 'today' : 'native')));
  expect(verdict.passed).toBe(false);
  expect(failures(verdict)).toEqual(['whole run: 4']);
});

it('fails when the runs timed another engine than the one asked for', () => {
  const runs = runsOf(12, {}, () => 'today');
  expect(judgeOpens(runs, 'today').passed).toBe(true);
  const verdict = judgeOpens(runs, 'native');
  expect(failures(verdict)).toEqual(['whole run: 1,2,3,4,5,6,7,8,9,10,11,12']);
});

it('fails when every run timed both engines, or neither', () => {
  const native = runsOf(12, {}, () => 'native');
  const today = runsOf(12, {}, () => 'today');
  const both = native.map(({ run, events }, i) => ({
    run,
    events: [...events, ...today[i].events],
  }));
  const isCall = ({ kind }: LoggedEvent) => kind === 'window' || kind === 'chunk';
  const neither = native.map(({ run, events }) => ({
    run,
    events: events.filter((e) => !isCall(e)),
  }));
  expect(failures(judgeOpens(both))[0]).toMatch(/^whole run: 1,2,/);
  expect(failures(judgeOpens(neither))).toEqual(['whole run: 1,2,3,4,5,6,7,8,9,10,11,12']);
});

it('judges no other run count', () => {
  expect(() => judgeOpens(runsOf(6))).toThrow('12 or 24');
});

describe('formatVerdict', () => {
  it.each([
    ['native', 'the native engine'],
    ['today', "today's engine"],
  ] as const)('names the engine the runs timed: %s', (engine, name) => {
    const text = formatVerdict(judgeOpens(runsOf(12, {}, () => engine)));
    expect(text).toContain(`Gate: PASS (12 runs, ${name})`);
  });

  it('says which run recorded no frames', () => {
    const text = formatVerdict(judgeOpens(runsOf(12, { 4: set('boot', { before: [] }) })));
    expect(text).toContain('FAIL  whole run: frames recorded: run 4 (no longFrame event)');
  });

  it('counts the frames over 50 ms after text apart from those before it', () => {
    const text = formatVerdict(
      judgeOpens(runsOf(12, { 4: set('open', { before: [58], after: [70, 40] }) }))
    );
    expect(text).toMatch(/^open: .*in 1 of 12; 1 after text/m);
  });

  it('names the runs that missed, and prints openVia as not judged', () => {
    const text = formatVerdict(
      judgeOpens(runsOf(12, { 4: frame('open', 58), 5: frame('openVia', 72), 6: drop('reopen') }))
    );
    expect(text).toContain('run 4 (58 ms)');
    expect(text).toContain('run 6 (missing)');
    expect(text).toMatch(/openVia, not judged.*72 ms.*1 of 12/);
    expect(text).toContain('Gate: FAIL');
  });
});

describe('gateRefusal', () => {
  const options = {
    scenario: 'open',
    book: '大唐双龙传',
    via: '疯狂的多塔',
    runs: 12,
    afterMs: 3000,
    timeline: false,
    forcedReads: false,
    warm: [] as string[],
    holdWheel: false,
    skipBuild: false,
  };

  it('accepts the plain open at 12 and at 24 runs', () => {
    expect(gateRefusal(options)).toBeNull();
    expect(gateRefusal({ ...options, runs: 24 })).toBeNull();
  });

  it.each([
    ['--timeline', { timeline: true }],
    ['--forced-reads', { forcedReads: true }],
    ['--warm', { warm: ['translation'] }],
    ['--hold-wheel', { holdWheel: true }],
    ['--book', { book: '疯狂的多塔' }],
    ['--via', { via: '大唐双龙传' }],
    ['--after-ms', { afterMs: 0 }],
    ['--skip-build', { skipBuild: true }],
    ['scroll', { scenario: 'scroll' }],
    ['--runs 6', { runs: 6 }],
  ])('refuses %s', (flag, change) => {
    expect(gateRefusal({ ...options, ...change })).toContain(flag);
  });
});
