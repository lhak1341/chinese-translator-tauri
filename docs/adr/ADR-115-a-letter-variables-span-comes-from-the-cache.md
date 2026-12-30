# ADR-115: A Letter Variable's Span Comes From the Cache

**Status:** Superseded by ADR-121 (2026-12-30)
**Date:** 2026-12-01

## Context

A letter variable (`X`, `Y`, `Z`) tried spans up to a fixed `DEFAULT_MAX_VARIABLE_SPAN = 6` tokens in Phase A, its composite-bonus estimator and the candidate index (Phase B took the larger of 6 and its longest Phase A result). The constant's comment gave its reason as "the longest static variable in patterns.json is 5 chars", and ADR-097 kept letters at 6 because only 3 proper nouns were longer. On 2026-12-01 the production dictionaries held 245 variable-capable keys longer than 6 tokens, up to 13 (`亚利桑德罗-冈萨雷斯-伊纳里多`); 124 of them in `properNouns-f_ToiGiaiDaoDien` (film titles, Western names) and 59 in `properNouns-f_DuongThan` (technique names). None of these could fill a variable in Phase A, and a pattern around one failed without any error. The JS cache builder had the same cap of 6 for phrase entries (`MAX_PHRASE_TOKENS`, no phrase entry was longer yet).

## Decision

The span is derived, not chosen. `letter_variable_span` (`matcher.rs`) returns the longest key in the variable cache that is not a number entry, counted in chars (an upper bound on its tokens); `process_tokens` computes it once and passes it to Phase A, the estimator and `VariableLiteralIndex`, and Phase B widens it with its Phase A results as before. `#` keeps its own bound (ADR-097), so number entries are left out of the letter span. With no letter key the span is 0, and the index then skips only its narrow window; the wide window for leading-`#` patterns still runs. `PatternVariableCache.js` takes a phrase of any length that ends on a token boundary. `DEFAULT_MAX_VARIABLE_SPAN` stays only for tests and benches that call the matcher without a cache-derived span.

## Reasoning

**A variable binds only an exact cache key**, so a span longer than the longest key can never hit, and a shorter one drops the keys past it. The cache is rebuilt for every chunk from the words in that chunk, and most dictionary keys are 2 to 4 tokens (44,404 of 47,022), so the fixed 6 usually searched further than any key in the chunk.

**Measured on the ADR-096 corpus** (248 windows, 35,466 calls from the real engine, release binaries, frozen app data, old and new alternated twice, median of 5 runs per call):

| Per call | Old (2 runs, mean) | New (2 runs, mean) | Ratio | Old run-to-run spread |
| -------- | ------------------ | ------------------ | ----- | --------------------- |
| p50      | 0.0625 ms          | 0.0464 ms          | 0.743 | 1.008                 |
| p95      | 3.080 ms           | 1.203 ms           | 0.391 | 1.025                 |
| Total    | 26,157 ms          | 9,103 ms           | 0.348 | 1.013                 |

The results are identical in all 35,466 calls and all 248 final texts, and no run panicked. That corpus reads every book with one global dictionary set, so a second run read 40 windows each of 最佳导演 and 阳神 with each book's own dictionaries (12,434 calls): 78 calls (0.6%) had a key longer than 6 in the cache, and 1 result changed, the new binary matching a pattern rendered `ở trên người X` around 玛格丽特古德斯皮德, which the old one missed.

## Consequence

Any new caller of the matcher inside the two-phase processor must pass the cache-derived span; passing a constant reintroduces the silent drop. Pinned by `test_letter_variable_binds_the_longest_cache_key`, `test_leading_letter_variable_finds_its_literal_past_six_tokens`, `test_phase_a_variable_binds_the_longest_cache_key`, `test_leading_number_variable_is_found_when_the_cache_holds_only_numbers` (`tests/two_phase_test.rs`), `trailing_bonus_scores_a_following_letter_variable_as_long_as_the_cache_key` (`two_phase.rs`) and the Stage 1 length test in `PatternVariableCache.test.js`; each was confirmed to fail with its guard broken.

## Addendum 2026-12-30: superseded

The matcher and its cache are deleted. An entry of any length can fill a variable.
