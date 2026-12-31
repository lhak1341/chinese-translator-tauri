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

It runs the engine with the production dictionaries and word counts, read only (`scripts/explain-translation.mjs`, over `src-tauri/examples/explain_engine.rs`). `--app <dir>` reads a copy of app data instead, to try a dictionary edit without making it. The report has four blocks:

1. **Full translation**: each chosen entry with its dictionary and key, and under a pattern what filled each variable.
2. **Splits that lost**: other ways to cover a stretch of the text, each with the step that decided and both scores: fewer entries, then word counts with the lean to the longer first word (lower wins), then the longer first entry. Every pattern, name, number and phrase that fits and covers another stretch than the chosen entries is in one, so look here for an entry that was not used. A split of single characters only is not listed.
3. **Entries and readings that lost to another for the same text**: a phrase under a name, or the same words read by patterns in another way, with the step that decided.
4. **Character-only**.

An entry in none of them was never a candidate. The usual causes:

- Its dictionary is not active, or another name or pattern dictionary holds the same key and wins.
- The text does not hold it as written, or it is a phrase with a mark in its key: a mark cuts the text for phrases, not for names.
- For a pattern: what should fill a variable has a type the variable does not allow, or is a phrase or pattern without `allowAsPatternVariable`. The losers come from a request of their own (`Engine::explain` in `src-tauri/src/engine/mod.rs`); a translation never carries them.

The engine settles ties with `word-counts.json` in the app data folder; without that file it says so, and a tie goes to the longer first word. The app makes and updates the file itself; `src-tauri/examples/count_words.rs` makes one in a copy of the app data. Its first run compiles `src-tauri`.

**Run it before reading code, and never answer from a hand-built fixture first.** On 2026-12-01 a hand-copied `X的Y` without its `allowedVariableTypes` "explained" 我们的珍珠港 by an inactive dictionary, which was false; the real dictionaries reproduced it at once.

**A pattern variable that comes out shorter than the name** (`X的Y` takes 珍珠 and leaves 港) has three usual causes:

- **The longer key's type is not in the variable's `allowedVariableTypes`**: the variable takes the longest key that is allowed (珍珠港 `location` against `X的Y`'s Y list). Fix the entry's type or the pattern's list.
- **The name's dictionary is not active** for the text.
- **The split with the shorter name scored better**: the second block says by which step.

A proper noun's `allowAsPatternVariable` is never one of them: every active proper noun can fill a variable, and the flag is stored `false` on almost all of them.

**Entries that compete for the same text** (`大招` inside `树大招风`, `十二` inside `十二生肖`) are settled by the split with fewer entries, then by the word counts (ADR-121). To make the other side win, edit a dictionary, not the engine: add one entry that holds the whole stretch.

### Step 1: Rule Out Stale Dictionary/Config State

```bash
# Click "Reload Dictionary" button (reads the dictionaries and the config again)
```

**Why first**: it is the cheapest way to rule out stale state before debugging logic. If `EngineIndexBanner` is on screen, the engine still reads an older index, or lacks a dictionary: start there.

### Step 2: Verify Execution Path

```javascript
// Add at function entry to confirm code is running
console.log('🔍 Function called:', { inputLength: text.length });
```

**Common issue**: Function not called due to configuration state problems or disabled features.

### Step 3: When the Wrong Pattern Wins

`bun run explain` (Step 0) names the pattern that claimed the span, and the third block says which step put it before the others. No dictionary field sets a pattern's priority. To change the winner, add a more specific pattern (more literal characters, no variable) or narrow the `allowedVariableTypes` of the one that should lose.

---

## When Clickable Highlighting Is Wrong

Both tabs draw rows from `NativeLines.ts`, whose places come from the engine's spans. Run `bun run explain` on the line: if a span's source or output is wrong there, the fault is in `src-tauri/src/engine/`; if they are right, it is in `NativeLines.ts`, or in which entry a panel lights (`isSameHighlight` in `ReaderHighlight.ts`).

---

## Development Process Lessons

### Lesson 1: Verify Execution Before Fixing Logic

**Pattern**: Modified code multiple times, rebuilt, cleared caches - but function never called.

**Prevention**:

1. **Verify execution path**: `grep "functionName(" src/` - Is it called?
2. **Check expected logs**: Missing logs = code not running
3. **Add entry point log**: `console.log('🔍 Function called')` - Confirm execution
4. **Then fix logic**: Only modify after verifying reachable

### Lesson 2: A Fault in One Build Only Comes From a Known Build Difference

**Pattern**: the same commit behaves differently in `bun run tauri:dev` and `bun run deploy`. Check the differences below, in the direction that fails, before reading logic.

- **Fails only in dev:** React `StrictMode` (`src/main.jsx`) runs each effect's cleanup and setup twice on one instance, so a store built in `useState` whose `dispose()`/`close()` cannot be undone goes dead with no error (the Reader never translated in dev until 2026-10-27; rule in `src/utils/reader/CLAUDE.md`). Unoptimized Rust is the other suspect: it is slower, and it panics on an overflow a release build lets through.
- **Fails only in prod:** CSP (relaxed in dev, strict in prod), Vite's production bundling, and `asset://` instead of `http://` loading.

Deploy often (`bun run deploy`) so prod-only faults surface near the change that caused them.

---

## Terminal Messages From macOS

A line under `bun run tauri:dev` in the form `<date> chinese-translator-tauri[pid:tid] …` was logged through macOS, often by Apple's own frameworks. Search the repo and `~/.cargo/registry/src` for its text; if neither holds it, ask the system log which framework wrote it (the name in parentheses) and whether other apps log it too:

```bash
/usr/bin/log show --last 1d --style compact --predicate 'eventMessage CONTAINS "<text>"'  # full path: zsh has its own `log`; 14 days took almost 4 minutes
```

Seen while the app worked normally (2026-12-30), so ignore them unless typing or a menu fails too: `error messaging the mach port for IMKCFRunLoopWakeUpReliable` (HIToolbox) and `getApplicationProperty: called with invalid property` (AppKit). The log had already dropped older days, so an empty search does not show that a message is new.

## Error Handling Patterns

Principles only. Read the real current file for the exact shape when applying one of these.

- **Async error boundaries**: React error boundaries don't catch errors in async callbacks — wrap async mutations in try/catch, optimistic-update-then-rollback-on-failure, toast on every outcome, don't re-toast a validation error already shown.
- **Init error recovery**: surface critical initialization failures as a visible, dismissible error state with recovery actions (reload dictionaries / reload app), not a silent crash.
- **Fallback notification**: track _consecutive_ failures (not total) before falling back to a slower path, warn the user exactly once via a boolean flag — a toast on every failure is spam.
- **External data validation**: validate config/dictionary data at the IPC boundary with safe per-field defaults instead of trusting a raw Electron/Tauri result — invalid entries get skipped, not a crash.

---

## Resolved Bug Postmortems

Moved out of root `CLAUDE.md` 2026-08-13 (agent-config-hygiene audit) — the one-line actionable rule stays in `CLAUDE.md`, full narrative lives here.

### Every Candidate finder Add re-ranked the whole list, 2026-10-26

`useCandidateFinder` built the pattern coverage test in a `useMemo` over the live `dictionaries`, and `rank` depended on it. The Dictionary Store hands out a new dictionaries object on every write, so each Add rebuilt the test and the panel re-ranked every survivor, about 3 s on the main thread (Bun, synthetic strings), while two comments said only a rule edit re-ranks. A memo dep on live `dictionaries` re-runs on every Add: read a run's dictionaries once, when it starts. Fixed by applying the test when the run lands (ADR-111 addendum 2026-10-26; since 2026-12-31 Rust does it, inside the run); `useCandidateFinder.rank.test.ts` pins `rank`'s identity.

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
- **Severity**: it errs both ways. Run the repro, trace the setter, or read the file's header. A repro shows the bug can happen, not that it does: count the saved records that meet its trigger (print counts only), and give the number with the first question. A stale Cmd-5 default reproduced at once and applied to 0 of 57 books, so the case for the change was its structure. A card's "no harm found" needs the same run: one said so of two matchers that disagreed, and over 7 real books the looser one hid 吞噬星空's most frequent name.
- **A failure sequence**: reproduce it before it goes on the card, with a control run that should not fail. Use a copy, so the tree stays clean: `git archive HEAD | tar -x -C <scratchpad>/copy`, add what a fresh worktree lacks ([gotchas.md](./gotchas.md)), and append the probe to the module's own test file, whose fakes and private functions it can then use. Four Rust and TypeScript probes took under a minute (2026-12-26).
- **Benefit and cost**: measure with a `bun` script over the real app data ([gotchas.md](./gotchas.md), "Ad-hoc scripts"). One card went from "1,000 guesses per render" to 11 ms, and was declined.
- **An objection**: measure it the same way. "It would widen matching" was false over 173,724 real lookups, and the advice reversed.
- **Code the card keeps**: ask whether it does anything. Two ADRs ruled on where a cache invalidator lives before anyone found that it cleared nothing (ADR-106).

**Then question the remedy:**

- Before designing a module around a field with several writers, remove one writer and run the suite. One proposed module became a deletion that way.
- Two sibling values under different checks are inconsistent only if being wrong costs the same for both. Trace each stale value to its reader, and name the fallback the stricter check would force.
- A caller existing for a method does not make it a _correct_ integration point: check that the data it reads is computed by then.

### Reading a test or CI failure

- **A failing existing test can mean the fix works.** When you tighten a rule on purpose, read what the fixture asserts before reverting or patching around it.
- **A red CI run may predate your push.** Run `gh run list`, then `gh run view <run-id> --log-failed`, before tracing it to your diff.

## Related Guides

- [Architecture Guide](./architecture.md) - The engine, its index, the two tabs
- [Development Guide](./development.md) - Development guidelines, logging, testing
- [Performance Guide](./performance.md) - Performance monitoring and optimization
