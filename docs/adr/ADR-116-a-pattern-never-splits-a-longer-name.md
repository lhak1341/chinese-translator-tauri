# ADR-116: A Pattern Never Splits a Longer Name

**Status:** Superseded by ADR-121 (2026-12-30); its examples stay as cases
**Date:** 2026-12-01

## Context

Patterns run before proper nouns, and the phase order is fixed (ADR-004). Each phase picks the longest match only among its own candidates (`find_best_pattern_match` in Phase 1, the lookahead in Phase 2), so nothing compared a pattern with a longer name across the two phases. With `properNouns-f_ToiGiaiDaoDien` active, the root pattern `X的Y` (X = 牙医, Y = 秘密) claimed 牙医的秘密 out of the title 牙医的秘密生活 ("The Secret Lives of Dentists"), so Phase 2 never saw the title whole and the line read "bí mật của nha sĩ sinh hoạt". The only fix available was a pattern with no variables spelling out the name, and the production dictionaries hold 13 such literal patterns, 3 of them duplicating a proper-noun key (`第九区`, `克劳斯`, `埃里克`; their purpose is inferred, not checked).

## Decision

Phase 1 drops any result that an active proper noun overlaps and is longer than, counted in the characters of semantic tokens, and leaves those tokens to Phase 2 (`src/utils/pattern/NameSplitGuard.ts`, called by `TwoPhasePatternProcessor.processTokens` after the bounds check). The names are found with Phase 2's own lookup, `DictionaryManager.findMatchesAtToken` over `activeProperNouns`, longest match at each token. A result that holds a whole name, for example as its variable, is never dropped for it, and at equal length the pattern keeps its claim. The phase order is unchanged.

## Reasoning

**Filtering in JS after Rust's selection, not inside it.** Rust picks non-overlapping results; dropping one afterwards means a pattern it beat in that selection is not reconsidered, and its tokens go to Phase 2 and later instead. Filtering inside `two_phase.rs` would avoid that but would pass the name spans across the WASM interface. On the library sample below nothing but the title was dropped, so the precision was judged not worth the interface change. Revisit if a dropped result is seen to have hidden a better pattern.

**Measured on the real library** (2026-12-01, the current `src/wasm` binary, each of the 56 books with its own dictionary set and fiction dictionary, 6 windows of 1,500 characters each, 336 windows): of 6,048 pattern results the filter dropped none, and no window's output changed. The name scan, which runs only for a chunk that has pattern results, took 75 ms over all 336 windows; whole-window translation time was 37.7 s with it and 37.8 s without (a single run, so read it as "no visible cost", not as a speed-up). A title-sized name inside a pattern span is rare in running text, which is why the sample shows the rule leaving everything else alone rather than showing how often it fires.

## Consequence

A proper noun can now win over a pattern, but only when it is strictly longer and the pattern would cut it. A phrase still cannot override a pattern (`src/utils/CLAUDE.md`, `resolveGlobalConflicts`). Literal patterns that only guard a name against a shorter pattern are no longer needed; each needs checking against the pattern it guarded before it is removed, since a guard against an equal or longer pattern still is. Pinned by `NameSplitGuard.test.ts` and the three ADR-116 tests in `TranslationEngine.phase1.test.js` (real WASM binary); each guard was confirmed to fail a test when broken.

## Addendum 2026-12-05: a name over a pattern's exact span

The equal-length rule left a name whose whole text a pattern with variables also matched to that pattern: with `properNouns-f_PhongCuongDichDotA` active, `X的Y` (X = 吸血鬼, Y = 祭品) read the title 吸血鬼的祭品 as "vật tế của ma cà rồng" instead of the entry's "Vladimir’s Offering". The only lever was a literal pattern per name.

Phase 1 now also drops a result when an active proper noun covers exactly its tokens (same start, same end) and the pattern bound at least one variable (`variables` non-empty). The name is the user's entry for that very text; the pattern is a general composition. A literal pattern over the same span keeps its claim, since the user wrote both for that text and the pattern runs first, so the literal patterns that duplicate a proper-noun key still act. An equal-length name at a different start still loses to the pattern, as before. The earlier ADR-004 test "a pattern beats a proper noun over the same span" (`这些X` over `这些朋友`) now asserts the opposite; no recorded reason for the old behaviour was found beyond the phase order itself (inferred).

**Measured on the real library** (2026-12-05, a frozen copy of app data, the `src/wasm` binary, 57 books each with its own dictionary set and fiction dictionary, 6 windows of 1,500 characters each, 342 windows, old guard against new in one process): the new rule dropped 11 results, all from `properNouns-f_TuChanLieuThienQuan` names (圣级魔兽, 第二元婴, 五品灵皇), and changed 1 window's text: 五品灵皇 now reads the entry's "Linh Hoàng năm phẩm" instead of the pattern's "linh hoàng năm phẩm". The other two names translate the same either way. Pinned by `NameSplitGuard.test.ts` and the two same-span tests in `TranslationEngine.phase1.test.js`.

## Addendum 2026-12-30: superseded

The guard is deleted. The scoring rule compares whole splits, so a longer name wins where it makes fewer entries, and a name still beats a pattern with variables over the same text. The titles here are cases in `src/test/fixtures/engine-cases.json`.
