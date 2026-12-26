# Gotchas Reference

Pitfalls confirmed across development sessions in this repo, grouped by area. Each entry states a rule; the specific symbols under it are examples that make the rule recognisable, not the rule itself.

Deleted symbols live separately, in [deleted-symbols.md](deleted-symbols.md) — check there before recreating anything that looks missing.

## Environment / Tooling (Edit, Bash)

**An edit can do less than asked without an error, so grep the result.**

- Non-ASCII text in `old_string` (Vietnamese diacritics, curly quotes beside a `\uXXXX` escape) can fail to match though `Read` shows the same bytes. Don't retry a third time: leave that line out of `old_string` and patch it alone.
- `replace_all` skips near-identical blocks that differ only in indentation. Blocks over ~100 lines fail outright; rewrite those by line index in `python3`.
- `sed -i ''` once changed nothing and exited cleanly (2026-09-07).
- An empty replacement also deletes the newline right after the match, so the next line joins this one: a `#[derive]` ended up inside the comment above it (2026-12-23). Include the newline in the match and write it back.
- A file holding a literal NUL byte (`DictionaryEntrySanitizer.test.ts`, `configValidation.ts`; `grep -rlP '\x00' src` lists them) is binary to Edit and `git diff`: edit with `perl -i -pe`, read the change with `git diff --text`.

**macOS text tools compare by locale, and in `en_US.UTF-8` different Chinese words count as equal, with no error.** `awk '$1=="出"'` also matches `现在` and `三人`; `uniq` and `sort -u` drop distinct words (2026-12-22). Prefix `LC_ALL=C`, or count and compare Chinese text in `python3`. `grep -F` is safe.

**Rust dependency checks:** `cargo-outdated` and `cargo-audit` aren't installed. `cargo update --dry-run --verbose --manifest-path <crate>/Cargo.toml` lists what would move and the majors it holds back. For advisories: `cargo install cargo-audit --locked --root <scratchpad>` (150 s), then `cargo-audit audit --db <scratchpad>/db --file <crate>/Cargo.lock` per crate; `bun audit` covers npm only.

**Reclaim disk space with `cargo sweep --time <days> <crate-dir>` (a positional path, no `--manifest-path`), not `cargo clean`**, which forces a full rebuild. `bun run deploy` already sweeps at 7 days.

**Repo-wide search: use `git grep`, never `grep -r` from the root** — it descends into `wasm-core/target` and `src-tauri/target` (gigabytes) and ran past the 120 s timeout; `git grep` (and `rg`) also skips what is gitignored, so name those paths explicitly: the `src/wasm/` output, and `.claude/`, whose skills read engine fields and methods (`grep -rnF <symbol> .claude` before calling a caller sweep complete). `prettier --check docs` fails on the unformatted `docs/prototypes/candidate-finder-panel.html`, so check the files you touched by name.

**To find the places that lack a guard, or that restate a rule by hand, search for what it is about, in every spelling, never for the guard or one idiom.** Counting Enter handlers without an input-method check by `229` and `=== 'Enter'` missed `case 'Enter'` and `!== 'Enter'`; a review listed four hand-made `includes('X')` tests and missed the `/[A-Z#]/` that coloured the table. Search the bare literal and read every hit. Then list the callers of the rule's owner before rewriting a copy: one may already be the function you are about to write (the Add form already coloured variables correctly, and fixing the table's copy wrote the same loop twice).

**Look a dictionary entry up by its key alone: `rg -cF '"一时间"'` over the production folder, leaving out `*.trie.json`.** Most values are objects and some are bare strings, so a pattern that expects `"key": "text"` finds nothing for an entry that is there (#169's two entries, 2026-12-24). Search for a key you know exists beside it before saying one is missing.

**Bun dependency traps:**

- `minimumReleaseAge` in `bunfig.toml` is off by default and takes **seconds**; exemptions go in `minimumReleaseAgeExcludes` (plural).
- Peer-range breaks appear only as `warn: incorrect peer dependency` in the `bun install` output, with exit 0: read it after a bulk update.
- `bun update` and `bun audit fix` trust the ranges recorded in `bun.lock`, not the published ones, so a fix can be "blocked by a dependent's range" that npm no longer declares. Compare with `npm view <pkg>@<version> dependencies`; if they differ, delete `bun.lock`, run `bun install` and the full checks (12 advisories to 0, 2026-12-10).

**Stay on TypeScript 6; `bun outdated` lists 7 as Latest and it breaks lint.** `typescript-eslint` caps its peer range at `<6.1.0` (rechecked 2026-12-10), and `type-check:ratchet` reports new errors under 7.0.2 while plain `type-check` passes. Revisit once `npm view typescript-eslint peerDependencies` allows 7.

**A report or artifact made for the user goes in `temp/` (repo root, gitignored)**, not the OS `$TMPDIR` a skill may name.

**Ad-hoc scripts that import `src/` modules (benchmarks, importer scans): run them with `bun script.mjs`, not `node`** — src imports use `.js` specifiers for `.ts` files (`../logger.js` is `logger.ts`), so node dies with `ERR_MODULE_NOT_FOUND`. Put the script in the scratchpad, not the repo, and import by absolute path. A plain module with injected deps (`createDictionaryStore`, `matchHotkey`) runs there as it is, which is the quickest way to reproduce an ordering or logic claim before it goes into a review card.

**To prove an engine change behaviour-preserving, diff its output before and after.** `bun script.mjs` cannot run the engine's WASM path; a throwaway vitest can, if it undoes the suite's WASM mock the way `TranslationEngine.phase1.test.js` does (`importOriginal` for `translation_wasm_core.js`, and a `WasmSharedModule` that reads the `.wasm` bytes), so it covers phase 1 too. Write one that dumps `[value, translated, translationSource]` per token to the scratchpad, run it, edit, run it again, `diff` the dumps, and delete the test. Production dictionaries read fine in the default sandbox (verified 2026-10-10: `ls`, `python3`, vitest `fs`); reach for `dangerouslyDisableSandbox` only after an EPERM.

**Comparing two WASM builds, or timing a `wasm-core` change:** use the `corpus-ab` skill (`.claude/skills/corpus-ab/`). A bump of `wasm-core/Cargo.lock` or of `wasm-pack` itself is such a change: 0.15.0 and 0.15.1 built different binaries from the same source (output identical over 35,583 calls, 2026-12-10).

**A fresh `git worktree` lacks the gitignored output the checks read, and each fails as if the change were wrong.** Don't reach for `--no-verify`; supply:

- `node_modules` (lint-staged dies with `ENOENT`): `bun install`, or symlink the main checkout's and `rm` the link before `git worktree remove`.
- `src/wasm/` (`TS2307` on `translation_wasm_core.js`): `cp -R <main checkout>/src/wasm/. <worktree>/src/wasm/`.
- `src-tauri/target` and `wasm-core/target` (`check-doc-claims` reports this file's paths as missing): `mkdir -p` both.

The reverse hides a failure: a doc naming a gitignored path passes `lint:docs` here and fails on CI. Add the path to `IGNORED_DIRS` in `scripts/check-doc-claims.ts`.

**Expected `bun run deploy` output, none of it an error:** the PostCSS "did not pass the `from` option" warning, "chunks larger than 500 kB" (`build.chunkSizeWarningLimit`), and two `INEFFECTIVE_DYNAMIC_IMPORT` notes (`WasmPatternProcessor.js` is also imported statically). A `configLoader: 'native'` warning means a new `__dirname` crept into a Vite config; use `import.meta.dirname`.

## JavaScript / TypeScript

**Synchronous WASM cannot be timed out with `Promise.race()`**: the call blocks the thread and its value settles first, so the timeout never fires. Only a Web Worker could interrupt it. Do not add a timeout wrapper.

**When authoring a pattern, put a literal between two variables.** With adjacent ones the first takes its shortest cached name, whatever the second then needs (`wasm-core/CLAUDE.md`, "Variable-before-variable span").

**JSX in utils:** `src/utils/` files returning JSX must use `.tsx` extension — TypeScript gives misleading parse errors (`')' expected`, not "JSX not supported") otherwise. Do NOT include `.tsx` in import paths; `allowImportingTsExtensions` is off.

**Dynamic JSON imports:** Never use `import(path, { assert: { type: 'json' } })` — Rolldown silently fails to rewrite the path in production. Use a static `import data from '...json'` at the top of the file.

**A regex character class cannot express Unicode intent — it matches code units, and the gap is silent.** Two instances, both corrupting text with no error:

- **Line terminators**: LINE SEPARATOR (U+2028) and PARAGRAPH SEPARATOR (U+2029) are ECMAScript line terminators; stored as literal characters in a JS/TS file they break the regex literal itself. Write them as `\u2028`/`\u2029` escapes in character classes.
- **Surrogate pairs**: `[\uD800-\uDFFF]` matches every UTF-16 surrogate code unit, including both halves of a valid pair, so a plain char-class sanitizer deletes emoji and astral-plane characters from anything it touches. Paired and unpaired are indistinguishable without lookaround — use `[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]`. Seen once: every dictionary entry holding an emoji was corrupted on save.

Check what a non-ASCII character-class range matches against a real fixture before shipping it, rather than reasoning about the range.

**Swapping `||` and `??` changes behaviour: list the falsy values that can reach the operator first.** `||` replaces a meaningful `0` with the default (seen twice, in numeric limits). `??` after `cond && value` stops at the `false` a failed `cond` returns: write `cond ? value : undefined` first (`useDictionaryEntryForm.ts`).

**Leave out an unused catch binding (`catch {}`)**: `catch (_)` warns, since `eslint.config.js` exempts `^_` for variables and arguments only.

**Compare typed text with file-derived text only after `normalize('NFC')` on both sides (2026-11-08).** macOS stores filenames decomposed (NFD: `a` + U+0300) while keyboard input is composed, and `includes` treats them as different strings: 54 of 55 titles in `books.json` are not NFC, so the Bookshelf filter returned nothing for "Tà" against "Tào tặc" (`Bookshelf.tsx`'s `fold`). A new search box over a title or path needs the same; the Dictionary and Rules filters were not checked (inferred, unverified).

## Types / Imports

**Import from the file that _declares_ a symbol, not the file you saw using it**, or it fails with `TS2459: declares 'X' locally, but it is not exported`; grep `^export .*<name>` first, and never redeclare one in a component. Often missed: `AppConfiguration` → `src/types/ComponentTypes`; `ThrottledStreamingState` → `UITypes.d.ts`; `DictionaryEntryMetadata`, `MoveEntryData`, `EditingEntryData` → `DictionaryTypes.ts`; `SemanticArrays` → `src/types/SemanticTypes`; `getDictionaryLabel` → `DictionaryLabels`.

## Rust / WASM Backend

**Compare text lengths with `.chars().count()`, never `.len()`**: `.len()` is bytes, 3 per Chinese character, and silently mis-ranks mixed-script text.

**`HashMap` iteration order is random**: substituting several variables into a template sorts the keys by length, longest first (`build_result` in `matcher.rs`).

**Tauri command guards are per-function: a new command starts with none of them.** Copy the set from the sibling of the same shape in `dictionary_commands.rs`, and when adding a guard to one, check the others. `src-tauri/CLAUDE.md` has the details.

- Writes user-supplied JSON, as `save_dictionary` does: `MAX_JSON_SIZE_BYTES` on the string before writing.
- Iterates ZIP entries, as `import_dictionaries` does: skip `.trie.json`, and cap the read with `.take()`. The size the archive reports is attacker-controlled, so `file.size()` is only a pre-check.
- Returns dictionary ids, reads included, as `list_proper_nouns_dictionaries` does: `validate_dictionary_id()` on each.

**A benchmark rots silently**: nothing notices when its baseline stops being what production runs. Check its inputs and methods against the real call path before trusting a number.

**To time one thing in a `wasm-core` bench, swap its `main` for a while**: `harness = false` means `cargo test --bench <name>` runs no `#[test]`, only the whole criterion suite. Replace `criterion_group!`/`criterion_main!` with a plain `fn main()` that does the one measurement, run `cargo bench --bench <name>`, then restore the file.

## Testing Gotchas

### Running tests

**Before trusting a result, check that the run was whole and alone.**

- **Whole:** compare the summary's `Test Files` with `find src -name '*.test.*' | wc -l`. A single file is `bunx vitest --run <path>`.
- **Alone:** never start a second full run while one is going (a run left behind by a timeout counts): the two reported `227 passed (227)` of 237. Edit nothing meanwhile either, since vitest reads source as it goes.
- **Finished:** a trailing `&` inside a `run_in_background` call completes the task when the wrapper exits, while vitest still runs. Leave it off.
- **Named:** a piped summary can say `1 failed` with no test name. Send `--reporter=verbose` to a file and grep `^ *Tests |^ FAIL`; `Error:` also matches noise from deliberate-failure tests.
- **A lone failure in a file you didn't touch is load flake** (a 5000 ms timeout, "Unable to find an element"): rerun that file alone, where a real failure reproduces. `DictionaryScalability` asserts wall-clock ratios, so it is flaky by construction.
- **A hang is most likely an infinite render loop**: a dep on a whole hook-return object (`useVirtualScrollRange` builds a new one each render) instead of the stable field it reads (`scroll.scrollToTop`).

**A throwaway probe test goes under `src/`** (vitest's `include` is `src/**/*.{test,spec}.*`; elsewhere it finds "No test files"). Name it `Zz*`, run it with `--reporter=verbose` (the default reporter drops a passing test's `console.log`), and delete it. A prototype that has to outlive the session goes in `temp/<name>/` instead, with its own vitest config that imports the root one and sets `test.include` to that folder, run with `vitest --run --config`; `scripts/explain/` is the tracked example. Set `include` on the merged config, not through `mergeConfig`: that joins lists, so the whole suite runs too, and a wrapper that hides vitest's output hides it (`bun run explain` took 61 s instead of 4).

**A script's test lives under `src/` too, and cannot import a script that runs on import** (`scripts/profile-reader.mjs` calls `main()`): put the logic in a pure module beside it (`scripts/profile-gate.mjs` and `scripts/profile-summary.mjs`, tested in `src/profiling/__tests__/`).

### Type and lint checks

**A green `type-check` covers only the TypeScript outside tests.** Tests and JavaScript are checked by `type-check:ratchet`, loosely for JS (a value from an untyped object is `any` and passes), and it drops errors in `scripts/`: after editing a script a test imports, run `bunx tsc --noEmit -p tsconfig.test.json | grep '^scripts/'`.

- **It reads `src/wasm/*.d.ts`, which only a WASM rebuild refreshes.** After changing a `#[wasm_bindgen]` signature it reports `TS2554` on a call that is already right; `bun run test` rebuilds first.
- **The ratchet keys an error by its full message**, so a change can reword an old one into a "new" one (`and 11 more` to `and 12 more`). With file, code and count unchanged, rename that key in `.type-ratchet-baseline.json`; never regenerate the baseline, which would hide a real increase.
- **It counts repeats of an error too, so a new test copying its neighbours' style can fail it.** In a file with baselined errors, another `renderHook` around the same untyped `vi.fn()` is one more. Type the double in the new test (`vi.fn(async (_: string) => {})`) and leave the old ones: a count that falls exits 1 as well.
- After editing the callbacks or batch sizing of `translateWithProgressiveBatches`, translate one long text for real: only its chunk-offset arithmetic is pinned.

**`bun run lint` enforces a warning count; it does not list warnings.** Nearly every rule is `warn`, so `eslint .` exits 0, while `scripts/lint-ratchet.mjs` fails when the count moves either way from `.lint-baseline.json` (lower it with `bun run lint:baseline`). `bun run lint:full` lists them. To find the one you added, run `bunx eslint -f json` on the file and on `git show HEAD:<file>` (`--stdin --stdin-filename <file>`) and diff the (`ruleId`, line text) pairs. One on a line you didn't edit usually means a JSDoc block now sits on another function. The commit hook also fails on a new warning in a test, such as `exhaustive-deps` in a mock: restructure the mock.

### Where things live

- **Test placement: check the siblings first.** `src/utils/` is mostly flat (`src/utils/__tests__/`, for modules in `pattern/` and `highlighting/` too), but `dictionary/`, `performance/`, `reader/` and `ui/` have their own `__tests__`. `src/components/` nests per subdirectory; only root-level components use `src/components/__tests__/`.
- **Shared fixtures:** `test-fixtures/` for `wasm-core` with `src` (`include_str!` and a static JSON import), `src/test/fixtures/` for `src-tauri` with `src` (ADR-060).
- **A guard test that scans source imports `src/test/sourceScan.ts`** (`productionSources`, `stripComments`), never its own walker or comment regex; five copies had disagreed. `stripComments` takes a `//` inside a string for a comment. Each guard still needs its own liveness test, since a scan that finds nothing looks like success.
- **Never delete `src/test/setup.ts`**: it is vitest's `setupFiles`.

### Can this test fail?

**Break what a new or moved test guards, once, and watch that test fail** for the reason it names; the `test-pins` skill has the procedure. Ways a check here passed whether or not the behaviour worked:

- **The wait was already satisfied.** `waitFor(() => !loading)` resolves at once, since it retries only when the callback throws: put an `expect` inside. A loose `findByText` matches the state before the input took effect, and resolves at commit, before passive effects run: wait for exactly what the next assertion reads.
- **Something else gives the same answer**, above all when asserting an absence. A "no tick for a fiction target" test never failed because its books earned no tick in any target (2026-12-22); the Dictionary table's switch test passed without the `key` until its two dictionaries shared their sources. An ADR's example does it too once its dictionary entry is gone: ADR-116's `吸血鬼的祭品` read the same with the guard off, so run each example with the rule off first (2026-12-22).
- **The expected value is built from the list under test.** The backup contents test took its files from the same constant the backup did, so a forgotten file was missing on both sides. Write the expected values out by hand once, or derive them from a list that cannot be incomplete.
- **The input went missing.** `--gate` judged "no frame over 50 ms" and still passed after the probe's event was renamed. Require evidence that something was recorded (`framesRecorded` in `scripts/profile-gate.mjs`), and assert that an external fixture exists, with an explicit opt-out (`SKIP_READER_CORPUS_TESTS`).
- **The fixture never reached the case**: `《“你` merges into one chunk, so a test written for two empty chunks ran on none. Assertions inside an `if`, or in arms that assert opposite things, hide the same gap. So does timing: a "waits its turn" test started its reader before the half-done write had landed, and read clean files with the queue or without it. Assert that the bad state is there, then start what must not see it.
- **The test ran a path production doesn't.** Pass the options the production caller passes, not `{}` or the defaults, and test an injected dependency's default once. A branch only tests reach is dead code.
- **The assertion cannot see the property**: React renders siblings that share a key, so "both rows render" pins no key.
- **The mock swallows the failure.** A rejected promise nobody catches fails the vitest run, but not when a `vi.fn()` returned it: a "survives a failed write" test passed with the production `.catch` deleted. Assert what the handler does (`logger.error` called), not only that nothing threw (2026-12-26).
- **One rule applied at two places, with a case for one**: a filter on names and on phrases had a phrase case only, and removing the names' half failed nothing (2026-12-23). Break each place by itself.

**Verify a fixture's expected value by running it, not in your head**: CJK regexes, density scores and half-open ranges (`countVisibleLines`) have all been miscounted. For tunable weights assert a direction or a boundary, not an exact float.

**Before rewriting a refactored module's tests, run the old suite unchanged against the new code**: that pass is the proof that behaviour held, and moving cases first throws it away.

**Prove a refactor of a pure function by diffing it against `HEAD` on generated input:** `git show HEAD:<file> > <dir>/<Name>Old.ts` beside it, then a `bun` script feeding both the same output of the real producer (random strings through `TextChunker.chunkText`, not hand-built chunks) or its recorded output where that exists (the `.ndjson` logs in `temp/profile-reader/`, for `scripts/profile-summary.mjs`), and classify every differing case before calling the change intended — the capitalization merge widened 1,943 of 300k as designed and narrowed 29 unexpectedly (2026-10-24). **Zero differences prove only the branches the input reached, so count the non-empty values in each output field**: 29,201 forced-read rows matched with every `caller` blank, since those runs' source maps were gone, until a stand-in for `mapFrame` filled them (2026-12-22). Delete the `Old` file afterwards.

**Grep for your debug tag before calling a bug hunt finished**: a stray `console.log` is easy to miss in `TranslationEngine.js` or `Translator.jsx`.

### Mocks and test doubles

**A test double keeps the real thing's contract: its members, the values it returns and the way it fails.** When the consumer and the double are wrong the same way, tests stay green while the integration is dead. Prefer the real module's shape or method over a hand-written copy.

- **Missing member:** a `logger` with only the methods a test asserts on throws `logger.X is not a function` as soon as the path reaches another (`logger.table`, `logger.debug`).
- **Invented member:** a mock gave a class three methods it never had, so the real call threw into a `catch` unseen. Grep that the real class assigns a property before faking it.
- **Wrong failure:** `reinitializeEngine` was stubbed to reject, while the real one resolves `{ ok: false }`. The reverse of it is a bug report: a store's `catch` on an injected dependency looked like data loss, and the fix passed its tests over a fake that threw, but the production listing swallowed every error and returned a shorter list, so neither the bug nor the fix ever ran (#179). Before confirming or fixing a failure path, open the function production injects, and keep one test that runs it over a fake IPC edge.
- **Copied method:** a "verbatim" copy drifts. Call the real one: `EngineClass.prototype.method.call(stub, …)`.

**Write `vi.mock(import('../X'), factory)`, not `vi.mock('../X', factory)`.** `type-check:ratchet` then fails on a missing module or export and a wrong value, while string-form factories (counted per file, and the count may not grow) keep returning the old shape unchecked: before changing a module's exports, grep `vi.mock.*<module path>` and convert each hit. An export the factory supplies must be whole, so spread `...(await importOriginal())`. A path to the wrong existing module still compiles: assert the mock is hit.

**`vi.mock` mechanics:**

- Factories are hoisted above module-level `const`s. Use a bare `vi.fn()` and set values in `beforeEach`, or declare shared state with `vi.hoisted`.
- It replaces a module's exports for its importers, never for its own internal calls, so mocking a sibling export still runs the real one. Inject the dependency instead (`scanShelf(path, { scanLibrary, reconcile })`).
- Two mocks of one path in a file collide: merge the factories.
- `vi.clearAllMocks()` keeps queued `mockReturnValueOnce` values, which shift into the next test. Reset first: `vi.mocked(f).mockReset().mockReturnValue(…)`.
- With `vi.resetModules()` and `vi.hoisted()` state, import every production module through the same dynamic import, or static and re-imported instances share one object.
- A mock called with `new` needs a class or a plain `function`; an arrow "is not a constructor".
- For `translation_wasm_core.js`, the path must resolve to `src/wasm/` from the test file: `'../../wasm/translation_wasm_core.js'` in `src/utils/__tests__/`.

**Test a hook whose output is a rendered element through a stub child that records its props, not through extra return fields** — `vi.mock` the child (e.g. `DictionaryEntry`) with a component that stores its props in a `vi.hoisted` object; assert on what the child _received_, and drive its callbacks (`onClose`, `onDictionaryChange`) from there. This tests the wiring too, and keeps a test-only `state` off the hook's interface. `useEffect(() => { mounts++ }, [])` inside the stub counts remounts (how the per-open `key` is pinned). Example: `useDictionaryModals.test.js`.

**`logger.warn` and `logger.error` always reach `console`**; the other levels are no-ops in tests. Mock the logger when a test exercises a warning or error path.

**Module-level state survives between tests in one file.** Reset a singleton in `beforeEach` (`globalPerformanceMonitor.reset()`). Every App File caches its first load, so a test stubbing its IPC calls that file's own invalidate first (`invalidateAppConfig`, `invalidateAppearanceConfig`, `invalidateTransformRules`, `invalidateBookRecords`, `invalidateIntentionalMarks`), or it tests the first seed. That drops the cache, not a load in flight: resolve a deferred load before the test ends, or later tests join it and fail far from the cause (20 unrelated failures once).

**Vitest is not Jest:** no `toEndWith`/`toStartWith` (use `toMatch(/ $/)`), and the known-broken marker is `test.fails`, not `test.failing`.

**Un-exporting a function means removing its `describe` block too**: the import fails only at runtime, as `is not a function`.

### Fake timers and async ordering

- `vi.useFakeTimers()` leaves `performance.now()` real: pass `{ toFake: ['setTimeout','clearTimeout','setInterval','clearInterval','Date','performance'] }` for thresholds built on it.
- `waitFor` polls with `setTimeout`, so it times out under fake timers: use `await act(async () => { vi.advanceTimersByTime(N); })`.
- `requestAnimationFrame` under fake timers fires on simulated ~16 ms ticks (`ScrollPositionRecovery.test.ts`). Without them it fires on real frames, so a test that decides when a frame happens spies on it and calls the captured callbacks inside `act` (`useEntryEditAndMove.test.ts`). Code that asks how old the frame is (`holdFrameBudget`) also waits a frame longer on a loaded machine, so such a test passes alone and fails in the full run: mock `rafFramePacing` with `sinceFrameStart: () => 0` (`useWindowedTranslation.test.ts`).
- An interval tick lands exactly on its boundary, so test a strict `elapsed > N` one tick past it.
- To prove `await foo()` comes before `bar()`, make `foo` push to a sequence from a resolved promise's `then`, and compare positions: without the `await` they invert.
- A class that starts a timer in its constructor needs `afterEach(() => instance.destroy())`.

### Engine and pipeline tests

**A green vitest run says almost nothing about Phase 1.** `src/test/setup.ts` mocks the WASM binary to throw, so phases 2–5 (pure JS) run in jsdom and Phase 1 is skipped. `TranslationEngine.phase1.test.js` shows the `vi.mock`s that load the real binary. Verify a matching change with `cargo test --manifest-path wasm-core/Cargo.toml` and a rebuilt binary.

Cheapest setup that reaches the code:

- **A method reading a few `this.*` fields:** `TranslationEngine.prototype.method.call(fakeThis, …)`, about 3x faster than initializing. One that reads none belongs in a pure module.
- **A delegator or guard:** `new TranslationEngine({enableMemoryMonitoring:false, enablePerformanceMonitoring:false})`, with no `.initialize()`.
- **Phases 2–5:** `.initialize()` (`TranslationEngine.pipeline.test.js`). Stand in for Phase 1 by marking tokens `{ translated: 'X', translationSource: 'hierarchical_pattern' }`.
- **Orchestration above `translateDirectly`:** a bare engine with that call stubbed (`TranslationEngine.regression.test.js`, "processChunksInParallel chunkOffset wiring").

Fixture shapes that silently test nothing, or the wrong thing:

- `getTranslatableChunks` admits only Chinese content, so Latin text gives zero chunks.
- A stub for a phase the pass does not `await` (`numberProcessor.processTokens`) must throw synchronously; a rejection never reaches the `catch`.
- `PatternStore.initializePatterns` entries key on `translation`, not `template`.
- A `TextChunk[]` fixture capitalizes every chunk whose `startedBy` is a start or sentence-end mark: give later chunks `startedBy: ','`.
- `PunctuationProcessor.isAlreadyProperlySpaced` matches opening quotes, not `[` or `(`.
- In Rust, `PatternMatchResult::success()` sets `pattern: None`: read `result.pattern_id`.

Mocks for a WASM wrapper: `src/utils/wasm/CLAUDE.md`. jsdom and React Testing Library: `src/test/CLAUDE.md`.

## `// @ts-check` Coverage

Some files under `src/utils/` have `// @ts-check` active (grep the comment to find them). They are at 0 errors, so do not remove it. `bun run type-check:ratchet` checks the other JavaScript files against a baseline of known errors.

Patterns required when adding it to a new file:

- `@returns {Array}` needs a type arg: `{Array<*>}` (TS2314)
- `// @ts-ignore` suppresses only the next single line — collapse multi-line imports to one line first
- Catch bindings: `} catch (/** @type {any} */ error) {`
- `window.customProp = x` needs `// @ts-ignore` above
- `@param {Object} options` with sub-property docs → inline type `@param {{ x: string }} [options]`
- `constructor(options = {})` where the type has required props → `// @ts-ignore` above the constructor
- A value initialised to `null` (module-level `let x = null`, a `vi.hoisted(() => ({ props: null }))` field) is typed `null` for good, so `x?.y` reads `never` (TS2339): annotate it at the declaration (`/** @type {Function|null} */`), or cast at the read (`/** @type {{ y?: T } | null} */ (form.props)`)
- `const arr = []` → `const arr = /** @type {Array<{...}>} */ ([])`
- Tightening a shared utility's `@param` can break callers — grep them after narrowing

## CSS / UI Components

**`DictionaryEntry` modal layout is intentionally center-aligned**: `.modal` has `text-align: center` and `.formGroup` has `align-items: center` — labels render centered. Utility buttons (`---a`, `-aaa` etc.) require `white-space: nowrap` or they break across lines when `flex: 1` is applied.
