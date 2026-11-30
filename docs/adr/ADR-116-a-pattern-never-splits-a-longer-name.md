# ADR-116: A Pattern Never Splits a Longer Name

**Status:** Decided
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
