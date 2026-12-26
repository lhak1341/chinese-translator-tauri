# Performance Guide

This guide covers performance monitoring, optimization strategies, cache management, and memory leak prevention.

---

## Performance Monitoring

### Read the dev console

In a dev build, `window.performanceDashboard.getStats()` returns translation timing (average, count, operations per second, min and max). `window.translationEngine.dictionaryManager.getGlobalStats()` returns entry and trie-node counts per dictionary. Neither reports memory or cache hit rates; read the heap in the WebKit inspector.

### Time the Reader in the real app

`bun run profile:reader [open|boot|scroll]` (`scripts/profile-reader.mjs`) builds a profile bundle (release WASM, `vite build --mode profile` into `dist-profile`, React's profiling build), serves it with `vite preview` on 5174, launches it under `tauri dev --release`, keeps the window in front for the whole run (an occluded WKWebView throttles timers and pauses `requestAnimationFrame`), quits it when the scenario ends and prints a table per step: time to translated text, frames over 34 and 50 ms, React commits, and engine time per kind of call. Use it for before-and-after timings of any Reader change; compare a step only against itself on the same machine and load, with the same flags and the same saved reading positions (reading in the app between sessions changes which paragraphs open: 疯狂的多塔 went from a 138-character chunk to three of 45, 17 and 62, #135): the "before" is a same-session run of the old code (write `git show <base>:<f>` over each changed source file for one run, then restore), or, when the arms are variants of one probe, a build-time flag read through `import.meta.env` (`VITE_ARM120=C1 bun run profile:reader open`: the build inherits the environment), so every arm, baseline included, carries the same probes with no restore between runs (#120, #122); and an old run in `temp/profile-reader/` counts only if its summary's `options` match, since most there are `--forced-reads` or `--hold-wheel` variants (#90 found no clean baseline among 46).

- **Scenarios.** `boot` times the launch, with the app reopening `--book` (default 大唐双龙传). `open` also goes Back, opens `--via` (疯狂的多塔), then opens the book and reopens it. So `openVia` and `open` differ in position as well as in book, and a session's first open from the shelf runs slower whichever book it is (a frame over 50 ms in 6 of 36 first opens, 0 of 36 second ones; accepted, #136; on the native engine 20 of 24, #178): before blaming a book, swap `--book` and `--via`, and before blaming launch, raise `--after-ms` (#135). `scroll` scrolls the Translation panel at `--speed` px/s and counts the frames that still showed Chinese. It has no gate, and one run says nothing about a change: the same code gave 0 to 12 frames over 34 ms per 9 s run, and one 122 ms frame in 10 runs, so run at least 5 of each arm and place a long frame in time before blaming the change (2026-12-26). `--runs n` repeats the whole launch, and `--skip-build` reuses `dist-profile` as built: after an edit to the probe or any `src/` file it runs the old code without a word (a `--timeline` run came up with no banner), so rebuild.
- **Judging the open: `--gate`** (`open` only; the judgement is `scripts/profile-gate.mjs`). Prints a verdict per condition with the runs that missed, and exits 1 on a failure. `bun run profile:reader open --gate` is the screen, 12 runs: every `open` and `reopen` of 大唐双龙传 shows text in under 1 s, with no frame over 50 ms from the click to text. With `--runs 24` it is the full gate: at least 23 of 24 opens and 23 of 24 reopens have no frame over 50 ms before text, none is over 60 ms, and every text time is under 1 s. A step that timed out or is missing is a failure, and so is a run with no `longFrame` event at all: launch always logs some, so none means the probe's frame clock recorded nothing. Frames after text are printed and not judged, and neither is `openVia` (the session's first open from the shelf, outside the target, #136). It refuses any other run count or scenario, and the flags that change what is timed (`--timeline`, `--forced-reads`, `--warm`, `--hold-wheel`, another `--book`, `--via` or `--after-ms`), and `--skip-build`, which could judge an old build. Why 12: an arm that failed in 3 of 24 opens (#129) is caught about 55% of the time by 6 runs, 80% by 12 and 96% by 24, counting any miss; the full gate forgives one, so it fails that arm about 82% of the time (computed from the 1-in-8 rate, not measured). A change to the judgement alone needs no new runs: pass the events of a gate run's `.ndjson` files in `temp/profile-reader/` to `judgeOpens` again, as one `{ run, events }` per run. When to run it is a rule in `src/utils/reader/CLAUDE.md` ("Timing or reproducing a Reader change").
  - **Name the engine: `--engine native` or `--engine today`.** Without it the script reads with whatever `config.json` says; with it, the script sets the key for each run and puts the file back. The verdict names the engine from the calls the runs logged, not from the setting, and fails unless every run timed that one engine alone. The step table shows the same: `windows` counts the native engine's window calls (its title and preview calls are not logged), `chunks` today's. Compare only runs of one engine, and name it in the commit.
  - **If the screen passes with a worst frame at the limit**, run the full gate (`--gate --runs 24`) before believing it: 12 runs miss a rare failure, and one full gate can miss it too (the same code passed with 0 of 24 opens over 50 ms, then failed with 2, #180), so report every gate run on the final code. **If it fails**, first see which frame missed: the one that mounts the Reader comes before any answer, and missed in 4 of 252 opens on the native engine whatever the change (#180, accepted). Otherwise, run the full gate too, then alternate old and new code in blocks of 6, three times (`--runs 6 --skip-build`, no `--gate`, each tree built once by an earlier run), to tell the change from the machine. Old code run as one block misleads: it missed in 0 of 12 opens against 9 of 36 for the change, then 2 of 18 against 3 of 18 when alternated (#180). With uncommitted work in the tree, take the old code from a `git worktree` in the scratchpad, with `node_modules` and `src-tauri/target/release` cloned in by `cp -cR`. Then compare the failing run's `.ndjson` in `temp/profile-reader/` with a passing run's: a slow machine (inferred) makes every step slow, work the change does not touch included, where a regression adds or lengthens particular steps. One reopen with a 67 ms frame came twice that way: in 1 of 36 its warm-up chunks ran two to three times slower (`runMs`, 2026-12-10), and in 1 of 12 a 37 ms frame came before any chunk, and the full gate then passed with 0 of 24 (2026-12-23).
  - **A run that stalls measured nothing: stop it and ask the user to run the gate.** The window got no frames: one `longFrame` of 119 s before the first click, then a run whose log held only its `config` event (2026-12-23, started while the user was away; the cause was not found, and the screen was not locked). It worked once the user started it. Stop it with `kill -TERM` on the `scripts/profile-reader.mjs` process, which puts `books.json` and `config.json` back; that took over 6 s, so compare both with the copies in `$TMPDIR/profile-reader-*` before relying on it. 12 runs take about 5 minutes and 24 about 10: start it in the background.
  - **A pass goes in the commit message as one line**: runs, median text time, worst frame before text. **A failure not fixed in the same change becomes a GitHub issue** with the step table and what filled the long frames. **Commit no results file**: numbers from different sessions are not comparable.
- **It is also the reproduction loop for a Reader behaviour bug**, deterministic because each run starts from the same restored files. A new measurement goes in its hooks (`src/profiling/ProfilingHooks.ts`) and probe. But it puts `books.json` back after every run, so a bug in what the app _writes_ shows only if you read the file between the app quitting and the restore (#72 used a scratch copy of the script that printed the book's `position` there), and in-app state is logged through a temporary method on `__readerProbe`, tagged for removal, or for a line of text with no probe change: `globalThis.__readerProbe?.commit('<tag>', text, 0)`, then grep the NDJSON for the tag. Read a position once the re-anchor hold has ended, never on range changes: those catch one-frame slips, and #84 was filed on them.
- **To time something that writes app data (a saved dictionary edit), run the script with `HOME` set to a scratch copy.** It restores only `books.json` and `config.json`, so a probe that saves an entry would otherwise change the real dictionaries. Copy the app data folder to the same path under the new home, point the toolchains at the real one by absolute path (`CARGO_HOME=/Users/…/.cargo RUSTUP_HOME=/Users/…/.rustup BUN_INSTALL=/Users/…/.bun`), compare checksums of the real files before and after, and delete the copy (#169).
- **Quit the deployed app first** (the script refuses while it runs): both share `books.json` and `config.json`. The script sets `lastBook` to the measured book, and opening and scrolling move reading positions, so it copies both files before each run and writes the copies back afterwards, Ctrl-C included. Run it outside the sandbox.
- **A run takes about 22 s per launch plus the build** (24 runs ≈ 9 min; 2026-12-09). A script that awaits it and then swaps `src/` files for the baseline arm needs a timeout above that: past the REPL's 10-min default, the command goes on in the background, and the swap and the next arm start while it still runs (inferred).
- **"Translated text shown"** is the first frame in which every visible Translation-panel row with text holds Vietnamese (`translatedTextShown` in `src/profiling/readerProbe.ts`). `boot` counts from page load. Each step keeps recording for `--after-ms` (3000) after that, and the frame columns include that window, except `framesOver50BeforeShown` and `maxFrameBeforeShownMs`.
- **The hooks in shipped code do nothing without the probe.** `ProfilingHooks.ts` reads `globalThis.__readerProbe`, which only the profile bundle installs (`main.jsx` imports the probe when `import.meta.env.MODE === 'profile'`, a branch every other build drops). `createReaderEngine` reports each call's queue wait and run time, and a `<Profiler>` around `BookReader` in `ReaderTab` reports commits, which React times only in a profiling build; a second one around `ChapterPanel` in `BookReader` reports that panel's renders apart (`chapterRenders`). `useReaderPanels` hands each panel's virtualizer to `reportVirtualizer`, and the probe logs every rebuild of its row positions (rows walked from the first changed row to the end of the book) and times each `ResizeObserver` delivery to a panel, which it gets by replacing `ResizeObserver` before the app starts; a second table per run sums both per step and panel.
- **Rank costs from this harness, never from a debug-build Timeline**, which inflates some work far more than other work: `ChapterPanel` looked heavy in the debug Timeline and measured ≈50 ms per open here (2026-12-07).
- **A WebKit Timeline of the measured open**: `--timeline` builds the app with tauri's devtools feature (a release build has no Web Inspector otherwise), stops re-fronting the window so the inspector can be used (undock it and keep it beside the window, never over it), waits for a click on an orange banner before the measured open so a person can start recording, and leaves the app running at the end until it is quit, so the recording can be exported. The probe marks `click`, `mounted`, `longFrame` and `shown` with `console.timeStamp` (`<step>:<kind>`), so the export's `recording.markers` line up with the NDJSON. Recording inflates the open (mount 302 ms against 113–199 ms, 7 frames over 50 ms before text against 2; 2026-12-08), so read a recording for what fills a frame, never for how long it takes. `composite` records enclose script tasks (a 39 ms one held a 24 ms microtask), so add up script and style/layout records as main-thread time, never `composite`. Records nest (a forced style recalculation sits inside its script task), so split a frame exclusively (GC > style > layout > paint > script, a script slice credited to its outermost record) before reading shares. Time no probe event covers is not therefore rendering: the open's frames over 50 ms were 65–80% script (#91), and a task-gap probe (a message-channel ping) could not split them (each gap spanned several tasks). Work outside the Reader's Profilers can be the other mounted tabs re-rendering: on a reopen, the hidden Configuration tab took 4–18 ms of the click frame from the binding's publishes. So put a `<Profiler>` around each tab in `TabbedInterface` before calling a span unmarked. A `setTimeout(0)` chain shows whether the thread was held (ticks every 7–9 ms when free), not by what (#110). The export's records (`recording.records`: tasks, style recalculations, layouts) carry times; its JavaScript samples mostly do not (see above).
- **What forces a style recalculation or layout**: `--forced-reads` wraps every DOM read that can force one (`offsetHeight`, `scrollHeight`, `clientWidth`, `getBoundingClientRect`, `scrollTo`, `getComputedStyle` and the rest; `instrumentForcedReads` in the probe), and logs each read of 1 ms or more with its stack, its style and layout parts (a `getComputedStyle` read of the same element first resolves style alone), the element read, and the DOM writes since the previous read (a `MutationObserver` whose records are taken at each read). The driver maps the stacks through `dist-profile`'s source maps and prints one row per read of 2 ms or more (the summary JSON has a row for every logged read in a timed step), marking those between a step's click and its mount; `<run>.forced-reads.json` keeps the full mapped stacks. A Timeline cannot do this: its style records carry no stacks. The wrappers resolve style earlier than the page would, so time the open without the flag. Every probe time is a whole number of milliseconds: `performance.now()` counts in 1 ms steps in the WKWebView, so a read logged at 0 took under 1 ms, and a sum of many small reads undercounts.
- **Which change dirtied the style a read paid for**, when its writes do not explain it: with `--forced-reads`, a read after an insertion of 50 nodes or more resolves style from the root down first (`staged`: `html`, `body`, the panel's `section`, its scroller, the element), so the cost lands on the first level that was itself dirty; `--watch <groups>` records non-DOM changes at each read (`sheets`, `fonts`, `events`, `state`, the default) and, opt-in, the root's state straight after a slow read (`after`), a root check around a step's first row insertions (`insert`), and a root check at every listener, observer, timer, React commit and panel render between a read and the first row insertion, logging the first that finds the root dirty with its stack (`bisect`). `--warm <panel[:lang],...>` (`--warm-rows`, `--warm-keep`) styles off-screen rows in a panel's classes before the click, and `--hold-wheel` keeps a passive `wheel` listener on `window` from startup. Never read `document.fonts.status` or call `document.getAnimations()` in a probe: both resolve pending style, and the cost leaves the read being timed (a 30 ms recalculation vanished from the open that way, 2026-12-08).
- **Output** goes to `temp/profile-reader/`: the probe's NDJSON events, the app's console, and a summary JSON per invocation. The tables sum each step; a per-delivery question (rebuilds in one `ResizeObserver` delivery) is answered by the NDJSON `resize` events' `rebuilds` field, and a step named `<step>-after` is the `--after-ms` window after text showed. A per-frame question (what fills the mount frame) joins events by time: a `longFrame` is logged by the rAF that ends it, so it spans `[t − ms, t]` from the previous rAF (on `reopen` that start is 6–15 ms before the click, so the span includes idle time, #100), and the mount frame is the one holding the `reader` commit with `phase: 'mount'` (the step table has no column for it: `mountedMs` is click to mount. A frame under `LONG_FRAME_MS`, 34 ms, logs no `longFrame`, so a click or mount frame with none containing it was 34 ms or less: that already passes a 40 or 50 ms gate, and the committed log decides such gates with no temporary probe (#118); only a threshold under 34 ms needs a log of every frame. The click and mount frames can be one frame, 10 of 24 reopens once the click frame's work was cut, #112). A join by time is good only to about 15 ms: an event's `t` is `performance.now()` when it is logged, while `longFrame`'s `ms` and `shown`'s `ms` come from rAF timestamps, and a rAF callback runs late when the frame is busy (medians of 5–6 and 12–13 ms before the resize frame, #135; 15 ms once, #118), and `t` counts whole ms, so a mark and the frame callback before it can share a value: place events in frames by their order in the NDJSON, which is execution order, and log each frame's end (#128's probe put pieces a `yieldFrame` separates into one frame both ways until it did); walks from line 0 are `rebuild` events with `from: 0` (#93). A `rebuild` event says where a walk started, never why or over what: `from` is `pendingMin ?? 0`, so a rebuild no resize started (an options change) also reads as `from: 0`, and a fix can move a later walk into an earlier one's slot (#99's measurement of page 0 took the place of the blank-row walk, with the same time and cost). Before reading a walk's cause off its position, log what it covered for one run of each version with temporary fields on the `rebuild` log: mounted rows, rows with text, `elementsCache` size.
- **Probe events nest, like Timeline records, so check whether one ran inside another before adding them.** A walk that runs in render (`useReaderPanels`' `getVirtualItems`/`getTotalSize`) is inside the `reader` commit's actual duration: the mount commit is walk set 1 plus 1–5 ms, and #91's "walks plus commit" counted it twice (#100). To split a commit's render wall time from its commit phase, pass `onRender`'s start and commit times through `reportReaderCommit`. The probe loads after `main.jsx`'s static imports, so it can wrap only globals the app reads at call time and can write, never one a library captured at module load (React's scheduler keeps its own `setTimeout` and message channel) or a non-configurable one (`__TAURI_INTERNALS__.invoke`: time IPC by wrapping `window.electronAPI`'s methods). A probe that throws at load logs nothing, and the run times out at 300 s with an empty NDJSON (#110). A temporary mark's data must not use the keys `t`, `step` or `kind`: `log` spreads the data after them, so a `kind` field renames the event (#114's warm-up calls logged as `chunk`, told apart from the engine's own `chunk` events only by `ms` against `runMs`).
- **A probe a later ticket will build on must outlive its restore: write `git diff -- src > temp/profile-reader/<ticket>-probe.patch` before restoring, and name the file in the resolution.** A resolution's prose is not enough to rebuild it from: #112 had to re-create #109's seeding + memo probe by hand across 18 files, since `git apply` of a saved patch would have taken seconds. Where a file has since shipped part of the probe, apply the rest with `--exclude=<file>` and port that file by hand (#135).
- **Idle before a step sets how fast its work runs, so an A/B whose arms differ in any wait before the timed work measures CPU warmth, not work.** After 1.5 s of idle the same row-position walks ran about 2× slower (#96), and any wait of tens of ms before the mount warmed it: a fetch of 14–30 ms, or a stray second settled-records read waiting ≈55 ms, each brought the reopen's mount frame from 90–103 ms to under 50 (#101; the mechanism is inferred). Give the control arm every `await` the probe adds except the one under test, and gauge speed by the per-walk time of walks both arms run identically, never a synthetic loop: the JIT ran 5M loop steps in 1–4 ms warm or cold. The same holds for an implementation of a probe: a probe's resolution records where each `await` sits among the calls around it, since moving `announceOpenBook` from before the first pages' fetch to after it moved the binding's apply next to the mount and put the open's mount frame back at 58–63 ms from 36–38 (#103). The same holds in reverse for a fix: cutting work before the mount cuts the warm-up too, so a cut can make the mount frame slower (the binding cut brought `isReading` from about 43 to 4–12 ms after the click, and the walks went from 12–21 to 12–29 ms, #112; inferred).
- **An engine call's event (`chunk`, `gloss`, `outline`) is logged when the call ends**: the call started at `t − runMs` and was asked for at `t − runMs − waitMs`, so place it in a frame by its start, never by `t` (#95).
- **Work deferred out of the mount frame by any task (`setTimeout(0)`, or `requestAnimationFrame` then a timeout) runs after the tasks already queued for the next frame, the page landings and `ResizeObserver` deliveries of the 75–100 ms frame after the mount, not one frame later.** Deferring the first window fill (#95) took its chunk out of the mount frame, but the frame got no shorter and openVia showed text ≈87 ms later with either wait; time a deferral's time to text before planning one.

## Cache Management

### Cache Invalidation

**After an edit: none.** An engine's lookups are fixed at `initialize` (the tries copy every entry, nothing writes them afterwards), so no engine cache can go stale from a dictionary edit, and the edit is invisible to translations until a rebuild (ADR-106). The per-dictionary invalidation that ran after every edit until 2026-10-20 cleared a memo in front of unchanged tries and changed no output — see `deleted-symbols.md`.

**Everything, on a reload**: a full invalidation is an engine rebuild (`reinitialize`, from Cmd+R or a binding change), which bumps `engineVersion` — the signal every holder of translated output (the Reader's chunk cache, its outline titles) listens to.

---

## When to Profile Performance

**Systematic approach to optimization:**

### Step 1: Confirm Performance Is Actually a Problem

```javascript
// Measure actual user-facing performance
const start = performance.now();
await translateText(sampleText);
const duration = performance.now() - start;
console.log(`Translation took ${duration}ms for ${sampleText.length} chars`);

// Diagnostic questions:
// - Is it slower than 1000 tokens/sec baseline?
// - Does it block the UI (>100ms without yielding)?
// - Do users complain about specific operations being slow?
```

**If NO to all questions**: Don't optimize. System is fast enough.

### Step 2: Identify the Bottleneck (Not Guessing)

```javascript
// Browser DevTools Performance tab:
// 1. Record profile during slow operation
// 2. Identify functions taking >10% of total time
// 3. Focus optimization ONLY on those functions

// Or use inline profiling:
console.time('dictionary-lookup');
const result = dictionaryManager.findMatches(text);
console.timeEnd('dictionary-lookup');

console.time('pattern-matching');
const patterns = patternProcessor.processTokens(tokens);
console.timeEnd('pattern-matching');

// Diagnostic question:
// - Which operation takes >50% of the time?
```

**A measurement here is invalid unless you prove the thing you meant to measure actually ran.** Seven confirmed ways it silently does not:

- **WASM does not run under vitest by default.** `src/test/setup.ts` mocks `translation_wasm_core.js` and Node `fetch` cannot load `file://`, so a profile shows the pattern phase as near-zero. The two `vi.mock`s at the top of `TranslationEngine.phase1.test.js` (the real module, `WasmSharedModule` reading `src/wasm/translation_wasm_core_bg.wasm`) load the real binary; with them, Pattern Matching was 251 of 268 ms (debug build, 2026-10-05).
- **Dev builds are debug WASM.** See `wasm-core/CLAUDE.md`'s Build Profile: `bun run dev` / `bun run tauri:dev` overwrite a release binary with a debug one.
- **A timing taken around an `await` is wall clock, so it includes whatever the main thread ran meanwhile, not just the work being timed.** `phaseProfiler` reported `Pattern Matching (WASM)` = 463 ms where the synchronous WASM work was 69 ms. `profile:reader`'s `chunkRunMs` was 3.3–4.0 s on a cold open against 0.8 s at boot for the same ≈57 chunks; the likely cause (inferred) is the open's ResizeObserver work running between hand-off and result. Treat either one as a ranking hint, never a CPU breakdown.
- **An engine call's wall clock is mostly its own timer waits, not work.** `translateWithSegments` yields with `setTimeout(0)` after every `PROGRESSIVE_BATCH_SIZE` chunks, and WebKit takes about 8 ms per yield even in a front window: a Reader window's 979 ms (median, 57 books) held about 99 yields and 149 ms of computing (#140). Before blaming or replacing a phase, time the call again with `setTimeout(0)` swapped for `queueMicrotask` in the probe. A hidden tab throttles the same yields without bound (a 304-character input took 12 s hidden, ~35 ms unthrottled), which looks exactly like an algorithmic cliff, so check `document.hidden` too.
- **A monkey-patch reaches only callers that look the patched thing up after it lands, through the same reference.** After a WASM rebuild vite serves HMR-busted module URLs, so a console `import('/src/wasm/…')` patches a copy nothing calls (and `isWasmPatternProcessorReady()` read from it reports `false` while WASM is fine); and `main.jsx` imports `App` statically, so React's scheduler has captured `setTimeout`, `queueMicrotask` and `MessageChannel` before the probe's dynamic import runs, and wrapping them in the probe timed nothing (#104): such a wrapper must be a module imported first in `main.jsx`. Always assert the hook fired before trusting a run.
- **A UI latency (tab switch, click-to-paint) splits into React vs browser with a probe**: `performance.now()` in the event handler, a `useLayoutEffect` for the commit, two nested `requestAnimationFrame`s for the frames. A small commit with a large frame gap is browser work on DOM size, not React. In 2026-10, Rules showed commit 7 ms and frame1 237 ms with 22k nodes, fixed by virtualizing. The WebKit inspector's Timeline could not export a recording over that DOM, so the probe was the tool that worked.
- **A gap no probe covers is located by queue lateness, not by more timers.** Queue a microtask at each candidate point and log how late it runs: a late one means a job was already queued ahead of it, so moving the probe brackets where that job enters (#104 placed two 14–23 ms jobs at the end of stale fill loops this way). A `<Profiler>`'s actual duration is render time only; React's own flushes run as `queueMicrotask` callbacks.
- **An exported WebKit Timeline's JavaScript samples cannot all be placed in time.** A recording's JSON keeps them in `recording.samples[0].stackTraces`, oldest first, but the first 2,053 had `timestamp: 0` in both the 2026-12-07 (of 2,989) and 2026-12-08 (of 2,433) exports. A filter by time window silently drops them: the open window read as 0 samples. Group untimestamped samples by their bottom stack frame (the task they ran in), not by time. Their positions are those of the served files: in a dev build match frames by function name, and in the minified profile bundle map them back through `dist-profile/assets/*.js.map` with `@jridgewell/trace-mapping`'s `originalPositionFor` (the frame's `expressionLocation`, column − 1). Recording screenshots adds main-thread work of its own. The records (`recording.records`) keep their times: `microtask-dispatched`, `timer-fired` and `garbage-collected` entries tell one long microtask of JavaScript from a GC pause (#104).

Driving the engine outside the native app (needed for browser profiling): the app's own dictionary load goes through Tauri `invoke` and fails with "All 6 dictionaries failed to load" — expected, ignore it. Construct `TranslationEngine` directly and `fetch()` dictionary copies staged under `public/`. Verify output equality on `result.translatedText` only: hashing the whole result is not a valid check, because `semanticArrays` is ordered by chunk completion order and varies between runs.

**Timing code the app does not have yet (native Rust, a new IPC shape) in the real WebView** takes a throwaway Tauri app under the gitignored temp folder, not a change to this one (#140). Give it its own `identifier`, so it never touches app data and runs beside the deployed app; bundle today's engine into its page with a release WASM build, so both arms share one WebView; let it write its results and quit by itself. Build with `RUSTFLAGS=` set empty, because `.cargo/config.toml` applies `-D warnings` to every crate below the repo root, and with tauri's custom-protocol feature, or a plain `cargo build` looks for a dev server. Delete its build folder after.

### Step 3: Verify Optimization Impact

```javascript
// Measure before and after with SAME input:
const iterations = 100;
const before = performance.now();
for (let i = 0; i < iterations; i++) {
  oldImplementation(sampleData);
}
const baselineTime = (performance.now() - before) / iterations;

// After optimization:
const after = performance.now();
for (let i = 0; i < iterations; i++) {
  newImplementation(sampleData);
}
const optimizedTime = (performance.now() - after) / iterations;

const speedup = baselineTime / optimizedTime;
console.log(
  `Speedup: ${speedup.toFixed(1)}x (${baselineTime.toFixed(2)}ms → ${optimizedTime.toFixed(2)}ms)`
);

// Diagnostic questions:
// - Is speedup >1.5x? (worth keeping)
// - Is speedup <1.2x? (not worth added complexity)
```

**Benchmarking WASM against its JS twin.** Run the script as `MODE=test bun run x.mjs` (JavaScriptCore, the app's WKWebView engine; it imports repo `.ts` directly, Node cannot) and call `initSync({ module: readFileSync('src/wasm/translation_wasm_core_bg.wasm') })` from `src/wasm/translation_wasm_core.js`, then `new` the Rust class; cross-check on V8 only where Node can import it. Time the wrapper's whole path (JSON in/out, `JSON.parse`, result mapping), not the bare export. Use real call counts (the processor's own stats) and real novels from `~/Downloads/_FICTION`, not synthetic text, so the boundary-crossing cost is weighed at its real frequency. To diff final engine output between two implementations, copy the setup of `TranslationEngine.phase1.test.js` (real binary via its two mocks) into a temporary `src/**/*.test.js`, load the production dictionaries read-only (`dangerouslyDisableSandbox`), patch the wrapper method per mode, and run a same-mode control: `segments` ids and order differ between two identical runs (parallel chunk completion), so compare `translatedText`. ADR-073, ADR-078 and ADR-079 are the worked examples.

**Sizing an engine call's real inputs.** Put a throwaway test under `src/utils/__tests__/` that loads the real WASM (the two `vi.mock`s at the top of `TranslationEngine.phase1.test.js`), initializes the engine with the production dictionaries, replaces the method with a recorder that then calls the original, and runs `translateWithSegments` over library windows; write the result to a file and delete the test. Do not `vi.mock('../logger')` with a partial object: `logger.debugIfSlow` is called in the translate path. Round 16 found `resolveGlobalConflicts` sees 3 candidates per call at the median (17 at most, 6,728 calls), which no synthetic array would have predicted (ADR-083).

### Common Profiling Targets

- **WASM boundary crossings**: Count calls, batch operations
- **Dictionary lookups**: Measure trie traversal, check O(k) vs O(n) complexity
- **Token array operations**: Profile slice/map/filter chains
- **DOM manipulation**: Measure render blocking, use virtualization thresholds

### Prevention Strategy

- Profile BEFORE optimizing (never guess bottlenecks)
- Measure actual speedup (feelings lie, numbers don't)
- Only optimize if >1.5x speedup possible (complexity has cost)
- Keep simple implementation if "fast enough" (<100ms, no UI blocking)

**Archive**: See `be492346:docs/archive/pattern-optimization/` for real-world profiling examples (hash map cloning: 40-60% speedup, string allocation: 30-40% speedup, verified via measurement).

---

## Memory Leak Prevention

**Every accumulator that grows per-translation or per-interval needs a size cap and an explicit teardown at the site that creates it.** A cleanup pass bolted on elsewhere does not count — it drifts out of sync with the thing it is cleaning, and the accumulator is unbounded in the window between them. Four accumulator kinds appear here; the generic JS half (store the interval id, clear it in `destroy()`, evict oldest on insert since `Map` iterates in insertion order) is not repeated below, only what is project-specific.

| Accumulator                   | Cap                                                                                  | Owner               |
| ----------------------------- | ------------------------------------------------------------------------------------ | ------------------- |
| Proper-noun translation cache | 10,000 entries                                                                       | `TranslationEngine` |
| localStorage-backed caches    | proactive cleanup at 4MB of the ~5MB quota (count key+value as UTF-16, 2 bytes/char) | translation cache   |

Timers follow the same rule: every `setInterval`/`setTimeout` needs its id stored and cleared in a teardown that React's effect cleanup actually calls (`useEffect(() => () => x.destroy(), [])`). `Translator.jsx`'s `highlightScrollTimeoutRef` is the live example — a ref cleared in its own effect cleanup.

Historical impact, for calibration on whether a regression here matters: long sessions went 50MB → <10MB (timer cleanup), dictionary switching 20-50MB → <5MB (bounded collections), translation cache 12.6MB → <5MB (quota monitoring).

---

## Failed Patterns (Avoid)

### Architectural restructuring

- Two-phase translation: 63% clickable coverage (vs 100%)
- Separated concerns: Position mapping failures, metadata loss
- Hierarchical processing: Circular references, coordination failures

### Speculative optimization without profiling

- Complex caching system: 1,500+ lines, 0% measurable benefit
- Background processing: Multiple intervals/workers caused lag instead of helping
- WASM memory conflicts: Complex state management triggered unsafe memory access

**Root cause**: Premature optimization without profiling actual bottlenecks. Existing simple cache already provided sufficient performance (1034-7500 tokens/sec).

### WASM full 5-phase engine attempt (Phase 6-7, 2024)

- Complete 5-phase WASM engine (1,951 lines)
- Dictionary lookups returned zero matches (serialization issues across all phases)
- Example: "那三个乞丐" → "Na tam cá khất cái" (character-by-character) instead of "Na ba cá ăn mày" (correct phrases)
- Resolution: Removed, kept focused WASM acceleration (number processing, pattern matching; the Rust lookup index went later, ADR-108)

### WASM pattern matching success (January 2025)

- Isolated pattern matching only (not full pipeline): 10-50x speedup, complete parity, production-ready
- Key difference: Focused acceleration vs full translation pipeline prevented serialization issues

**Archive**: See `be492346:docs/archive/migrations/WASM_REMOVAL_MIGRATION_GUIDE.md` for complete WASM engine removal details.

---

## Related Guides

- [Architecture Guide](./architecture.md) - Execution paths, semantic arrays, token contracts
- [Development Guide](./development.md) - Development guidelines, logging, testing
- [Troubleshooting Guide](./troubleshooting.md) - Common issues and solutions
