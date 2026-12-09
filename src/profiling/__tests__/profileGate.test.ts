import { describe, expect, it } from 'vitest';
import { formatVerdict, gateRefusal, judgeOpens } from '../../../scripts/profile-gate.mjs';
import type { StepRow } from '../../../scripts/profile-gate.mjs';

const row = (step: string, fields: Partial<StepRow> = {}): StepRow => ({
  step,
  shownMs: 430,
  timedOut: false,
  maxFrameBeforeShownMs: 45,
  framesOver50: 0,
  framesOver50BeforeShown: 0,
  ...fields,
});

/** `count` clean runs; `edits` replaces the rows of the runs it names (1-based). */
function runsOf(count: number, edits: Record<number, (rows: StepRow[]) => StepRow[]> = {}) {
  return Array.from({ length: count }, (_, index) => {
    const rows = [row('boot'), row('openVia'), row('open'), row('reopen')];
    return { run: index + 1, rows: edits[index + 1]?.(rows) ?? rows };
  });
}

const set = (step: string, fields: Partial<StepRow>) => (rows: StepRow[]) =>
  rows.map((each) => (each.step === step ? { ...each, ...fields } : each));
const frame = (step: string, ms: number) =>
  set(step, { maxFrameBeforeShownMs: ms, framesOver50: 1, framesOver50BeforeShown: 1 });
const timeOut = (step: string) => set(step, { shownMs: null, timedOut: true });
const drop = (step: string) => (rows: StepRow[]) => rows.filter((each) => each.step !== step);

/** The failed conditions, as `step: runs that missed`. */
const failures = (verdict: ReturnType<typeof judgeOpens>) =>
  verdict.conditions
    .filter((condition) => !condition.passed)
    .map((condition) => `${condition.step}: ${condition.misses.map((miss) => miss.run).join(',')}`);

describe('judgeOpens, the 12-run screen', () => {
  it('passes 12 clean runs', () => {
    expect(judgeOpens(runsOf(12)).passed).toBe(true);
  });

  it.each(['open', 'reopen'])('fails on one 51 ms frame before text in %s', (step) => {
    const verdict = judgeOpens(runsOf(12, { 7: frame(step, 51) }));
    expect(verdict.passed).toBe(false);
    expect(failures(verdict)).toEqual([`${step}: 7`]);
  });

  it('passes a frame of exactly 50 ms', () => {
    expect(judgeOpens(runsOf(12, { 7: set('open', { maxFrameBeforeShownMs: 50 }) })).passed).toBe(
      true
    );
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
    const late = set('open', { framesOver50: 3 });
    expect(judgeOpens(runsOf(count, { 5: late, 6: late })).passed).toBe(true);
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

it('judges no other run count', () => {
  expect(() => judgeOpens(runsOf(6))).toThrow('12 or 24');
});

describe('formatVerdict', () => {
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
