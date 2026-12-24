# ADR-121: One Score Over All Matches, and a Span List as Output

**Status:** Decided (being built; the Reader and the Translator use it by default since 2026-12-24, and a setting for each switches it back)
**Date:** 2026-12-23

## Context

Today's engine runs five phases in a fixed order (ADR-004), and each phase picks the longest match among its own candidates only. Three guards had to be added where one phase cut another's longer entry (ADR-116, ADR-119, ADR-120), and a fourth conflict would need a fourth guard. Its output is text plus arrays without reliable positions, so highlighting searches the finished text for each word, which is why the two readings kept separate paths (ADR-002).

A prototype that scores all matches together was judged blind against today's engine on passages from the user's books: 67 better, 23 worse, 8 the same (#143). The full spec is #153; this ADR records its two central decisions.

## Decision

A native Rust engine in `src-tauri/src/engine` replaces `TranslationEngine.js` and `wasm-core`. It is built with no screen using it, then takes over the Reader and the Translator one at a time. Until the old engine is deleted, every ADR about it still holds.

### The scoring rule

Candidates are the active names, phrases, patterns, numbers and single characters, over text cut at line breaks and punctuation. Which split wins, in order:

1. **Fewest entries.** A single character is one entry, and so is a whole pattern, whatever is inside it. A run of Latin letters or digits that no entry holds counts as one too.
2. **Word counts, with a lean of 1 to the longer first word.** The lowest total wins, where each entry adds `−ln(its share of all counts) − (the position where it starts)`. The counts come from the user's own novels, an entry being counted only where every split with the fewest entries has it.
3. **The longer first entry,** if still tied.

For the same text: a pattern without variables, then a name, a pattern with variables, a number, a phrase, a single character. Between name dictionaries: the book's own, then general, then the rest. How to choose between two readings of one pattern is in #153, section 2.

### The span list

One request returns both readings, full translation and character-only; character-only can be asked for by itself. A reading is the finished text and a list of spans that covers **every source character exactly once**, in order.

| Field         | Holds                                                                                     |
| ------------- | ----------------------------------------------------------------------------------------- |
| `source`      | start and end in the text exactly as sent                                                 |
| `output`      | start and end in the finished text; none if the translation drops it                      |
| `kind`        | pattern, name, phrase, number, character, punctuation, untranslated, plain                |
| `translation` | as written in the dictionary, before capitals; none when the source text stands unchanged |
| `origin`      | dictionary and entry key; none for the number rule and for text no entry made             |
| `variables`   | patterns only: letter, both ranges, translation, origin, and `within` (below)             |

When a pattern fills a variable, that variable's `within` lists the origins of what fills the inner pattern, so that an entry used there can be told from one that is not used (#167). It is left out when empty.

One translation is not its entry's: right after a converted plain number (`520`, `2,700`), the character `两` is written `lượng`, the tael, where `characters` has exactly `lưỡng` (#175). It is an exception to #153, section 4 ("an entry's translation appears exactly as written"), kept from today's engine (GLOSSARY.md, "NumberLiangFix"). The span is still a character with that entry as its origin, and which split wins does not depend on it.

Ranges count UTF-16 units, as JavaScript strings do. Spaces the engine adds belong to no span. The text is written in one walk that records each span's place, and nothing edits it afterwards.

### One case list for both engines

`src/test/fixtures/engine-cases.json` says what a translation must be. `src-tauri/tests/engine_cases.rs` runs it on the new engine and `EngineCases.test.js` on today's, with the real WASM binary. Where the two should differ, the case holds today's answer and the reason.

## Alternatives Considered

**Keep the phases and add guards.** Each guard handles one pair of phases, and none can compare whole splits.

**Fewest entries, then plain word frequency.** Counting each entry wherever its characters occur gets `出现在` wrong (出 and 现在 are each more common). Counting only where every fewest-entries split agrees, with the lean, gave 187 better and 63 worse on fresh passages; without the lean, 206 and 94 (#139).

**Let the frontend place the words.** That is today's search in the finished text. A position recorded while writing cannot be wrong in that way.

## Consequence

- A phrase that only overlaps a name may now win (`穆家人马`), which drops half of ADR-119. A name cut this way is fixed by adding a longer entry.
- A phrase that only overlaps a number may win too, where ADR-120 kept the number: with `十分钟` in `phrases` and no `分钟`, `三十分钟` reads as `三` and `十分钟`. Accepted on 2026-12-23 rather than adding a guard against cutting a number.
- Two engines exist until the trial ends, and today's is not fixed meanwhile.
- The ADRs this replaces are marked superseded in the deletion step, not here.
- One walk reproduces today's finished text outside the changes the spec lists: `bun run finishing-check` compares the two on passages from every book (#160). It compares patterns with their variables already filled in, so how the walk fills them is left to the shared cases.
