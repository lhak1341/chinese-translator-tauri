# ADR-120: A Number Never Wins Inside a Longer Phrase

**Status:** Superseded by ADR-121 (2026-12-30); its examples stay as cases
**Date:** 2026-12-22

## Context

Numbers run before phrases, and the phase order is fixed (ADR-004). Each phase picks the longest match only among its own candidates, so nothing compared a number with a longer phrase around it. `十二` cut `十二生肖` ("12 con giáp", in `phrases`), which read "12 sinh tiêu", and `一十` cut `一五一十` ("một năm một mười"). ADR-116 and ADR-119 settled the same conflict for patterns against names and names against phrases.

## Decision

Before Phase 3 converts any number, it looks for `phrases` entries that cover a whole number and are longer, and places those (`src/utils/PhraseOverNumber.ts`, called by `TranslationEngine.placePhrasesOverNumbers`). The rule is ADR-119's `phraseHoldingName`, with the number in the name's place. The number keeps its claim when:

- the phrase is the same text as the number, or only overlaps it;
- the phrase covers a token an earlier phase claimed;
- the phrase would cut another number, at its start or its end.

The phase order is unchanged, and entries gain no new field.

## Reasoning

**Outside `NumberProcessor`.** What it converts is pinned by `test-fixtures/number-parity.json` against the Rust spec (ADR-041), and neither side knows about dictionaries. The rule only decides which numbers reach it.

**Only at a numeral.** `findLongestNumberMatch` tries up to 21 spans against every conversion pattern. Running it at every token as well made translation about 19% slower, so the rule asks only where a token is one of `NUMERAL_CHARS`; every conversion pattern starts with one.

**Measured on the real engine** (2026-12-22, a frozen copy of app data, the `src/wasm` binary, 57 books each with its own dictionary set and fiction dictionary, rule off against on in one process, order alternating). Three `phrases` entries hold a shorter number, and they appear 232 times in the 57 books:

| Entry      | Places | Rule acted | Dictionary reading, off | On  |
| ---------- | ------ | ---------- | ----------------------- | --- |
| `一五一十` | 178    | 178        | 0                       | 178 |
| `十二正经` | 46     | 41         | 46                      | 46  |
| `十二生肖` | 8      | 7          | 1                       | 8   |

`十二正经` already read the same word by word; it is now one unit for highlighting. In 342 random windows of 1,500 characters the rule acted in 1. No passage changed where the rule had not acted. The random windows took 40.2 s with it and 39.3 s without in one run, 42.0 s and 42.1 s in another.

## Consequence

A phrase can now win over a number, but only when it is strictly longer and holds the whole number. At equal length the number wins, as before. A phrase placed here is claimed before Phase 4, so a longer phrase that overlaps it there loses.

Pinned by `PhraseOverNumber.test.ts` and the ADR-120 block in `TranslationEngine.pipeline.test.js`; each guard in `PhraseOverNumber.ts` was confirmed to fail a test when broken.

## Addendum 2026-12-30: superseded

The guard is deleted, and the scoring rule decides. A phrase that holds a whole number still wins; one that only overlaps it may win too (ADR-121, "Consequence").
