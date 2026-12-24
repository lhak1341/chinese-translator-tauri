# src/utils — Gotchas

Rules for the engine (`TranslationEngine.js`), its tokens and phases, and the app files. Rules for one folder load with that folder, so when engine work reaches into one, open its file:

- [`pattern/`](pattern/CLAUDE.md): Phase 1, the Pattern Store, variables and their types
- [`dictionary/`](dictionary/CLAUDE.md): lookups, what a key can match, saved data
- [`highlighting/`](highlighting/CLAUDE.md): semantic arrays, segments, ordering by position
- [`text/`](text/CLAUDE.md): formatting, spacing, quotes, chunking
- [`wasm/`](wasm/CLAUDE.md): the wrapper's lifecycle and what a panic retires

---

## A wrong argument degrades silently

Nothing throws: the output looks plausible with a piece missing. Check the signature at the call site.

- **A `source` read off an untyped object** (`match.dictionary`, WASM's `result.translationSource`) or naming an inactive proper-noun dictionary ranks 999, below the character fallback. A wrong literal fails the type checks; these are `any`, so only `TokenClaim.ts`'s runtime log sees them.
- **`engine.initialize(options)` without `activeProperNouns`** falls back to `['properNouns']` and drops every novel dictionary. Pass all dictionaries, since the engine filters them; it never reads config from disk. Call site: `runEngineInit` in `useTranslatorEngine.js`.
- **A stand-in that can also be empty reads a real value as absent.** `||` loses a limit of `0`, `if (cached)` repeats the work for a cached `null`, and a query tested after folding drops input that folds away. Test the absence itself (`!== undefined`, the raw text's `trim()`).

---

## Code that looks redundant and is not

Confirm an entry still has a production caller before honoring it: two here once defended code that never ran. Before deleting anything, use the [Dead-Code Deletion](../../docs/guides/development.md#dead-code-deletion) checklist; an engine method with no caller may be a console tool.

- **`applyHierarchicalResults` checks no overlap.** `select_optimal_results` (`two_phase.rs`) guarantees there is none, and a check in JS would hide a bug there.
- **`postProcess` recovers orphaned followers** (`else if (token.translationSource)`) from the character dictionary. Reduced to a `continue`, it drops their text. `claimGroupedSpan`'s release loop is the other half (pinned in `TokenClaim.test.ts`).
- **Phase 4 reads no pattern setting**: it runs whether or not patterns loaded (ADR-006 addendum; pinned in `TranslationEngine.pipeline.test.js`).
- **A phrase cannot override a winning pattern**, whatever `resolveGlobalConflicts` says about equal lengths: Phase 4 skips every span holding a claimed token. The only lever is a competing pattern entry with fewer variables (`src/components/dictionary/CLAUDE.md`, "Pattern Variable Contract").
- **`checkSemanticArrayCorruption` must not check `translatedStart`/`translatedEnd`.** They are `-1` until `postProcess`, after all five phases, so it would flag every translation. Any new toast on `isCorrupted` reuses `corruptionToastShown`: the flag stays true once set.
- **Before clearing state in a targeted invalidation, grep who rebuilds it.** One emptied `properNounTranslations`, which only `initialize()` fills, and casing stopped until a reload (ADR-106).

---

## Implementations that must move together

Two copies of one rule drift, and no test sees it at the seam. Derive the copy from one owner, or pin both with a shared fixture; change the fixture first. Logic that uses the same data at a different granularity is not a copy.

| Rule                                               | Copies                                                                                                                              | Pinned by                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Number conversion (Phase 3)                        | `NumberProcessor.js`; `wasm-core/src/number_processor.rs` (spec only, ADR-041); `src-tauri/src/engine/numbers.rs` (ADR-121)         | `test-fixtures/number-parity.json`                    |
| 两 after a number (`lượng`)                        | `NumberLiangFix.ts`; `alone_after` in `src-tauri/src/engine/split.rs`                                                               | the 两 cases of `src/test/fixtures/engine-cases.json` |
| Phase 2 matching (leftmost, longer wins, deferral) | `applyProperNouns()`; `mask_spans` in `src-tauri/src/candidate_finder.rs`, which leaves out ADR-119's phrases on purpose            | `src/test/fixtures/coverage-mask-parity.json`         |
| The names a book is read with                      | `validateBookRecord` then `activeProperNounsOfBook()`; `active_names` in `src-tauri/src/word_counts.rs`, which reads the raw record | `src/test/fixtures/book-active-names.json`            |

Pattern variables are in `pattern/CLAUDE.md`, spacing and quotes in `text/CLAUDE.md`.

---

## Positions in `postProcess`

- **Every offset is a UTF-16 index into the NFC-normalized text.** `TextTokenizer.tokenize` normalizes first, so `token.start` need not point into the caller's string, and anything keyed by position must index the same NFC text.
- **Positions are chunk-local until the chunk's offset is added**: `chunkCharOffset` for characters, `chunkOffset` for tokens. Leading punctuation is a chunk of its own, so the first chunk with content may not start at 0 (`“金玉律！”` stored `[0,1,2]` for `[1,2,3]`).
- **Read `originalValue ?? value` when counting characters.** A grouped leader's `value` is the whole word, so `value` alone counts it twice and shifts everything after.
- **Nothing may change the text's length after positions are recorded.** `postProcess` takes `assembledPositions` from `assembleWithSpacing()` and then runs `cleanupFormatting()`, so a rule there that adds or drops a character (a space inside `99.9%`) shifts every later highlight. Run a new transform before the position loop, or prove it keeps the length.

---

## Tokens and claims

- **Write a match only through `placeSpan` or `placeGroupedSpan`** (`TokenClaim.ts`, ADR-109), which claim the tokens and record the unit from one `source`. Do not call `addUnit` beside them, hand-write a leader and follower loop, or set `translated`/`translationSource` elsewhere; pass `{ builder: null }` to place without recording. The Phase 5 sentinels and `NumberLiangFix` are the two exceptions.
- **The two shapes differ.** Phases 1 and 3 write the light one, with no `isGrouped` or `groupedWith`; Phases 2, 4 and 5 the grouped one. Both set `groupLeader`, so `groupLeader` alone does not tell them apart: `getSemanticTokens` drops only grouped followers.
- **Ask the owner, not the fields:** `isClaimed(token)` for whether a phase took it, `isPatternSource()` for a Phase 1 leader, `consumedSource()`/`isConsumedSource()` for the `_consumed` suffix. Hand-written versions of the first drifted into four shapes.
- **A span is a count of tokens, spaces included, from the walk that built the lookup text**: `match.tokenLength`, from `findMatchesAtToken`. Do not recount it from `match.word` (`墨 子` claimed 2 of its 3 tokens), and do not look a phase's matches up in text rebuilt from tokens, which runs behind `token.start` after such a name (ADR-108 addendum).

## Phases

- **Phase 2 defers a match when a strictly longer one starts inside its span**, so 日元 does not take the 元 of 元始圣人. At equal length the earlier start wins.
- **Each phase compares lengths only among its own candidates, so an earlier one can cut a later one's longer entry.** Three guards cover it; a fourth such conflict needs its own guard, not a new phase order (ADR-004). In each, only a strictly longer entry holding the whole of the other wins, except as noted:
  - **Name over pattern** (`NameSplitGuard.ts`, ADR-116): overlap is enough, and at equal length a name covering exactly the span of a pattern with variables wins too. It runs after Rust's selection, so a result the dropped one beat does not come back.
  - **Phrase over name** (`PhraseOverName.ts`, ADR-119): placed in Phase 2. Left to Phase 4, a number inside it could be claimed first.
  - **Phrase over number** (`PhraseOverNumber.ts`, ADR-120): placed at the start of Phase 3. It searches only at `NUMERAL_CHARS` (`pattern/Numerals.ts`); a search at every token is too slow.
- **Phase 5 and the character-only pass are point lookups** (`lookupCharacter`): every `characters` key is one code point, so a longer key never matches (ADR-087).
- **The character-only pass writes nothing to `this.*`.** It records into a private builder in `text/CharOnlyAssembly.ts` (`recordMatches: false`; pinned in `TextFinishing.test.ts`). It leaves punctuation to `cleanupFormatting`'s scan (ADR-089), because `applyMatchToTokens` ignores a punctuation start.
- **Never read a shared slot after an `await` for a value of this call.** Chunks translate at once, each running to its first `await`, so a `this.<field>` or module-level record holds the last writer's value. Take it into a local first, pass it as a parameter, or key it by the call's own token array. Calls from the two tabs never overlap (`EngineAccess`, ADR-085).

---

## State has one owner

Each of these once had copies, and the copies drifted.

- **Engine teardown: `destroy()`**, run before every replacement. No manual cache clearing in a reload path.
- **App file cache, lock and unread refusal: `createAppFile`** (`appFile.ts`; GLOSSARY.md "App file"). A file's module supplies only IPC calls, a parser and its failed-read behavior: no `let cache`, hand-made lock or `unread` flag, and no save that is not a `transform`. A component reads one only through `useAppFile` (`src/hooks`), never a mount-time load effect.
- **Dev console commands: `installDevConsole(engine)`** (`__devtools__/DevConsole.js`), not `App.jsx` or `Translator.jsx`. No test runs them and two have rotted, so run a new one by hand once.

📖 `// @ts-check` patterns and testing gotchas: [`docs/guides/gotchas.md`](../../docs/guides/gotchas.md#ts-check-coverage) ([testing](../../docs/guides/gotchas.md#testing-gotchas)).
