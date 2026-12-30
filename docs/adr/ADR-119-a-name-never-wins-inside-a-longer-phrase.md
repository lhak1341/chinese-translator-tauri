# ADR-119: A Name Never Wins Inside a Longer Phrase

**Status:** Superseded by ADR-121 (2026-12-30); its examples stay as cases
**Date:** 2026-12-10

## Context

Proper nouns run before phrases, and the phase order is fixed (ADR-004). Each phase picks the longest match only among its own candidates, so nothing compared a name with a longer phrase around it. With `properNouns-_DotA` active, `大招` ("ultimate") cut the idiom `树大招风` ("cây cao đón gió", in `phrases`), which read "Thụ ultimate gió". ADR-116 settled the same conflict between patterns and names.

## Decision

Before Phase 2 claims a name, it looks for a `phrases` entry that covers the whole name and is longer, and places that entry instead (`src/utils/PhraseOverName.ts`, called by `applyProperNouns`). The longest such phrase wins. The name keeps its claim when:

- the phrase is the same text as the name, or only overlaps it;
- the phrase covers a token an earlier claim took;
- a name starting inside the phrase runs past its end, since the phrase would cut that name.

The phase order is unchanged, and entries gain no new field.

## Reasoning

**A rule, not a property on the name.** A list of phrases on `大招` where it does not apply would have to be kept by hand for every name, and each new name could bring the fault back. The phrase entry already says what the longer text means.

**Full containment only.** Counted over 11.4M characters sampled from the 57 books, each with its own dictionaries (a Python approximation that ignores patterns): 138 places, 29 distinct pairs, where a phrase holds a shorter name, and the phrase was the better reading in nearly all. In the 40 places (15 pairs) where a longer phrase only overlaps the name, either can be right: `顾` + `老太太`, but `穆家` + `人马`. The name keeps those.

**Placed in Phase 2, not left for Phase 4.** Skipping the name and waiting would let Phase 3 claim a number inside the phrase, and then neither the phrase nor the name is read.

**The candidate finder does not follow.** Its coverage mask (`mask_spans`) hides names the book already has. A name inside a phrase is still a known name, so it stays hidden.

**Measured on the real engine** (2026-12-10, a frozen copy of app data, the `src/wasm` binary, 57 books each with its own dictionary set and fiction dictionary, rule off against on in one process): in 342 random windows of 1,500 characters the rule acted in 3 and changed the text of 1; in 89 passages picked for holding such a phrase it acted in 75 and changed 65. No passage changed where the rule had not acted. The random windows took 38.6 s without it and 38.9 s with it (a single run).

## Consequence

A phrase can now win over a name, but only when it is strictly longer and holds the whole name. Of the 64 pairs seen, four are a matter of taste: `大英雄` over `英雄` ("hero"), `小精灵` over `精灵` ("elf"), `小妖精` over `妖精` ("goblin") and `今天子` over `天子`. Where a book needs the name's wording, add the longer text to one of its proper-noun dictionaries: at equal length the name wins. Phase 1 is untouched, so a pattern can still bind a name that sits inside a phrase.

Pinned by `PhraseOverName.test.ts` and the ADR-119 block in `TranslationEngine.pipeline.test.js`; each guard was confirmed to fail a test when broken.

## Addendum 2026-12-30: superseded

The guard is deleted, and the scoring rule decides. A phrase that holds a whole name still wins, by fewer entries. One half is dropped on purpose: a phrase that only overlaps a name may now win (ADR-121, "Consequence").
