/**
 * What a run of `bun run profile:reader` recorded, as the rows `profile-reader.mjs` prints and
 * `profile-gate.mjs` judges: one per timed step, per step and Reader panel, and per forced
 * read. Pure functions of the probe's events, tested without the app in
 * `src/profiling/__tests__/profileSummary.test.ts`.
 */

/** A frame, or a ResizeObserver delivery, longer than this is counted as over the limit. */
export const FRAME_LIMIT_MS = 50;

/**
 * @typedef {import('../src/profiling/ProbeEvents').EventFields} EventFields
 * @typedef {import('../src/profiling/ProbeEvents').LoggedEvent} LoggedEvent
 */

/**
 * @template {keyof EventFields} K
 * @param {LoggedEvent[]} events
 * @param {K} kind
 * @returns {Extract<LoggedEvent, { kind: K }>[]}
 */
export function ofKind(events, kind) {
  return /** @type {Extract<LoggedEvent, { kind: K }>[]} */ (
    events.filter((event) => event.kind === kind)
  );
}

/**
 * The timed steps, in the order they ended: the event that ended each, and the step's own
 * events with those of its `-after` window.
 * @param {LoggedEvent[]} events
 */
function timedSteps(events) {
  return events
    .filter((event) => event.kind === 'shown' || event.kind === 'scrolled')
    .map((end) => {
      const label = end.kind === 'shown' ? end.label : end.step;
      const inStep = events.filter(
        (event) => event.step === label || event.step === `${label}-after`
      );
      return { label, end, inStep };
    });
}

/**
 * One row per timed step. A `scroll` step has no "shown" time; its row counts the frames that
 * still showed Chinese instead.
 * @param {LoggedEvent[]} events
 */
export function summarize(events) {
  return timedSteps(events).map(({ label, end, inStep }) => {
    const longFrames = ofKind(inStep, 'longFrame');
    const frames = longFrames.map((event) => event.ms);
    const framesBeforeShown = longFrames
      .filter((event) => event.t <= end.t)
      .map((event) => event.ms);
    const commitsOf = (/** @type {string} */ id) =>
      ofKind(inStep, 'commit')
        .filter((event) => event.id === id)
        .map((event) => event.ms);
    const commits = commitsOf('reader');
    const chapterRenders = commitsOf('chapterPanel');
    const chunks = ofKind(inStep, 'chunk');
    const windows = ofKind(inStep, 'window');
    const outlines = ofKind(inStep, 'outline');
    const sum = (/** @type {number[]} */ values) =>
      Math.round(values.reduce((total, value) => total + value, 0));
    return {
      step: label,
      shownMs: end.kind === 'shown' ? end.ms : null,
      timedOut: end.kind === 'shown' && end.timedOut,
      chineseFrames: end.kind === 'scrolled' ? `${end.pendingFrames}/${end.frames}` : '',
      mountedMs: ofKind(events, 'mounted').find((event) => event.step === label)?.ms ?? null,
      framesOver34: frames.length,
      framesOver50: frames.filter((ms) => ms > FRAME_LIMIT_MS).length,
      framesOver50BeforeShown: framesBeforeShown.filter((ms) => ms > FRAME_LIMIT_MS).length,
      maxFrameBeforeShownMs: Math.max(0, ...framesBeforeShown),
      maxFrameMs: Math.max(0, ...frames),
      commits: commits.length,
      maxCommitMs: Math.max(0, ...commits),
      chapterRenders: chapterRenders.length,
      chapterRenderMs: sum(chapterRenders),
      chunks: chunks.length,
      chunkRunMs: sum(chunks.map((event) => event.runMs)),
      glossRunMs: sum(ofKind(inStep, 'gloss').map((event) => event.runMs)),
      windows: windows.length,
      windowRunMs: sum(windows.map((event) => event.runMs)),
      outlineCalls: outlines.length,
      outlineRunMs: sum(outlines.map((event) => event.runMs)),
    };
  });
}

/**
 * One row per timed step and Reader panel: the virtualizer's row-position rebuilds (rows
 * walked, from the first changed row to the end of the book) and the ResizeObserver
 * deliveries to that panel, with the rebuilds that ran inside them.
 * @param {LoggedEvent[]} events
 */
export function summarizePanels(events) {
  return timedSteps(events).flatMap(({ label, inStep }) => {
    const panels = new Set(
      inStep.flatMap((event) =>
        event.kind === 'rebuild' || event.kind === 'resize' ? [event.panel] : []
      )
    );
    return [...panels].map((panel) => {
      const rebuilds = ofKind(inStep, 'rebuild').filter((event) => event.panel === panel);
      const resizes = ofKind(inStep, 'resize').filter((event) => event.panel === panel);
      const rebuildTimes = rebuilds.map((event) => event.ms);
      const resizeTimes = resizes.map((event) => event.ms);
      return {
        step: label,
        panel,
        rebuilds: rebuilds.length,
        rebuildsInResize: rebuilds.filter((event) => event.inResize).length,
        rowsWalked: total(rebuilds.map((event) => event.rows)),
        rebuildMs: total(rebuildTimes),
        maxRebuildMs: Math.max(0, ...rebuildTimes),
        resizes: resizes.length,
        resizeMs: total(resizeTimes),
        maxResizeMs: Math.max(0, ...resizeTimes),
        resizesOver50: resizeTimes.filter((ms) => ms > FRAME_LIMIT_MS).length,
      };
    });
  });
}

/** The sum, to one decimal place. @param {number[]} values */
function total(values) {
  return Math.round(values.reduce((sum, value) => sum + value, 0) * 10) / 10;
}

/**
 * One row per logged forced read in a timed step: when (from the step's click), how long,
 * whether it fell between the click and the mount, and its caller in `src/` (the first frame
 * outside node_modules and the probe) beside the frame that made the read.
 * @param {LoggedEvent[]} events
 * @param {(frame: string) => string} mapFrame a stack frame as `source:line name`
 */
export function summarizeForcedReads(events, mapFrame) {
  return timedSteps(events).flatMap(({ label, inStep }) => {
    const click = ofKind(events, 'click').find((event) => event.step === label);
    const mounted = ofKind(events, 'mounted').find((event) => event.step === label);
    const mountedAt = click && mounted ? click.t + (mounted.ms ?? 0) : null;
    return ofKind(inStep, 'forcedRead').map((event) => {
      const frames = event.stack.map(mapFrame);
      const own = frames.find(
        (frame) => frame.startsWith('src/') && !frame.startsWith('src/profiling/')
      );
      return {
        step: label,
        atMs: click ? event.t - click.t : event.t,
        inMount: mountedAt !== null && event.t <= mountedAt,
        api: event.api,
        ms: event.ms,
        caller: own ?? '',
        reader: frames[0] ?? '',
        target: event.target ?? '',
        panel: event.panel ?? '',
        nodes: event.nodes,
      };
    });
  });
}

/**
 * Every forced read as logged, those in a timed step with their stack mapped as well.
 * @param {LoggedEvent[]} events
 * @param {(frame: string) => string} mapFrame
 */
export function mapForcedReads(events, mapFrame) {
  const timed = new Set(timedSteps(events).flatMap(({ inStep }) => inStep));
  return ofKind(events, 'forcedRead').map((event) =>
    timed.has(event) ? { ...event, mappedStack: event.stack.map(mapFrame) } : event
  );
}
