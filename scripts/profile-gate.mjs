/**
 * `bun run profile:reader open --gate`'s judgement: whether the open and the reopen of the
 * measured book meet their target (#133). It judges the step rows of `profile-summary.mjs`.
 * Pure functions of the probe's events and the options, tested without the app in
 * `src/profiling/__tests__/profileGate.test.ts`.
 *
 * Frames after text are printed and not judged. `openVia` is printed and not judged either: it
 * is the session's first open from the shelf, which the target does not cover (#136).
 */

import { FRAME_LIMIT_MS, ofKind, summarize } from './profile-summary.mjs';

/** The book the target is about, and the one opened before it. */
export const MEASURED_BOOK = '大唐双龙传';
export const VIA_BOOK = '疯狂的多塔';
/** How long each step records after its text: the idle before the next click, too. */
export const AFTER_MS = 3000;

/** Runs of the screen (`--gate`'s default) and of the full gate. */
export const SCREEN_RUNS = 12;
const FULL_RUNS = 24;

const JUDGED_STEPS = ['open', 'reopen'];
const TEXT_LIMIT_MS = 1000;
/** The full gate allows one run per step over `FRAME_LIMIT_MS`, up to this. */
const FULL_FRAME_CAP_MS = 60;
const FULL_ALLOWED_MISSES = 1;

/**
 * @typedef {import('../src/profiling/ProbeEvents').LoggedEvent} LoggedEvent
 * @typedef {'native' | 'today'} Engine
 * @typedef {Engine | 'both' | 'none'} EngineTimed
 * @typedef {{ run: number, events: LoggedEvent[] }} RunEvents
 * @typedef {ReturnType<typeof summarize>[number]} StepRow
 * @typedef {{ run: number, rows: StepRow[] }} RunRows
 * @typedef {{ run: number, value: string }} Miss
 * @typedef {{ step: string, name: string, allowed: number, misses: Miss[], passed: boolean }} Condition
 * @typedef {{
 *   step: string,
 *   shownTimesMs: number[],
 *   worstFrameMs: number,
 *   runsOver50: number,
 *   framesOver50After: number,
 *   unshown: Miss[],
 * }} StepFigures
 * @typedef {{
 *   passed: boolean,
 *   runs: number,
 *   engine: string,
 *   conditions: Condition[],
 *   judged: StepFigures[],
 *   openVia: StepFigures,
 * }} Verdict
 */

/**
 * Why these options cannot be gated, or null. A flag that changes what is timed would judge
 * something other than the open the target is about.
 * @param {{
 *   scenario: string, book: string, via: string, runs: number, afterMs: number,
 *   timeline: boolean, forcedReads: boolean, warm: string[], holdWheel: boolean,
 *   skipBuild: boolean,
 * }} options
 * @returns {string | null}
 */
export function gateRefusal(options) {
  if (options.scenario !== 'open') {
    return `--gate judges the open scenario only, not ${options.scenario}`;
  }
  if (options.skipBuild) {
    return '--gate cannot be combined with --skip-build: it could judge an old build';
  }
  const refused = [
    options.timeline && '--timeline',
    options.forcedReads && '--forced-reads',
    options.warm.length > 0 && '--warm',
    options.holdWheel && '--hold-wheel',
    options.book !== MEASURED_BOOK && `--book ${options.book}`,
    options.via !== VIA_BOOK && `--via ${options.via}`,
    options.afterMs !== AFTER_MS && `--after-ms ${options.afterMs}`,
  ].filter(Boolean);
  if (refused.length > 0) {
    return `--gate cannot be combined with ${refused.join(', ')}: it changes what is timed`;
  }
  if (options.runs !== SCREEN_RUNS && options.runs !== FULL_RUNS) {
    return `--gate takes ${SCREEN_RUNS} or ${FULL_RUNS} runs, not --runs ${options.runs}`;
  }
  return null;
}

/**
 * Judges the runs: `SCREEN_RUNS` of them by the screen, `FULL_RUNS` by the full gate.
 * @param {RunEvents[]} runEvents
 * @param {Engine | null} [asked] the engine the runs were told to use (`--engine`), if any
 * @returns {Verdict}
 */
export function judgeOpens(runEvents, asked = null) {
  if (runEvents.length !== SCREEN_RUNS && runEvents.length !== FULL_RUNS) {
    throw new Error(`The gate judges ${SCREEN_RUNS} or ${FULL_RUNS} runs, not ${runEvents.length}`);
  }
  const runs = runEvents.map(({ run, events }) => ({ run, rows: summarize(events) }));
  const full = runs.length === FULL_RUNS;
  const stepConditions = JUDGED_STEPS.flatMap((step) => {
    const shown = shownRows(runs, step);
    const present = rowsOf(runs, step);
    /** @type {(name: string, misses: Miss[], allowed?: number) => Condition} */
    const condition = (name, misses, allowed = 0) => ({
      step,
      name,
      allowed,
      misses,
      passed: misses.length <= allowed,
    });
    /** @type {(limitMs: number) => Miss[]} */
    const framesOver = (limitMs) =>
      present
        .filter(({ row }) => row.maxFrameBeforeShownMs > limitMs)
        .map(({ run, row }) => ({ run, value: `${row.maxFrameBeforeShownMs} ms` }));
    return [
      condition('shows text in every run', unshown(runs, step)),
      condition(
        `text in under ${TEXT_LIMIT_MS} ms`,
        shown
          .filter(({ shownMs }) => shownMs >= TEXT_LIMIT_MS)
          .map(({ run, shownMs }) => ({ run, value: `${shownMs} ms` }))
      ),
      condition(
        `no frame over ${FRAME_LIMIT_MS} ms before text`,
        framesOver(FRAME_LIMIT_MS),
        full ? FULL_ALLOWED_MISSES : 0
      ),
      ...(full
        ? [
            condition(
              `no frame over ${FULL_FRAME_CAP_MS} ms before text`,
              framesOver(FULL_FRAME_CAP_MS)
            ),
          ]
        : []),
    ];
  });
  const conditions = [framesRecorded(runEvents), oneEngine(runEvents, asked), ...stepConditions];
  return {
    passed: conditions.every((condition) => condition.passed),
    runs: runs.length,
    engine: ENGINE_NAMES[engineTimed(runEvents[0].events)],
    conditions,
    judged: JUDGED_STEPS.map((step) => figures(runs, step)),
    openVia: figures(runs, 'openVia'),
  };
}

/**
 * The verdict as printed: a line per condition with the runs that missed, then each step's
 * figures (the line a commit message quotes), then `openVia`.
 * @param {Verdict} verdict
 * @returns {string}
 */
export function formatVerdict(verdict) {
  /** @type {(misses: Miss[]) => string} */
  const list = (misses) => misses.map(({ run, value }) => `run ${run} (${value})`).join(', ');
  /** @type {(step: StepFigures) => string} */
  const describe = (step) =>
    [
      `text ${textTimes(step.shownTimesMs)}`,
      `worst frame before text ${step.worstFrameMs > 0 ? `${step.worstFrameMs} ms` : '34 ms or less'}`,
      `a frame over ${FRAME_LIMIT_MS} ms before text in ${step.runsOver50} of ${verdict.runs}`,
      `${step.framesOver50After} after text (not judged)`,
      ...(step.unshown.length > 0 ? [`no text in ${list(step.unshown)}`] : []),
    ].join('; ');
  return [
    ...verdict.conditions.map(
      ({ step, name, allowed, misses, passed }) =>
        `${passed ? 'pass' : 'FAIL'}  ${step}: ${name}` +
        (allowed > 0 ? ` (${allowed} run allowed)` : '') +
        (misses.length > 0 ? `: ${list(misses)}` : '')
    ),
    ...verdict.judged.map((step) => `${step.step}: ${describe(step)}`),
    `openVia, not judged: ${describe(verdict.openVia)}`,
    `Gate: ${verdict.passed ? 'PASS' : 'FAIL'} (${verdict.runs} runs, ${verdict.engine})`,
  ].join('\n');
}

/**
 * Every run logged a long frame somewhere. Launch always has some (8 or more in each of 36
 * runs, 2026-12-10), so none means the probe's frame clock recorded nothing, which would
 * otherwise read as no frame over the limit. Not asked per step: a good reopen has none.
 * @param {RunEvents[]} runEvents
 * @returns {Condition}
 */
function framesRecorded(runEvents) {
  const misses = runEvents
    .filter(({ events }) => ofKind(events, 'longFrame').length === 0)
    .map(({ run }) => ({ run, value: 'no longFrame event' }));
  return {
    step: 'whole run',
    name: 'frames recorded',
    allowed: 0,
    misses,
    passed: misses.length === 0,
  };
}

/** @type {Record<EngineTimed, string>} */
const ENGINE_NAMES = {
  native: 'the native engine',
  today: "today's engine",
  both: 'both engines',
  none: 'no engine call',
};

/**
 * Which engine the Reader read with, from the calls the run logged and not from the setting, so
 * that a setting the app ignored cannot name the wrong one.
 * @param {LoggedEvent[]} events
 * @returns {EngineTimed}
 */
function engineTimed(events) {
  const native = ofKind(events, 'window').length > 0;
  const today = ofKind(events, 'chunk').length > 0;
  if (native && today) return 'both';
  if (native) return 'native';
  return today ? 'today' : 'none';
}

/**
 * Every run timed one engine alone: the one asked for, or else the first run's.
 * @param {RunEvents[]} runEvents
 * @param {Engine | null} asked
 * @returns {Condition}
 */
function oneEngine(runEvents, asked) {
  const engine = asked ?? engineTimed(runEvents[0].events);
  const isOne = engine === 'native' || engine === 'today';
  const misses = runEvents
    .map(({ run, events }) => ({ run, timed: engineTimed(events) }))
    .filter(({ timed }) => !isOne || timed !== engine)
    .map(({ run, timed }) => ({ run, value: ENGINE_NAMES[timed] }));
  return {
    step: 'whole run',
    name: isOne ? `timed ${ENGINE_NAMES[engine]}` : 'timed one engine',
    allowed: 0,
    misses,
    passed: misses.length === 0,
  };
}

/** @param {RunRows[]} runs @param {string} step */
function rowsOf(runs, step) {
  return runs.flatMap(({ run, rows }) =>
    rows.filter((row) => row.step === step).map((row) => ({ run, row }))
  );
}

/** The runs in which the step showed text, with its time. @param {RunRows[]} runs @param {string} step */
function shownRows(runs, step) {
  return rowsOf(runs, step).flatMap(({ run, row }) =>
    row.timedOut || row.shownMs === null ? [] : [{ run, shownMs: row.shownMs }]
  );
}

/** The runs in which it did not. @param {RunRows[]} runs @param {string} step @returns {Miss[]} */
function unshown(runs, step) {
  const shown = new Set(shownRows(runs, step).map(({ run }) => run));
  const present = new Set(rowsOf(runs, step).map(({ run }) => run));
  return runs
    .filter(({ run }) => !shown.has(run))
    .map(({ run }) => ({ run, value: present.has(run) ? 'timed out' : 'missing' }));
}

/** @param {RunRows[]} runs @param {string} step @returns {StepFigures} */
function figures(runs, step) {
  const rows = rowsOf(runs, step).map(({ row }) => row);
  return {
    step,
    shownTimesMs: shownRows(runs, step).map(({ shownMs }) => shownMs),
    worstFrameMs: Math.max(0, ...rows.map((row) => row.maxFrameBeforeShownMs)),
    runsOver50: rows.filter((row) => row.maxFrameBeforeShownMs > FRAME_LIMIT_MS).length,
    framesOver50After: rows.reduce(
      (total, row) => total + row.framesOver50 - row.framesOver50BeforeShown,
      0
    ),
    unshown: unshown(runs, step),
  };
}

/** @param {number[]} times */
function textTimes(times) {
  if (times.length === 0) return 'never shown';
  const sorted = [...times].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  const median = Math.round((sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2);
  return `median ${median} ms (${sorted[0]}–${sorted[sorted.length - 1]})`;
}
