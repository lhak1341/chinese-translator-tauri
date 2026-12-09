#!/usr/bin/env node
/**
 * `bun run profile:reader [open|boot|scroll] [options]`: times the Reader in the real app.
 *
 * Builds a profile bundle (release WASM, `vite build --mode profile`: React's profiling
 * build plus the probe in `src/profiling/readerProbe.ts`), serves it with `vite preview` on
 * the dev port, launches it under `tauri dev --release`, keeps the window in front (an
 * occluded WKWebView throttles timers and pauses requestAnimationFrame), waits for the probe
 * to finish its scenario, then quits the app and prints a table per step.
 *
 * Scenarios (each also times the book the app reopens at launch, as "boot", when it is the
 * measured book):
 *   open    Back, open --via from the shelf, then the measured book, then reopen it.
 *   boot    Only the launch.
 *   scroll  Scroll the Translation panel at --speed px/s for --scroll-ms, then time catching up.
 *
 * --timeline: for a Web Inspector Timeline of the measured open. Builds the app with
 *   `tauri/devtools` (release builds have no inspector otherwise), stops bringing the window to
 *   the front (so the inspector can be used; keep it undocked and beside the window, never over
 *   it), waits for a click on the probe's banner before the measured open, and leaves the app
 *   running at the end until it is quit, so the recording can be exported first.
 * --forced-reads: time every DOM read that can force style or layout, and print each one over
 *   1 ms with the source of its caller (mapped through dist-profile's source maps), marking
 *   those between a step's click and its mount. The wrappers add their own small cost.
 * --gate: judge the open against its target (`scripts/profile-gate.mjs`) and exit 1 on a
 *   failure. `open` scenario only. 12 runs by default, the screen: every `open` and `reopen`
 *   shows text in under 1 s with no frame over 50 ms before it. `--runs 24` is the full gate:
 *   one run of each may have a frame of up to 60 ms. `openVia` and the frames after text are
 *   printed, not judged. Refuses the flags that change what is timed, and --skip-build.
 * Options: --book <Chinese title> (大唐双龙传), --via <Chinese title> (疯狂的多塔),
 *   --runs <n> (1; 12 with --gate), --speed <px/s> (6000), --scroll-ms <ms> (3000), --after-ms <ms> (3000),
 *   --skip-build (reuse dist-profile and the WASM already built).
 *
 * The app shares its data with the deployed copy, so that copy must be quit first. Opening
 * books and scrolling move saved reading positions and the last book, so `books.json` and
 * `config.json` are copied before each run and put back after it. Runs outside the sandbox.
 * Output: temp/profile-reader/<stamp>-<scenario>-<run>.ndjson and a summary .json beside it.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import {
  AFTER_MS,
  MEASURED_BOOK,
  SCREEN_RUNS,
  VIA_BOOK,
  formatVerdict,
  gateRefusal,
  judgeOpens,
} from './profile-gate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 5174;
const APP_DATA = path.join(os.homedir(), 'Library/Application Support/com.lhak.chinese-translator');
const RESTORED_FILES = ['books.json', 'config.json'];
const DEPLOYED_PATTERN = 'Chinese-Vietnamese Translator.app/Contents/MacOS/';
// `tauri dev` runs the binary by a path relative to src-tauri, so match the tail.
const DEV_BINARY = '(^|/)target/release/chinese-translator-tauri( |$)';
const SCENARIOS = ['open', 'boot', 'scroll'];

function parseArgs(argv) {
  const options = {
    scenario: 'open',
    book: MEASURED_BOOK,
    via: VIA_BOOK,
    runs: null,
    speed: 6000,
    scrollMs: 3000,
    afterMs: AFTER_MS,
    gate: false,
    skipBuild: false,
    timeline: false,
    forcedReads: false,
    warm: [],
    warmKeep: false,
    warmRows: 1,
    watch: ['sheets', 'fonts', 'events', 'state'],
    holdWheel: false,
  };
  const numbers = {
    '--runs': 'runs',
    '--speed': 'speed',
    '--scroll-ms': 'scrollMs',
    '--after-ms': 'afterMs',
    '--warm-rows': 'warmRows',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (SCENARIOS.includes(arg)) options.scenario = arg;
    else if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--gate') options.gate = true;
    else if (arg === '--timeline') options.timeline = true;
    else if (arg === '--forced-reads') options.forcedReads = true;
    else if (arg === '--warm') options.warm = argv[++i].split(',').filter(Boolean);
    else if (arg === '--warm-keep') options.warmKeep = true;
    else if (arg === '--hold-wheel') options.holdWheel = true;
    else if (arg === '--watch') options.watch = argv[++i].split(',').filter(Boolean);
    else if (arg === '--book') options.book = argv[++i];
    else if (arg === '--via') options.via = argv[++i];
    else if (arg in numbers) options[numbers[arg]] = Number(argv[++i]);
    else throw new Error(`Unknown argument ${arg}. Scenarios: ${SCENARIOS.join(', ')}`);
  }
  options.runs ??= options.gate ? SCREEN_RUNS : 1;
  const refusal = options.gate ? gateRefusal(options) : null;
  if (refusal) throw new Error(refusal);
  return options;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** pgrep's matches, or [] (pgrep exits 1 when nothing matches). */
function pids(pattern) {
  try {
    return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map(Number)
      .filter((pid) => pid !== process.pid);
  } catch {
    return [];
  }
}

function portListeners() {
  try {
    return execFileSync('lsof', ['-nP', '-t', `-iTCP:${PORT}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function run(command, args) {
  console.log(`$ ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

function bringToFront(pid) {
  try {
    execFileSync(
      'osascript',
      [
        '-e',
        `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`,
      ],
      { stdio: 'ignore' }
    );
  } catch {
    // The process may not have a window yet; the next tick tries again.
  }
}

async function waitFor(test, timeoutMs, what) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await test();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
}

function readEvents(logPath) {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function snapshotAppData(dir) {
  for (const name of RESTORED_FILES)
    fs.copyFileSync(path.join(APP_DATA, name), path.join(dir, name));
}

function restoreAppData(dir) {
  for (const name of RESTORED_FILES) {
    const saved = path.join(dir, name);
    if (fs.existsSync(saved)) fs.copyFileSync(saved, path.join(APP_DATA, name));
  }
}

/** Every process this run started, so a signal can stop them all. */
const children = new Set();

/** Makes the launch reopen the measured book, so "boot" times it. Undone by the restore. */
function launchOn(chineseTitle) {
  const records = JSON.parse(fs.readFileSync(path.join(APP_DATA, 'books.json'), 'utf8'));
  const match = Object.values(records).find(
    (record) => record.title === chineseTitle || record.title.endsWith(` ${chineseTitle}`)
  );
  if (!match) throw new Error(`No book titled ${chineseTitle} in books.json`);
  const configPath = path.join(APP_DATA, 'config.json');
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  fs.writeFileSync(
    configPath,
    JSON.stringify({ ...config, lastBook: match.fingerprint, resumeOnLaunch: true }, null, 2)
  );
}

function stopAll() {
  for (const pid of pids(DEV_BINARY)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
  for (const child of children) killTree(child);
}

function killTree(child) {
  if (child && child.exitCode === null) {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
}

async function runOnce(options, logPath, consolePath) {
  fs.writeFileSync(logPath, '');
  const config = {
    scenario: options.scenario,
    book: options.book,
    via: options.via,
    scrollSpeed: options.speed,
    scrollMs: options.scrollMs,
    afterMs: options.afterMs,
    stepTimeoutMs: 30_000,
    timeline: options.timeline,
    forcedReads: options.forcedReads,
    warm: options.warm,
    warmKeep: options.warmKeep,
    warmRows: options.warmRows,
    watch: options.watch,
    holdWheel: options.holdWheel,
  };
  const consoleOut = fs.openSync(consolePath, 'a');
  const env = {
    ...process.env,
    READER_PROFILE_LOG: logPath,
    READER_PROFILE_CONFIG: JSON.stringify(config),
  };
  const spawnOptions = {
    cwd: root,
    env,
    stdio: ['ignore', consoleOut, consoleOut],
    detached: true,
  };

  const preview = spawn(
    'bunx',
    ['vite', 'preview', '--mode', 'profile', '--port', String(PORT), '--strictPort'],
    spawnOptions
  );
  children.add(preview);
  let app = null;
  let fronting = null;
  try {
    await waitFor(
      async () => {
        try {
          return (await fetch(`http://localhost:${PORT}/__profile/config`)).ok;
        } catch {
          return false;
        }
      },
      30_000,
      'vite preview'
    );

    app = spawn(
      'bunx',
      [
        'tauri',
        'dev',
        '--release',
        '--no-watch',
        '--config',
        JSON.stringify({ build: { beforeDevCommand: '' } }),
        ...(options.timeline ? ['--features', 'tauri/devtools'] : []),
      ],
      spawnOptions
    );
    children.add(app);
    console.log(
      `Launching (a first release build of src-tauri takes minutes; output in ${consolePath})`
    );
    const [appPid] = await waitFor(
      () => {
        const found = pids(DEV_BINARY);
        return found.length > 0 ? found : null;
      },
      20 * 60_000,
      'the app to start'
    );
    bringToFront(appPid);
    if (!options.timeline) fronting = setInterval(() => bringToFront(appPid), 1000);

    await waitFor(
      () => readEvents(logPath).some((event) => event.kind === 'done'),
      // A timeline run waits for a person to start recording.
      options.timeline ? 30 * 60_000 : 5 * 60_000,
      'the probe to finish its scenario'
    );
    if (options.timeline) {
      console.log('Done: stop the recording, export it, then quit the app (Cmd-Q).');
      await waitFor(() => pids(DEV_BINARY).length === 0, 30 * 60_000, 'the app to be quit');
    }
    try {
      process.kill(appPid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  } finally {
    if (fronting) clearInterval(fronting);
    stopAll();
    children.clear();
    await waitFor(
      () => pids(DEV_BINARY).length === 0 && portListeners().length === 0,
      15_000,
      'the app and preview to exit'
    ).catch((error) => console.warn(error.message));
    fs.closeSync(consoleOut);
  }
  return readEvents(logPath);
}

/**
 * One row per timed step: its own events and those of its `-after` window. A `scroll` step
 * has no "shown" time; its row counts the frames that still showed Chinese instead.
 */
function summarize(events) {
  const rows = [];
  for (const shown of events.filter(
    (event) => event.kind === 'shown' || event.kind === 'scrolled'
  )) {
    const label = shown.kind === 'shown' ? shown.label : shown.step;
    const inStep = events.filter(
      (event) => event.step === label || event.step === `${label}-after`
    );
    const frames = inStep.filter((event) => event.kind === 'longFrame').map((event) => event.ms);
    const framesBeforeShown = inStep
      .filter((event) => event.kind === 'longFrame' && event.t <= shown.t)
      .map((event) => event.ms);
    const commits = inStep
      .filter((event) => event.kind === 'commit' && event.id === 'reader')
      .map((event) => event.ms);
    const chapterRenders = inStep
      .filter((event) => event.kind === 'commit' && event.id === 'chapterPanel')
      .map((event) => event.ms);
    const calls = (kind) => inStep.filter((event) => event.kind === kind);
    const sum = (values) => Math.round(values.reduce((total, value) => total + value, 0));
    const chunks = calls('chunk');
    rows.push({
      step: label,
      shownMs: shown.ms ?? null,
      timedOut: shown.timedOut ?? false,
      chineseFrames: shown.kind === 'scrolled' ? `${shown.pendingFrames}/${shown.frames}` : '',
      mountedMs:
        events.find((event) => event.kind === 'mounted' && event.step === label)?.ms ?? null,
      framesOver34: frames.length,
      framesOver50: frames.filter((ms) => ms > 50).length,
      framesOver50BeforeShown: framesBeforeShown.filter((ms) => ms > 50).length,
      maxFrameBeforeShownMs: framesBeforeShown.length ? Math.max(...framesBeforeShown) : 0,
      maxFrameMs: frames.length ? Math.max(...frames) : 0,
      commits: commits.length,
      maxCommitMs: commits.length ? Math.max(...commits) : 0,
      chapterRenders: chapterRenders.length,
      chapterRenderMs: sum(chapterRenders),
      chunks: chunks.length,
      chunkRunMs: sum(chunks.map((event) => event.runMs)),
      glossRunMs: sum(calls('gloss').map((event) => event.runMs)),
      outlineCalls: calls('outline').length,
      outlineRunMs: sum(calls('outline').map((event) => event.runMs)),
    });
  }
  return rows;
}

/** Which step each timed step's events belong to, as `summarize` reads them. */
function stepLabels(events) {
  return events
    .filter((event) => event.kind === 'shown' || event.kind === 'scrolled')
    .map((event) => (event.kind === 'shown' ? event.label : event.step));
}

/**
 * One row per timed step and Reader panel: the virtualizer's row-position rebuilds (rows
 * walked, from the first changed row to the end of the book) and the ResizeObserver
 * deliveries to that panel, with the rebuilds that ran inside them.
 */
function summarizePanels(events) {
  const rows = [];
  const round = (value) => Math.round(value * 10) / 10;
  for (const label of stepLabels(events)) {
    const inStep = events.filter(
      (event) => event.step === label || event.step === `${label}-after`
    );
    const panels = [
      ...new Set(
        inStep
          .filter((event) => event.kind === 'rebuild' || event.kind === 'resize')
          .map((event) => event.panel)
      ),
    ];
    for (const panel of panels) {
      const rebuilds = inStep.filter((event) => event.kind === 'rebuild' && event.panel === panel);
      const resizes = inStep.filter((event) => event.kind === 'resize' && event.panel === panel);
      const total = (list, field) => round(list.reduce((sum, event) => sum + event[field], 0));
      const max = (list, field) => (list.length ? Math.max(...list.map((e) => e[field])) : 0);
      rows.push({
        step: label,
        panel,
        rebuilds: rebuilds.length,
        rebuildsInResize: rebuilds.filter((event) => event.inResize).length,
        rowsWalked: total(rebuilds, 'rows'),
        rebuildMs: total(rebuilds, 'ms'),
        maxRebuildMs: max(rebuilds, 'ms'),
        resizes: resizes.length,
        resizeMs: total(resizes, 'ms'),
        maxResizeMs: max(resizes, 'ms'),
        resizesOver50: resizes.filter((event) => event.ms > 50).length,
      });
    }
  }
  return rows;
}

const traceMaps = new Map();

/** A JavaScriptCore stack frame (`name@url:line:column`) as `source:line name`, through the bundle's map. */
function mapFrame(frame) {
  const match = /^(?:(.*?)@)?(https?:\/\/\S+?):(\d+):(\d+)$/.exec(frame);
  if (!match) return frame;
  const [, name, url, line, column] = match;
  const file = path.join(root, 'dist-profile', new URL(url).pathname);
  if (!traceMaps.has(file)) {
    traceMaps.set(
      file,
      fs.existsSync(`${file}.map`) ? new TraceMap(fs.readFileSync(`${file}.map`, 'utf8')) : null
    );
  }
  const map = traceMaps.get(file);
  if (!map) return frame;
  const position = originalPositionFor(map, { line: Number(line), column: Number(column) - 1 });
  if (!position.source) return frame;
  const source = position.source.replace(/^(\.\.\/)+/, '');
  return `${source}:${position.line} ${position.name ?? name ?? ''}`.trim();
}

/**
 * One row per forced read of 1 ms or more in a timed step: when (from the step's click), how
 * long, whether it fell between the click and the mount, and its caller in `src/` (the first
 * frame outside node_modules and the probe) beside the frame that made the read.
 */
function summarizeForcedReads(events) {
  const rows = [];
  for (const label of stepLabels(events)) {
    const click = events.find((event) => event.kind === 'click' && event.step === label);
    const mounted = events.find((event) => event.kind === 'mounted' && event.step === label);
    for (const event of events.filter(
      (e) => e.kind === 'forcedRead' && (e.step === label || e.step === `${label}-after`)
    )) {
      const frames = event.stack.map(mapFrame);
      event.mappedStack = frames;
      const own = frames.find(
        (frame) => frame.startsWith('src/') && !frame.startsWith('src/profiling/')
      );
      rows.push({
        step: label,
        atMs: click ? event.t - click.t : event.t,
        inMount: Boolean(click && mounted && event.t <= click.t + mounted.ms),
        api: event.api,
        ms: event.ms,
        caller: own ?? '',
        reader: frames[0] ?? '',
        target: event.target ?? '',
        panel: event.panel ?? '',
        nodes: event.nodes,
      });
    }
  }
  return rows;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const deployed = pids(DEPLOYED_PATTERN);
  if (deployed.length > 0) {
    throw new Error(
      `Quit the deployed app first (pid ${deployed.join(', ')}): it shares books.json and config.json.`
    );
  }
  if (portListeners().length > 0) {
    throw new Error(
      `Port ${PORT} is in use (pid ${portListeners().join(', ')}). Stop the dev server first.`
    );
  }
  for (const name of RESTORED_FILES) {
    if (!fs.existsSync(path.join(APP_DATA, name))) throw new Error(`No ${name} in ${APP_DATA}`);
  }

  if (!options.skipBuild) {
    run('bun', ['run', 'build-wasm']);
    run('bunx', ['vite', 'build', '--mode', 'profile']);
  } else if (!fs.existsSync(path.join(root, 'dist-profile/index.html'))) {
    throw new Error('--skip-build, but dist-profile has no build yet');
  }

  const outDir = path.join(root, 'temp/profile-reader');
  fs.mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-reader-'));
  snapshotAppData(backupDir);
  const restore = () => restoreAppData(backupDir);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      stopAll();
      restore();
      process.exit(130);
    });
  }

  const results = [];
  try {
    for (let runIndex = 1; runIndex <= options.runs; runIndex++) {
      const base = path.join(outDir, `${stamp}-${options.scenario}-${runIndex}`);
      console.log(`\nRun ${runIndex}/${options.runs}: ${options.scenario}, ${options.book}`);
      launchOn(options.book);
      const events = await runOnce(options, `${base}.ndjson`, `${base}.console.log`);
      restore();
      for (const event of events.filter((e) => e.kind === 'error' || e.kind === 'bootSkipped')) {
        console.warn(`probe ${event.kind}: ${event.message ?? event.reason}`);
      }
      const rows = summarize(events);
      const panels = summarizePanels(events);
      const forcedReads = options.forcedReads ? summarizeForcedReads(events) : [];
      results.push({ run: runIndex, log: `${base}.ndjson`, rows, panels, forcedReads });
      console.table(rows);
      console.table(panels);
      if (options.forcedReads) {
        console.table(forcedReads.filter((row) => row.ms >= 2));
        fs.writeFileSync(
          `${base}.forced-reads.json`,
          JSON.stringify(
            events.filter((event) => event.kind === 'forcedRead'),
            null,
            1
          )
        );
      }
      console.log(`Events: ${base}.ndjson`);
    }
  } finally {
    restore();
  }
  const summaryPath = path.join(outDir, `${stamp}-${options.scenario}.summary.json`);
  fs.writeFileSync(summaryPath, JSON.stringify({ options, results }, null, 2));
  console.log(`Summary: ${summaryPath}`);
  if (options.gate) {
    const verdict = judgeOpens(results);
    console.log(`\n${formatVerdict(verdict)}`);
    if (!verdict.passed) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
