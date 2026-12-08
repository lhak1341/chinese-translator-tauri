# Performance Guide

This guide covers performance monitoring, optimization strategies, cache management, and memory leak prevention.

---

## Performance Monitoring

### Check Real Memory Usage

```javascript
window.performanceDashboard.getStats(); // avgTime, totalOperations, opsPerSecond
// Healthy: 10-20% usage
// Warning: >30% usage indicates actual memory pressure
// False alarm: Memory warnings with <20% usage = baseline comparison errors
```

### Check Cache Performance

```javascript
window.performanceDashboard.checkCachePerformance();
// Expected: >70% hit rate
// Problem: <70% = content variation, similarity threshold too high, cache size too small
```

### Analyze Performance Baselines

```javascript
window.performanceDashboard.getHealthReport();
// Status: healthy (🟢), warning (🟡), critical (🔴)
// Shows: totalBaselines, recentAlerts, criticalAlerts, recommendations
```

**Common patterns:**

- **False memory alerts** (1.3-2.0x baseline): Startup vs runtime baseline comparison - check real heap first
- **Actual memory leaks** (segments sustained >100): Cleanup thresholds not triggering
- **Cache degradation** (<70% hit rate): Content variation or configuration issues
- **Processing slowdown** (1.2-1.5x baseline): WASM fallback, dictionary loading delays, DOM bottlenecks

---

### Time the Reader in the real app

`bun run profile:reader [open|boot|scroll]` (`scripts/profile-reader.mjs`) builds a profile bundle (release WASM, `vite build --mode profile` into `dist-profile`, React's profiling build), serves it with `vite preview` on 5174, launches it under `tauri dev --release`, keeps the window in front for the whole run (an occluded WKWebView throttles timers and pauses `requestAnimationFrame`), quits it when the scenario ends and prints a table per step: time to translated text, frames over 34 and 50 ms, React commits, and engine time per kind of call. Use it for before-and-after timings of any Reader change; compare a step only against itself on the same machine and load, with the same flags: the "before" is a same-session run of the old code (write `git show <base>:<f>` over each changed source file for one run, then restore), and an old run in `temp/profile-reader/` counts only if its summary's `options` match, since most there are `--forced-reads` or `--hold-wheel` variants (#90 found no clean baseline among 46).

- **Scenarios.** `boot` times the launch, with the app reopening `--book` (default 大唐双龙传). `open` also goes Back, opens `--via` (疯狂的多塔), then opens the book and reopens it. `scroll` scrolls the Translation panel at `--speed` px/s and counts the frames that still showed Chinese. `--runs n` repeats the whole launch, and `--skip-build` reuses `dist-profile` as built: after an edit to the probe or any `src/` file it runs the old code without a word (a `--timeline` run came up with no banner), so rebuild.
- **Quit the deployed app first** (the script refuses while it runs): both share `books.json` and `config.json`. The script sets `lastBook` to the measured book, and opening and scrolling move reading positions, so it copies both files before each run and writes the copies back afterwards, Ctrl-C included. Run it outside the sandbox.
- **"Translated text shown"** is the first frame in which every visible Translation-panel row with text holds Vietnamese (`translatedTextShown` in `src/profiling/readerProbe.ts`). `boot` counts from page load. Each step keeps recording for `--after-ms` (3000) after that, and the frame columns include that window, except `framesOver50BeforeShown`.
- **The hooks in shipped code do nothing without the probe.** `ProfilingHooks.ts` reads `globalThis.__readerProbe`, which only the profile bundle installs (`main.jsx` imports the probe when `import.meta.env.MODE === 'profile'`, a branch every other build drops). `createReaderEngine` reports each call's queue wait and run time, and a `<Profiler>` around `BookReader` in `ReaderTab` reports commits, which React times only in a profiling build; a second one around `ChapterPanel` in `BookReader` reports that panel's renders apart (`chapterRenders`). `useReaderPanels` hands each panel's virtualizer to `reportVirtualizer`, and the probe logs every rebuild of its row positions (rows walked from the first changed row to the end of the book) and times each `ResizeObserver` delivery to a panel, which it gets by replacing `ResizeObserver` before the app starts; a second table per run sums both per step and panel.
- **Rank costs from this harness, never from a debug-build Timeline**, which inflates some work far more than other work: `ChapterPanel` looked heavy in the debug Timeline and measured ≈50 ms per open here (2026-12-07).
- **A WebKit Timeline of the measured open**: `--timeline` builds the app with tauri's devtools feature (a release build has no Web Inspector otherwise), stops re-fronting the window so the inspector can be used (undock it and keep it beside the window, never over it), waits for a click on an orange banner before the measured open so a person can start recording, and leaves the app running at the end until it is quit, so the recording can be exported. The probe marks `click`, `mounted`, `longFrame` and `shown` with `console.timeStamp` (`<step>:<kind>`), so the export's `recording.markers` line up with the NDJSON. Recording inflates the open (mount 302 ms against 113–199 ms, 7 frames over 50 ms before text against 2; 2026-12-08), so read a recording for what fills a frame, never for how long it takes. `composite` records enclose script tasks (a 39 ms one held a 24 ms microtask), so add up script and style/layout records as main-thread time, never `composite`. The export's records (`recording.records`: tasks, style recalculations, layouts) carry times; its JavaScript samples mostly do not (see above).
- **What forces a style recalculation or layout**: `--forced-reads` wraps every DOM read that can force one (`offsetHeight`, `scrollHeight`, `clientWidth`, `getBoundingClientRect`, `scrollTo`, `getComputedStyle` and the rest; `instrumentForcedReads` in the probe), and logs each read of 1 ms or more with its stack, its style and layout parts (a `getComputedStyle` read of the same element first resolves style alone), the element read, and the DOM writes since the previous read (a `MutationObserver` whose records are taken at each read). The driver maps the stacks through `dist-profile`'s source maps and prints one row per read, marking those between a step's click and its mount; `<run>.forced-reads.json` keeps the full mapped stacks. A Timeline cannot do this: its style records carry no stacks. The wrappers resolve style earlier than the page would, so time the open without the flag. Every probe time is a whole number of milliseconds: `performance.now()` counts in 1 ms steps in the WKWebView, so a read logged at 0 took under 1 ms, and a sum of many small reads undercounts.
- **Which change dirtied the style a read paid for**, when its writes do not explain it: with `--forced-reads`, a read after an insertion of 50 nodes or more resolves style from the root down first (`staged`: `html`, `body`, the panel's `section`, its scroller, the element), so the cost lands on the first level that was itself dirty; `--watch <groups>` records non-DOM changes at each read (`sheets`, `fonts`, `events`, `state`, the default) and, opt-in, the root's state straight after a slow read (`after`), a root check around a step's first row insertions (`insert`), and a root check at every listener, observer, timer, React commit and panel render between a read and the first row insertion, logging the first that finds the root dirty with its stack (`bisect`). `--warm <panel[:lang],...>` (`--warm-rows`, `--warm-keep`) styles off-screen rows in a panel's classes before the click, and `--hold-wheel` keeps a passive `wheel` listener on `window` from startup. Never read `document.fonts.status` or call `document.getAnimations()` in a probe: both resolve pending style, and the cost leaves the read being timed (a 30 ms recalculation vanished from the open that way, 2026-12-08).
- **Output** goes to `temp/profile-reader/`: the probe's NDJSON events, the app's console, and a summary JSON per invocation. The tables sum each step; a per-delivery question (rebuilds in one `ResizeObserver` delivery) is answered by the NDJSON `resize` events' `rebuilds` field, and a step named `<step>-after` is the `--after-ms` window after text showed.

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
- **A background tab throttles timers**, and the engine yields between batches, so wall-clock inflates without bound (a 304-char input measured 12 s hidden vs ~35 ms unthrottled) and looks exactly like an algorithmic cliff. Check `document.hidden` before believing any wall-clock number. The throttle-immune measure is the sum of _synchronous_ `WasmPatternProcessor.processTokens` durations.
- **Monkey-patch instrumentation silently misses after a WASM rebuild:** vite then serves the app HMR-busted module URLs, so a console `import('/src/wasm/…')` returns a _different module instance_ than the engine uses — the patch lands on a copy nothing calls, and `isWasmPatternProcessorReady()` read from that copy reports `false` while WASM is fine. Always probe with a tiny translate and assert the hook fired before trusting a run.
- **A UI latency (tab switch, click-to-paint) splits into React vs browser with a probe**: `performance.now()` in the event handler, a `useLayoutEffect` for the commit, two nested `requestAnimationFrame`s for the frames. A small commit with a large frame gap is browser work on DOM size, not React. In 2026-10, Rules showed commit 7 ms and frame1 237 ms with 22k nodes, fixed by virtualizing. The WebKit inspector's Timeline could not export a recording over that DOM, so the probe was the tool that worked.
- **An exported WebKit Timeline's JavaScript samples cannot all be placed in time.** A recording's JSON keeps them in `recording.samples[0].stackTraces`, oldest first, but the first 2,053 had `timestamp: 0` in both the 2026-12-07 (of 2,989) and 2026-12-08 (of 2,433) exports. A filter by time window silently drops them: the open window read as 0 samples. Group untimestamped samples by their bottom stack frame (the task they ran in), not by time. Their positions are those of the served files: in a dev build match frames by function name, and in the minified profile bundle map them back through `dist-profile/assets/*.js.map` with `@jridgewell/trace-mapping`'s `originalPositionFor` (the frame's `expressionLocation`, column − 1). Recording screenshots adds main-thread work of its own.

Driving the engine outside the native app (needed for browser profiling): the app's own dictionary load goes through Tauri `invoke` and fails with "All 6 dictionaries failed to load" — expected, ignore it. Construct `TranslationEngine` directly and `fetch()` dictionary copies staged under `public/`. Verify output equality on `result.translatedText` only: hashing the whole result is not a valid check, because `semanticArrays` is ordered by chunk completion order and varies between runs.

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
