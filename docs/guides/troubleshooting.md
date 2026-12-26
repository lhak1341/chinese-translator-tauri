# Troubleshooting Guide

This guide provides systematic diagnosis frameworks for common translation issues, clickable highlighting problems, cache issues, and development process lessons.

---

## When Translation Is Wrong

**Systematic diagnosis framework:**

### Step 0: Ask the Real Engine First

```bash
bun run explain "我们的珍珠港"                 # config.json's active dictionaries
bun run explain "我们的珍珠港" --book 最佳导演  # a book's own dictionary set + fiction dictionary
```

It runs the real engine, the real WASM binary and the production dictionaries (read only) and prints the output, the phase and source that claimed each span, and for each Phase 1 pattern the source, type and dictionary of every variable, any longer candidate the variable refused and why, the results ADR-116 dropped and the name each gave way to, and the names Phase 2's lookup sees. About a minute a run (`scripts/explain-translation.mjs`; the harness is `scripts/explain/explain.harness.js`). `--app <dir>` reads a copy of app data instead, to try a dictionary edit without making it. The last part of the report is the native engine's result for the same text (ADR-121), which the Reader and the Translator each use unless its checkbox in the Configuration tab is unticked. It has four blocks:

1. **Full translation**: each chosen entry with its dictionary and key, and under a pattern what filled each variable.
2. **Splits that lost**: other ways to cover a stretch of the text, each with the step that decided and both scores: fewer entries, then word counts with the lean to the longer first word (lower wins), then the longer first entry. Every pattern, name, number and phrase that fits and covers another stretch than the chosen entries is in one, so look here for an entry that was not used. A split of single characters only is not listed.
3. **Entries and readings that lost to another for the same text**: a phrase under a name, or the same words read by patterns in another way, with the step that decided.
4. **Character-only**.

An entry in none of them was never a candidate. The usual causes:

- Its dictionary is not active, or another name or pattern dictionary holds the same key and wins.
- The text does not hold it as written, or it is a phrase with a mark in its key: a mark cuts the text for phrases, not for names.
- For a pattern: what should fill a variable has a type the variable does not allow, or is a phrase or pattern without `allowAsPatternVariable`. The losers come from a request of their own (`Engine::explain` in `src-tauri/src/engine/mod.rs`); a translation never carries them.

The native engine settles ties with `word-counts.json` in the app data folder; without that file it says so, and a tie goes to the longer first word. The app makes and updates the file itself; `src-tauri/examples/count_words.rs` makes one in a copy of the app data. Its first run compiles `src-tauri`.

**Run it before reading code, and never answer from a hand-built fixture first.** On 2026-12-01 a hand-copied `X的Y` without its `allowedVariableTypes` "explained" 我们的珍珠港 by an inactive dictionary, which was false; the real dictionaries reproduced it at once.

**A pattern variable that comes out shorter than the name** (`X的Y` takes 珍珠 and leaves 港) has three usual causes, all visible in the report:

- **The longer key's type is not in the variable's `allowedVariableTypes`**: the matcher falls back to the longest key that is allowed (珍珠港 `location` against `X的Y`'s Y list). Fix the entry's type or the pattern's list.
- **The name's dictionary is not active** for the text: it is then not in the variable cache at all.
- **ADR-116 lets the pattern keep its claim**: it gives way only to a name with more characters than the whole result.

A proper noun's `allowAsPatternVariable` is never one of them: every active proper noun is a variable (`PatternVariableCache.js`), and the flag is stored `false` on almost all of them.

**A name and a phrase compete for the same text** (`大招` inside `树大招风`): the phrase wins only when it is longer and holds the whole name (ADR-119). The report shows the winner's source in brackets; its Phase 2 line still lists a name that gave way. To make the other side win, edit a dictionary, not the engine:

- **The name should win**: add the longer text to a proper-noun dictionary; at equal length the name wins.
- **The phrase should win but only overlaps the name**: add the phrase's text with the name's remaining characters, so that one entry holds both.

**A number and a phrase compete for the same text** (`十二` inside `十二生肖`): the same rule, the phrase wins only when it is longer and holds the whole number (ADR-120).

### Step 1: Rule Out Stale Dictionary/Config State

```bash
# Click "Reload Dictionary" button (reloads dictionaries + engine config)
```

**Why first**: no translation result is cached anywhere — but a reload is still the cheapest way to rule out stale in-memory dictionary/config state before debugging logic.

### Step 2: Verify Execution Path

```javascript
// Add at function entry to confirm code is running
console.log('🔍 Function called:', { inputLength: text.length });
```

**Common issue**: Function not called due to configuration state problems or disabled features.

### Step 3: When the Wrong Pattern Wins

`bun run explain` (Step 0) names the pattern that claimed the span. Between patterns that match at the same place, `find_best_pattern_match` (`wasm-core/src/pattern_processor/matcher.rs`) picks the longer match, then the one with fewer variables, then the higher `calculate_priority` (`pattern.rs`), then the first one tried.

No dictionary field sets a pattern's priority. To change the winner, add a more specific pattern (more literal characters, fewer variables) or narrow the `allowedVariableTypes` of the one that should lose.

**Archive**: See `be492346:docs/archive/pattern-optimization/PATTERN_MATCHING_*.md` for pattern matching algorithm optimizations and troubleshooting.

---

## When Clickable Highlighting Is Wrong

**Which mode, which file**: see ADR-002's Debugging Pattern (`docs/adr/ADR-002-dual-path-clickable-highlighting.md`) — character-only and full-translation are separate implementations. Check `TranslatorDisplayPanels.tsx` first to confirm which panel actually renders the bug, then debug `SegmentPrecomputer.ts` (character-only) or the full-translation segment-building path (`TranslationEngine.js` / `WordSegmentMatcher.ts`) accordingly.

**Diagnostic technique**: add `logger.warn` at segment/unit _creation_ (not at matching) — log the translated text, its length, the position being extracted, and the text actually found at that position in the output. A mismatch between what the semantic array says and what gets extracted is a substring collision or encoding issue.

**Common symptom**: a word split into clickable + non-clickable parts (e.g. "màu" → clickable "mà" + stray "u") — usually a shorter candidate matching inside a longer one; see the "màu" postmortem below for the resolved instance and the current fix location.

**Common symptom**: same character highlights a _different_ instance across panels — check `CharacterOnlyBridge.ts`'s `findCharacterOnlyMatch` for array-index slicing instead of tokenIndex-sorted order (array index reflects chunk _completion_ order, not text order). See the 2026-08-26 postmortem below.

---

## Development Process Lessons

### Lesson 1: Verify Execution Before Fixing Logic

**Pattern**: Modified code multiple times, rebuilt WASM, cleared caches - but function never called.

**Prevention**:

1. **Verify execution path**: `grep "functionName(" src/` - Is it called?
2. **Check expected logs**: Missing logs = code not running
3. **Add entry point log**: `console.log('🔍 Function called')` - Confirm execution
4. **Then fix logic**: Only modify after verifying reachable

### Lesson 2: A Fault in One Build Only Comes From a Known Build Difference

**Pattern**: the same commit behaves differently in `bun run tauri:dev` and `bun run deploy`. Check the differences below, in the direction that fails, before reading logic.

- **Fails only in dev:** React `StrictMode` (`src/main.jsx`) runs each effect's cleanup and setup twice on one instance, so a store built in `useState` whose `dispose()`/`close()` cannot be undone goes dead with no error (the Reader never translated in dev until 2026-10-27; rule in `src/utils/reader/CLAUDE.md`). Debug WASM is the other suspect (`wasm-core/CLAUDE.md`'s debug-build panics) but it is only ~5× slower, not broken: rule it out by running the engine on real text with both builds (corpus-ab skill) before chasing it.
- **Fails only in prod:** CSP (relaxed in dev, strict in prod; it once blocked WASM), Vite's production bundling, and `asset://` instead of `http://` loading.

Deploy often (`bun run deploy`) so prod-only faults surface near the change that caused them.

### Lesson 3: Type Boundaries Need Explicit Contracts

**Pattern**: Rust `Option::None` became JavaScript `undefined`, displayed as literal "undefined" text.

**Prevention**:

- Document type conversions at boundaries (Rust ↔ JS, WASM ↔ JS)
- Add runtime validation for WASM responses
- Use TypeScript interfaces for WASM-returned types
- Explicit null handling at all boundary crossings

**TypeScript contract**:

```typescript
interface WasmToken {
  translated: string | null; // Explicit: null allowed, undefined NOT allowed
}

function validateWasmToken(token: unknown): WasmToken {
  if (token.translated === undefined) {
    throw new Error('WASM returned undefined instead of null');
  }
  return token as WasmToken;
}
```

### Lesson 4: Follow Existing Patterns

**Pattern**: First attempt replaced entire array, breaking object references. Should have checked how JavaScript `numberProcessor.processTokens()` works first.

**Prevention**:

- Check existing implementations before adding new ones
- Match modification patterns (in-place vs replacement)
- `grep "processTokens(" src/` - How do others do it?

---

## Error Handling Patterns

Principles only. Read the real current file for the exact shape when applying one of these.

- **Async error boundaries**: React error boundaries don't catch errors in async callbacks — wrap async mutations in try/catch, optimistic-update-then-rollback-on-failure, toast on every outcome, don't re-toast a validation error already shown.
- **WASM graceful degradation**: a WASM processor that fails to init or throws mid-call should return an empty/neutral result, not propagate — translation continues at reduced quality rather than blocking.
- **Init error recovery**: surface critical initialization failures as a visible, dismissible error state with recovery actions (reload dictionaries / reload app), not a silent crash.
- **Fallback notification**: track _consecutive_ failures (not total) before falling back to a slower path, warn the user exactly once via a boolean flag — a toast on every failure is spam.
- **External data validation**: validate config/dictionary data at the IPC boundary with safe per-field defaults instead of trusting a raw Electron/Tauri result — invalid entries get skipped, not a crash.

---

## Resolved Bug Postmortems

Moved out of root `CLAUDE.md` 2026-08-13 (agent-config-hygiene audit) — the one-line actionable rule stays in `CLAUDE.md`, full narrative lives here.

### "màu" split into "mà" + "u" (Jan 2025)

Semantic array had two entries — "而" → "mà" (2 chars) and "白色" → "màu trắng" (9 chars) — and matching by first-occurrence-in-text let the shorter "mà" match inside "màu trắng" first, splitting one clickable unit into a clickable "mà" plus a stray non-clickable "u". Fixed by sorting candidates longest-first before matching. The original ad-hoc `candidateWords.sort((a, b) => b.translated.length - a.translated.length)` no longer exists at its originally-reported `TranslationEngine.js` location — length-based tie-breaking for same-position candidates is now handled by the unified `compareByTokenIndex` comparator (`src/utils/highlighting/TextPositionMapper.ts`, called from `WordSegmentMatcher.ts` and `SegmentPrecomputer.ts`; see `src/utils/highlighting/CLAUDE.md`). The general pattern still holds: always match longer candidates before shorter ones to avoid substring collisions.

### Shipped and reverted same-session, 2026-08-16: `semanticArrayValidator` wired into `checkSemanticArrayCorruption`

Wired `semanticArrayValidator.validateAllPositions()` (checks `translatedStart`/`translatedEnd`) into `TranslationEngine.js`'s per-phase `checkSemanticArrayCorruption` — broken on two independent counts: those fields stay `-1` until `postProcess` sets them _after_ all 5 phases finish (so the check read not-yet-computed data on every one of its 5 call sites, 100% false-positive toast on every translation), and even once set they're documented as char-only-exclusive — never read by the full-translation highlighting path this engine serves. Reverted; see `src/utils/CLAUDE.md`'s `checkSemanticArrayCorruption` entry for the field-timing detail. `hasValidPositions`/`validateAllPositions` are dead again with no known safe integration point on the full-translation path.

### Cross-panel highlight picks wrong duplicate-char instance, 2026-08-26

`findCharacterOnlyMatch`'s context-window scoring (`segmentsBefore`/`segmentsAfter`) sliced `sourceArrays.original` by raw array index around `sourceIndex`, assuming array-adjacent meant text-adjacent — false under `processChunksInParallel`'s completion-order scrambling. The sibling `occurrenceInSource` count already guarded against this via `tokenIndex` comparison; the context window didn't, so it could feed scoring the neighbors of a physically-adjacent-but-textually-unrelated chunk, sometimes outscoring the true neighbors — intermittent, timing-dependent. Reproduced with a synthetic scrambled fixture (pure function, no real chunking) in `CharacterOnlyBridge.test.ts`. Fixed: sort by `tokenIndex` before slicing, matching `WordSegmentMatcher.ts`/`SegmentPrecomputer.ts`'s existing pattern.

### Every Candidate finder Add re-ranked the whole list, 2026-10-26

`useCandidateFinder` built the pattern coverage test in a `useMemo` over the live `dictionaries`, and `rank` depended on it. The Dictionary Store hands out a new dictionaries object on every write, so each Add rebuilt the test and the panel re-ranked every survivor, about 3 s on the main thread (Bun, synthetic strings), while two comments said only a rule edit re-ranks. A memo dep on live `dictionaries` re-runs on every Add: read a run's dictionaries once, when it starts. Fixed by applying the test when the run lands (ADR-111 addendum 2026-10-26); `useCandidateFinder.rank.test.ts` pins `rank`'s identity.

### Cmd+R in the Reader toasted patterns off, 2026-11-30

The force reload's `destroyEngine()` destroyed the engine directly. The Reader chunk still running had its Phase 1 read the disposed dictionaries, and its concurrent sentence chunks were counted as three matcher failures within milliseconds: "attempt 1/3", then "turned off", from the dead engine's Pattern Store. It was the 2026-10-26 book-switch bug coming in through a second door, the one that ADR-085's addendum had left outside the queue. Reproduced against the real binary by destroying an engine one tick into `translateWithSegments`. Fixed three ways (ADR-085 and ADR-101 addenda 2026-11-30): the destroy takes an `EngineAccess` turn, `destroy()` retires the Pattern Store, and only a `PatternMatcherError` counts. Lesson: when a toast names a subsystem ("WASM pattern matching"), check which errors actually feed its counter before blaming the subsystem.

## Verifying Claims Before Acting

**Verify any specific claim with a direct `Grep` or `Read` before acting on it, whoever made it**: an Explore subagent, a saved architecture-review report, an ADR, a `.d.ts` file, a `GLOSSARY.md` or `CLAUDE.md` entry, or the user's example. Above all, verify before deleting or refactoring on "unused" or "nonexistent". Each rule below comes from a claim that was wrong here; the dated cases are in `git log -p -- docs/guides/troubleshooting.md`.

### What each source gets wrong

- **Explore subagents invent specifics**: method names, counts, paths, quoted comments, commit ages. A saved report card carries the same errors. **Their "nothing found" covers only what they read**: check the report's unread list against the largest hot files and read those yourself. On 2026-12-22 three explorers found nothing strong, and the round's one bug was in the module one of them had listed as unchecked.
- **A background review agent reports on the tree as it was when it read it.** Hold edits until every agent reports, or re-check each finding against the current file.
- **The user's quoted example paraphrases the data.** Grep the real app-data file before designing a rule around it: "covered by `#星卡片`" was `#星X` with X = `卡片`, and the filter built for the literal form missed the case.
- **ADRs drift in their facts even when the decision holds.** About a third needed a correction in a full audit (2026-07-28): paths, counts, mechanisms. When you delete code an ADR names as a fallback, add a dated addendum to it. **"X goes through Y" can be true of only part of X**, so check each step of every X it lists, and when one turns out wrong, check its siblings the same day: ADR-055 listed import and rename as operations on the store's queue, but only the reload after each was. Import was fixed on 2026-10-03, rename on 2026-12-26.
- **A `.d.ts` can encode the wrong contract.** Nothing checks `src/types/*.d.ts` against runtime behaviour, and three had drifted to match a buggy consumer. Trace the data flow before changing a consumer to fit the type. `skipLibCheck: true` also hides errors _inside_ a `.d.ts`, an undefined name included, so trace by hand what the kept declarations use, `export type {...} from` barrels too.
- **"Called from" and "EXECUTION PATH" comments drift from the real callers.** Grep the callers.
- **`GLOSSARY.md` and `CLAUDE.md` entries are checked for names, not behaviour.** `bun run lint:docs` passes an entry that describes live code wrongly, and it skips code fences and spans holding operators. A "why we kept this" note can be right while its counts are wrong, so write such a claim without the number, and probe "X is enforced on Y" at Y. A doc-side check of behaviour was ruled out (2026-11-20): what a test can pin belongs in a test.
- **A "benchmark" in a comment may be a target nobody measured.** Find the key it writes with `git log --all -S "<key>"` and read the commit that created it.

### Before presenting an architecture-review candidate

**Find the prior decision first. It can live in seven places, and an explorer reads about two:** ADR bodies, ADR _addenda_, `deleted-symbols.md`, scoped `CLAUDE.md` files, `GLOSSARY.md`, code or CSS comments citing an architecture review, and guard-test header comments. "No ADR forbids it" is itself a claim. Put these in the explorer's prompt, and run them yourself too:

```bash
grep -rlE '<symbol, existing module or proposed name>' docs/adr docs/guides GLOSSARY.md
grep -rniE "re-propose|rejected|ruled out|do not delete|should not restore|deliberately excludes|architecture review" <the touched files and their CLAUDE.md files>
git log -3 --stat   # the last rounds: one card re-proposed work shipped hours earlier
```

Read each hit's addenda, Consequence and stated objection, and check the root `CLAUDE.md` "Cannot extract" list. A candidate can answer an objection, but only if you know it exists. An ADR cited as precedent applies only if its blocking _condition_ does: ADR-033 deferred a parity test for want of a trusted oracle, which the later case had.

**Then test what the card claims, by kind of claim:**

- **Duplication or size**: diff the real files. 35 claimed lines were about 10, and "just call the shared function" hid two error shapes that differ on purpose. Then put both copies through the same actions in a `bun` script: where only one misbehaves, the card is a bug, not a tidy-up (the Basket's copy of the cursor rule lost its place on Tab, the Worklist's did not).
- **Dead code**: trace indirect and recursive callers, and check every field in an "all unused" bucket on its own. See [Dead-Code Deletion](./development.md#dead-code-deletion).
- **Behaviour, divergence or an algorithm bug**: follow it to the consumer or build a worked example. One "divergence" was in output nobody rendered; one "bug" was the guard against the regression it was blamed for.
- **Arithmetic and argument ranges**: check the guard and the argument's real values. "Two callers can disagree" needs a value on which they do.
- **A list of every place that holds or does X, or one site named for a pattern**: treat it as a floor. Sweep for the rest before settling the scope, module-level and React state included: a card naming the Basket as the one missed id holder had also missed the tab's selection, and a drift note naming `MoveDialog`'s cast to `Error` had eight siblings. The same goes for ways to reach one harm: a card on a restore deleting the backup it read had missed two other actions by which the same clean-up deleted a good copy (ADR-122 addendum).
- **A cited incident**: check that the remedy would have prevented it. bb6b365e, cited for grouping the Basket's per-family fields, had added a missing transition whole, which no grouping catches.
- **Missing coverage**: grep the test file's own named invariants first.
- **Severity**: it errs both ways. Run the repro, trace the setter, or read the file's header.
- **A failure sequence**: reproduce it before it goes on the card, with a control run that should not fail. Use a copy, so the tree stays clean: `git archive HEAD | tar -x -C <scratchpad>/copy`, add what a fresh worktree lacks ([gotchas.md](./gotchas.md)), and append the probe to the module's own test file, whose fakes and private functions it can then use. Four Rust and TypeScript probes took under a minute (2026-12-26).
- **Benefit and cost**: measure with a `bun` script over the real app data ([gotchas.md](./gotchas.md), "Ad-hoc scripts"). One card went from "1,000 guesses per render" to 11 ms, and was declined.
- **An objection**: measure it the same way. "It would widen matching" was false over 173,724 real lookups, and the advice reversed.
- **Code the card keeps**: ask whether it does anything. Two ADRs ruled on where a cache invalidator lives before anyone found that it cleared nothing (ADR-106).

**Then question the remedy:**

- Before designing a module around a field with several writers, remove one writer and run the suite. One proposed module became a deletion that way.
- Two sibling values under different checks are inconsistent only if being wrong costs the same for both. Trace each stale value to its reader, and name the fallback the stricter check would force (example: the viewport height in `src/utils/reader/CLAUDE.md`).
- A caller existing for a method does not make it a _correct_ integration point (the `semanticArrayValidator` postmortem above).

### Reading a test or CI failure

- **A failing existing test can mean the fix works.** When you tighten a rule on purpose, read what the fixture asserts before reverting or patching around it.
- **A red CI run may predate your push.** Run `gh run list`, then `gh run view <run-id> --log-failed`, before tracing it to your diff.

## Related Guides

- [Architecture Guide](./architecture.md) - Execution paths, semantic arrays, token contracts
- [Development Guide](./development.md) - Development guidelines, logging, testing
- [Performance Guide](./performance.md) - Performance monitoring and optimization
