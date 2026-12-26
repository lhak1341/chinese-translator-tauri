# ADR-060: Dictionary-Id and Config-Key Rules Are Held by a Shared Fixture; Rust Keeps Editing Config

**Status:** Decided
**Date:** 2026-10-02

## Context

The architecture review of 2026-10-02 (candidate #4) found the same facts written in both languages with nothing asserting they agree:

- **Tier and pairing rules.** `has_paired_patterns` in `src-tauri/src/dictionary_commands.rs` says it "mirrors the frontend's `hasPairedPatterns`" (`DictionaryIdClassifier.ts`). The `patterns-` ⇄ `properNouns-` derivation was written inline in Rust at three sites; TS has `toPatternsId`.
- **Config keys.** `appConfig.ts` (`fromRaw`/`toRaw`) maps six flat keys into `engine/ui/session/reader`. Rust spells three of them as string literals in `substitute_dictionary_reference`.
- **A hole in the rename cascade.** A new config key that holds a dictionary id keeps pointing at the old name after a rename, unless someone remembers to add it to the Rust substitution. Nothing forced that question.

Run by hand, the two sides agreed on every well-formed id. The risk was drift, not a live bug.

## Decision

One fixture, `src/test/fixtures/dictionary_id_rules.json`, read by both suites (the ADR-033 / ADR-041 shape):

- an `ids` table: kind, tier, `hasPairedPatterns` and `patternsId` per id. `DictionaryIdRules.parity.test.ts` holds `DictionaryIdClassifier` to it. The Rust `tests` module holds `has_paired_patterns` and `to_patterns_id` to it.
- a `configKeys` table classifying every key `toRaw` writes as `dictionaryReference` (string or array shape) or `other`. The TS test fails when `toRaw`'s keys and the table differ, so adding a key forces the decision. The Rust test fails unless `substitute_dictionary_reference` rewrites exactly the `dictionaryReference` keys and leaves `other` ones alone.

Rust gains `to_patterns_id`, replacing the three inline copies, so the derivation has an interface to test through.

## Reasoning

**Rust keeps editing `config.json` during a rename.** Moving those edits to a TS-driven transform was rejected. The cascade runs in Rust atomically with the file moves, and `substitute_dictionary_reference` is called again with `(new, old)` to roll back. Splitting the config edit from the file moves would leave the rename's atomicity across two runtimes, a worse seam than today's. `callRustConfigWrite` already serializes the Rust write on the config lock.

**`DictionaryType::from_name` and `kindOf` stay different.** `from_name` defaults unknown ids to Phrases and every JS phase filters by its own dictionary set; the difference is documented at both sites and answers a different question.

## Consequence

A new dictionary-id rule or config key is added to the fixture first, so both suites see it. A future review should not re-propose moving Rust's config edits to TS, or merging `from_name` with `kindOf`. Revisit if a rename needs a config key Rust cannot reach, or if the cascade stops being one atomic Rust operation.

**Addendum 2026-10-03 (architecture review candidate #2):** the decision stands for rename, and is narrowed for create. Create's `activeProperNouns` append was never atomic with anything: it was best-effort and silent when `config.json` was missing or unreadable, its only reverse (`deactivate_proper_noun_file`) was a second best-effort write, and the list it read back had no production reader. It moved to TS: `BookBindingStore.createDictionary` activates under the config lock, with the open book's binding owning the fiction slice, and reports a `warning` when it cannot. Rust's create commands write no config. A future review should not restore the Rust append, and should not re-propose moving rename's edit (above).

**Addendum 2026-10-03 (architecture review candidate #6):** the fixture also holds dictionary-id _validity_, and the two sides differ on purpose. `isValidDictionaryId` (`DictionaryIdClassifier.ts`) is the product rule: ASCII letters, digits and `_ . -`, no `..`, at most 100 characters counting the prefix. Rust's `validate_dictionary_id` only blocks what is unsafe (empty, `..`, separators, control characters, too long) and so also accepts `properNouns-Tạpđồ`. The `idValidity` table marks each id `safe` (Rust accepts) and `valid` (TS accepts); `valid` implies `safe`, which both suites check, so Rust accepts everything TS lets through. Rust must not tighten to the allowlist: it would stop listing a file already on disk. The app's own suggestion (`toFictionDictionaryId`) already folds a title to ASCII, so no id the app builds falls outside the product rule. The create and rename forms check a typed name with `dictionaryNameProblem` before any IPC call; until then a name like `Tây Du Ký` passed the form and was refused by the wrapper as "no path traversal allowed". ADR-031 still stands: no `ValidatedDictionaryId` newtype.

**Addendum 2026-10-06 (architecture review candidate #1, re-proposed and dropped):** a review re-proposed moving rename's config edit to TS and did not find this ADR. A second reason it stands: `AppFile.transform` takes a synchronous `fn` (`appFile.ts`), so TS cannot hold the config lock across an async file move without a new API. The real gap was Rust skipping the config swap when `config.json` was unreadable; rename now refuses (see `src-tauri/CLAUDE.md`).

## Addendum (2026-10-21)

`DictionaryType::from_name` is deleted with the Rust lookup index (ADR-108), so the "`from_name` and `kindOf` stay different" item has nothing left to compare. `kindOf` and the shared fixture's other rules are unchanged.

## Addendum (2026-12-26)

The gap between the two rules had a cost on load: Rust listed `properNouns copy.json`, a dictionary duplicated in Finder, and the batch wrapper refused every id because of that one, so no dictionary loaded and the retry failed the same way (architecture review 2026-12-26, candidate #3; traced in the code, not run in the app). `loadDictionariesParallel` now refuses only that id. It becomes an unread dictionary, and the toast and the Dictionary tab say to rename the file. Both rules stay as they are. Two alternatives were declined: letting Rust alone judge the name on load, since the file would load and then refuse every edit at save, and leaving such files out of the list, since they would vanish without a word. Renaming one inside the app stays unsupported.

## Addendum (2026-12-27)

Rust still edits `config.json` during a rename, but no longer calls `substitute_dictionary_reference` with `(new, old)` to undo it. The rename now works out both moves and checks both targets first, moves the files, and saves the config last (`carry_out`), so a failure only ever means moving files back (architecture review 2026-12-26, candidate #5). Before, the patterns target was checked after the names file had moved and the config was saved. Two cases went wrong and are pinned in `dictionary_commands.rs`: a change of capitals only was refused, because the disk ignores case and the file was in its own way, and a leftover patterns file under the new name was taken over when the renamed dictionary had none.

Sharing one all-or-nothing helper with a restore (`apply` in `backups.rs`) was declined: a restore rewrites contents and keeps the old bytes, a rename only moves files.
