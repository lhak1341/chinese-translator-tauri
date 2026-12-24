# Domain Glossary

## Native engine

The Rust engine being built to replace `TranslationEngine` (ADR-121, `src-tauri/src/engine`). The Reader reads books with it while `config.reader.nativeEngine` is on (the Configuration tab's checkbox, on by default since #169; unticked, the Reader goes back to today's engine at once); chapter titles, the Candidate finder's readings and the Add form's "Full" line opened from the Reader come from it too (#166). The Translator tab uses it while `config.translator.nativeEngine` is on, a second checkbox beside the first, on by default since #171 ("Native document"). `bun run explain` prints its result, and what lost to it and why (the **explain request**, `Engine::explain`: never part of a translation).

- **Reading**: finished text plus its spans. One request returns two: the full translation, and character-only (every character by itself).
- **Span**: a stretch of the source, what it became, and where it sits in both texts. The spans of a reading cover every source character exactly once.
- **Entry**: what a split is counted in. A name, phrase, number, whole pattern or single character is one entry; so is a run of Latin letters or digits that none of them holds.
- **Split**: one way of covering a text with entries. The engine picks the split with the fewest, and settles a tie by word counts.
- **Index version**: each rebuild of the dictionaries' index gets a higher one, and every translation carries the one it was made with. The newest is in `src/utils/dictionary/EngineIndexVersion.ts`; a line made with an older one is translated again. So every saved edit, and a dictionary turned on or off, shows in the Reader by itself (#167): the Reading Anchor holds the place, and a lit entry stays lit by its Chinese characters, whichever entry holds them now.
- **Index fault**: what is wrong with the newest index, in the same module: none could be built, the last rebuild failed (the text still shows the one before), or some dictionary files could not be read. `EngineIndexBanner` says it in the Reader and the Translator while they use this engine, and the next good build clears it (#181). Nothing retries by itself.
- **What won**: the message after an Add from selected text whose entry is not used at the selected place, such as “Saved, but “宗主的石室” (pattern X的Y in patterns) was used here”. Asked once the index holds the entry, over the whole line it was selected in; an entry used inside a pattern counts as used. The rules are in `src/utils/reader/AddedEntryUse.ts`.
- **Finishing walk**: writes the text of a split, once, front to back: spacing, capitals and marks, by the same rules for both readings (spec #153, section 4). It records each span's place as it writes, so nothing may edit the text after it. `finish` in `src-tauri/src/engine/finish.rs`.
- **The book's own text**: letters and digits no entry claims (Latin, mostly), with the ASCII marks, spaces and apostrophes between two of them (`3.1cm`, `don’t`). The finishing walk writes it as the book has it.
- **Word counts**: how often each entry appears in the user's own novels, taken only where every split with the fewest entries has it. Kept in `word-counts.json` in the app data folder, a file that can always be rebuilt (`src-tauri/src/word_counts.rs`; what is counted is `src-tauri/src/engine/counting.rs`). A pattern is not counted: its cost is the sum of its fixed text and what fills it, so the file also counts every place where fixed text that is no entry occurs.
- **Added entry's count**: the keys a save made new (`onSaved` lists them; a changed translation or type is none) are counted over every novel before the index is rebuilt, so the text refreshes with their real counts. Only the lines that can hold one are read: about 0.15 s, 0.6 s for a very common word (`WordCounts::count_added`). More than `LARGE` (1,000) new keys, as from an import, are a full count of about 8 s.
- **Launch recount**: once per run of the app, after the first index is built, Rust compares the dictionaries' keys and the novels' files with what the counts were made from (`counted_from` in `word_counts.rs`). If they differ it counts everything on three threads, about 13 s, and writes the file **for the next launch**: the counts in use change only by the user's own edits.
- **Lean**: the advantage a split has for a longer first word, one point (a likelihood of about 2.7 times) per character. `Total` in `src-tauri/src/engine/split.rs`.
- **Reading of a pattern**: one way patterns fit a stretch of text: which goes outside, and what fills each variable. `Rank` in `src-tauri/src/engine/patterns.rs` holds the five steps that choose between them (spec #153, section 2).
- **Title pattern**: one variable at the start, then fixed text without 的 or 地, and a translation that also starts with the variable (`X先生`). It stays next to its name.

- **Index**: the active dictionaries as the running app's engine looks them up (`EngineIndex` in `src-tauri/src/engine_index.rs`). Built whole from the saved files, about 25 ms in a release build, and only replaced, never patched. Rust holds nothing else of the dictionaries: the Dictionary Store owns them.
- **Index version**: a number each rebuild takes, higher than every earlier one's. A translation carries the version of the index it was made with (`indexVersion`), so one made before an edit can be dropped.
- **When it is rebuilt**: `createEngineIndexSync` (`src/utils/dictionary/EngineIndexSync.ts`) asks once after each saved change (the Dictionary Store's `onSaved`), Cmd-R's reload included, and when the active list changes. `useEngineIndex` hands it that list as the open book's binding implies it, and waits while a book's answers are being applied. The word counts are read from the file once; after that only an added entry's count changes them.

Entry point: `Engine` in `src-tauri/src/engine/mod.rs`.

## Native document

The Translator tab's text on the native engine: `NativeDocument` in `src/utils/NativeDocument.ts`, a plain class with `useNativeTranslation` as its React adapter. It holds the text's lines and each one's translation (`readNativeLines`, as in the Reader), and translates all of them a request at a time: from the top line on screen down, then the lines above, about 2,000 characters first and twice as many each time up to 32,000. A new text, a new index version, Stop and a hidden tab end the run, and a late answer lands nothing. Old lines stay until their new ones land, each panel's top line keeps its place (`src/utils/ui/TopLine.ts`), and the lit entry is kept by its Chinese characters. `NativeTextPanel` draws one panel.

## ChunkPostProcessor

Phase 5 post-processing over `TextChunk[]` arrays: punctuation translation and text reconstruction. Separated from `TextChunker` so that post-processing bugs have a single locality and the methods are testable with a `TextChunk[]` fixture without constructing a `TextChunker`.

Owns: `translatePunctuation(chunks, translateText)` (delegates to `translatePunctuationNormally` + `fixAngleQuotePositioning`; it runs twice per translation, once per batch and once over every chunk, and is idempotent because each run derives `translatedPunctuation` from the chunk's source `punctuation` (never from its own earlier output) and then decides the comma spacing; the dictionary is applied by `DictionaryManager.translatePunctuationText`, one longest-key-first scan over the punctuation trie that the engine hands in as a function, so a multi-character key like `……` works and a value is never looked up again), `reconstructText(chunks)` (Full Translation, both the per-batch and the final reconstruct; returns a string and never NFC-normalizes, which `finishFullText` does once over the whole text). Internally owns a `PunctuationProcessor` instance (constructed with no args; no injection needed — only one implementation exists).

`fixAngleQuotePositioning` handles the chunker's empty-chunk representation of `《` (a leading `《` is its own empty chunk): it moves the quote onto the next chunk's `openingPunctuation` and writes no `startedBy`, so the sentence-start context stays on the quote-only chunk for `applySmartCapitalization`'s walk-back. `「` (U+300C) is skipped by it — `QuoteProcessor.isOpeningQuote('「')` returns false; `applySmartCapitalization`'s walk back through empty chunks covers it. The WASM chunker that once accumulated `《` into the previous chunk is deleted (ADR-079).

`TranslationEngine` holds `this.chunkPostProcessor = new ChunkPostProcessor()` alongside `this.textChunker`. Both `translatePunctuation` call sites and all 3 `reconstructText` call sites go through `this.chunkPostProcessor`. `_computePunctuationSpacing` is the private spacing rule set under `reconstructText`; `_isThousandsSeparator` feeds it and `translatePunctuationNormally`.

Entry point: `src/utils/text/ChunkPostProcessor.js`. Not barrel-exported — callers import it directly.

## CharOnlySpacing

The character-only mode's spacing decision — `needsSpaceCharOnly(currentToken, nextToken, translatedValue, bufferEndsWithSpace)`, a third adapter alongside `needsSpace()` (`src/utils/text/TextAssembly.js`, the Full Translation path's spacing rules).

**Deliberately not the same function as `needsSpace()`.** `needsSpace()` decides spacing from already-translated segment text (Full Translation prebuilds segments, then assembles). Character-only mode appends one token's translation at a time and hasn't translated `nextToken` yet when the spacing decision is made — so `needsSpaceCharOnly` decides from the original (untranslated) token stream instead. This input-timing mismatch is why the extraction gives it its own module and its own characterization tests (`CharOnlySpacing.test.ts`) rather than folding it into `test-fixtures/text-assembly-parity.json`'s parity contract — a real shared contract would need the two functions to agree on what "the text" means, which they don't. Reshaping character-only mode to translate-first-then-assemble (enabling literal code reuse) was considered and rejected: it's the same shape of consolidation ADR-002's sibling highlighting system already tried and measured a 63% regression from.

Pure extraction, no behavior change — `bufferEndsWithSpace` (whether the assembled output already ends in a space) is passed in as a scalar so the function stays pure despite depending on accumulated-output state for its punctuation branch.

Entry point: `src/utils/text/CharOnlySpacing.ts`. Not barrel-exported — sole caller is `TranslationEngine.js`'s `translateWithCharactersOnly()`.

## TextFinishing

"Assembled text → final text", one named entry point per translation mode.

Interface (all pure, text in and text out):

- `finishFullText(text)`: `cleanFullText` then NFC. The Full Translation final text.
- `cleanFullText(text)`: `normalizeLineWhitespace`, no NFC. The progressive path cleans each batch with this before the whole text is finished.
- `finishCharOnlyText(text, translatePunctuation)`: `cleanupFormatting` (`capitalizeStart: true`, which applies the whole punctuation dictionary first through `translatePunctuation`, the `DictionaryManager.translatePunctuationText` scan), `applyCharOnlySupplements`, NFC.
- `normalizeLineWhitespace`: the whitespace rule, exported for its tests. Letter/digit spacing (`abc123` → `abc 123`) is a `cleanupFormatting` rule, so Full Translation runs it per chunk with proper-noun spans protected (`5th Avenue` stays whole).

**The modes differ on purpose.** Character-only does not run `normalizeLineWhitespace`: a line's leading indentation (a `U+3000` paragraph indent) survives, as `translateWithCharactersOnly` has always said it preserves whitespace, and Full Translation strips it. Character-only's whole-text `trim()` inside `cleanupFormatting` still drops a trailing newline, which Full Translation keeps. Character-only gained the letter/digit spacing (`abc123` → `abc 123`; digits next to Chinese were already spaced at token level by `needsSpaceCharOnly`) and the NFC, so an NFD dictionary value no longer breaks segment boundaries there either.

**Callers record click-to-highlight positions AFTER finishing**, because it changes length (see `src/utils/CLAUDE.md`, "Positions in `postProcess`"). `translateWithCharactersOnly` finishes before its position-metadata loop.

**A thousands separator is not finishing's job.** `2,700` stays `2,700` in both modes, but a post-hoc `(\d), (\d)` regex would also merge a genuine list (`1, 2`). The rule needs the source comma, so `ChunkPostProcessor._isThousandsSeparator` owns it (an ASCII `,` between a digit-ended chunk and a digit-started chunk; full-width `，` is always a clause comma), asked by both `translatePunctuationNormally` and the reconstruct spacing. `translatePunctuation` takes an `allChunks` argument because a progressive batch holds only the translatable chunks and skips a digit-only `700`, so the comma's neighbour must come from the full list.

Pinned by `TextFinishing.test.ts` (the entry points, plus one engine-level parity block per mode) and `ChunkPostProcessor.test.js`.

Entry point: `src/utils/text/FormattingPasses.ts`. Not barrel-exported — `TranslationEngine.js` imports it directly.

## TextPositionMapper

Owns the single Chinese-text-order comparator: `resolveTokenIndex(tokenIndex)` (missing/negative sorts last, `Number.MAX_SAFE_INTEGER`) and `compareByTokenIndex(a, b)`. Was independently reimplemented with disagreeing missing-tokenIndex fallbacks (`?? 0` vs `?? Number.MAX_SAFE_INTEGER`) at 2 sort sites in `SegmentPrecomputer.ts` and as part of a two-key sort in `TranslationEngine.js`'s word-level builder before being unified. `CharacterOnlyBridge.ts`'s occurrence-counting scan is a different shape (linear scan, not a sort) and does not use this comparator.

Entry point: `src/utils/highlighting/TextPositionMapper.ts`, re-exported from `src/utils/highlighting/index.ts`.

## TokenClaim

The span claim: the one place a phase writes a match onto the token array (architecture review 2026-10-10, round 26, candidate #2). The leader token keeps the translation, every other token of the span is a follower consumed by it (`translated: null`, source `<leader source>_consumed`, `groupLeader` pointing back), per the consumed-token contract in `TranslationSourcePriority.ts`. Two shapes, because `postProcess` and highlighting read them differently:

- `claimSpan(tokens, startIndex, endIndex, source, translated, activeProperNouns?)` — the light shape, for Phase 1 patterns and Phase 3 numbers. No `isGrouped`, no `groupedWith`, the leader's `value` untouched, so a pattern-consumed token keeps its text.
- `claimGroupedSpan(tokens, startIndex, tokenSpan, source, translated, groupedText, activeProperNouns?)` — the grouped shape, for Phase 2 proper nouns, Phase 4 phrases and Phase 5 characters. Also marks the span `isGrouped`, records `groupedWith` and `originalValue`, and rewrites the leader's `value` and `end` to the grouped text. When it overwrites an earlier phase's leader it releases that leader's followers beyond the new span. A one-token span is a plain leader.

Both log (never throw) a leader with no translation and a source `getSourcePriority` does not rank, which closes the "unknown source ranks 999" gap for the plain-JS callers `tsc` cannot check. The Phase 5 sentinels (`untranslated-chinese`, `preserved-*`) and `NumberLiangFix` write tokens directly and stay outside it.

- `isClaimed(token)` — the read side (architecture review round 32, candidate #3): `translated !== null || translationSource`. Every phase's skip test and span check uses it, and so does `NumberProcessor`. Two fields are enough because every writer of `isGrouped`, `groupLeader` or `translated` sets `translationSource` in the same call, and the orphan release clears them together.

- `placeSpan(tokens, startIndex, endIndex, source, translated, originalText, sink, activeProperNouns?)` / `placeGroupedSpan(tokens, startIndex, tokenSpan, source, translated, groupedText, sink, activeProperNouns?)` — **Placement** (ADR-109): the claim above, then the match's semantic unit recorded from the same `source` and `translated`, so a token and its unit cannot disagree. `sink` is `{ builder, chunkOffset }`: `builder: null` claims without recording (the character-only pass), and `undefined` is logged. Every phase that claims places; `addUnit` is called directly only where no claim exists (the Phase 5 pass-through branch, `CharOnlyAssembly`).

Interface: pure mutation of the passed `tokens` array and the `sink`'s builder (`isClaimed` only reads); no `this`, no engine state — testable standalone. Entry point: `src/utils/TokenClaim.ts`. Not barrel-exported — callers are `TranslationEngine.js` and `NumberProcessor.js`. Pinned by `TokenClaim.test.ts` and, field by field per phase, `TokenState.characterization.test.js`.

## UnitHighlightPredicate

The shared "is this unit highlighted" check for the 3 Clickable* components (`ClickableOriginalSemantic`, `ClickableTranslationSemantic`, `ClickableTranslationOptimized`).

Interface: `isUnitHighlighted(unitIndex, ...highlightValues)` — variadic so it covers all three shapes (a single value for every component today; the variadic form is kept for any caller that needs an OR). Each value can be `number | number[] | null | undefined`. `-1` is treated as the codebase-wide "cleared" sentinel (see `HighlightResolver.ts`) and never matches, even in the pathological case where `unitIndex` itself were `-1`.

Entry point: `src/utils/highlighting/UnitHighlightPredicate.ts`, barrel-exported from `src/utils/highlighting/index.ts`.

## HotkeyDispatchTable

The pure dispatch table that maps (key + modifiers + app context) → `HotkeyAction | null`. No side effects, no React, no DOM. Input: a `KeyboardEvent`-shaped object (`key`, `metaKey`, `ctrlKey`, `shiftKey`) plus `MatchHotkeyContext` (`visibleTab`, `ownTab`, `canUndo`, `canRedo`, `isInputFocused`). Output: a discriminated union action tag, or `null` if no shortcut matches.

Two terms belong to it. The **visible tab** is the tab on screen, read from `VisibleTabProvider` — never inferred from a component being mounted, since every tab stays mounted. The **hotkey owner** (`ownTab`) is the tab a registration belongs to, or `'app'` for the tab container's own. Several registrations hear every key, so the table answers a registration only while its owner is the visible tab (an `'app'` one always), then applies each action's own tab rule against the visible tab. Every tab rule lives in the table, none in the hook or at call sites.

_Avoid_: active tab (for the owner; it read as "the tab showing" at one call site and "my tab" at another, which is how Cmd+Z on the Reader came to undo a dictionary edit).

Key normalisation: `event.key.toLowerCase()` is used throughout so `Cmd+Shift+Z` (browser yields `key='Z'`) and `Cmd+Z` (`key='z'`) both land in the same branch, discriminated by `shiftKey`. `Cmd+Shift+R` returns `null` (explicit `!shift` guard on `reloadDictionary`).

`useHotkeyHandler` calls `matchHotkey`, then `event.preventDefault()`, then a `dispatch` switch that invokes the appropriate callback ref. All clipboard I/O, toast calls, and React wiring stay in the hook — they are not part of the dispatch table.

Entry point: `src/utils/ui/HotkeyDispatchTable.ts`. Called exclusively from `useHotkeyHandler`.

## AppearanceSettings (hook)

The edit and CSS application layer for the Appearance tab. The saved settings, their load state and an unreadable file's reason come from `appearance.json`'s App File through `useAppFile(appearanceFile)`; the hook renders `draft ?? saved ?? DEFAULT_APPEARANCE` and owns only the `draft` (an edit not saved yet), the rejected typed text, and the save error. Every save goes through one `commit(next)` (via `saveAppearanceConfig`): on blur when there is a draft, and at once on a reset, the follow switch, a UI size or a face choice. A landed save drops the draft unless a newer edit replaced it; a failed one keeps it on screen with the error. `error` is the save error, else the unreadable file's reason. CSS custom properties are applied to `document.documentElement` via `applyAppearanceToCssVars` (exported from `AppearanceReducer.ts`) once the file has loaded or failed, never while it is unloaded. Two call sites apply CSS vars: this hook (on every change to what it renders) and `App.jsx` (startup bootstrap before `AppearanceManager` mounts, to prevent FOUC). The variable names come from the Appearance property table (`appearanceCssVar`), and `applyAppearanceToCssVars` writes each box's in one loop after applying its face: adding a text setting is a table entry, a field in `FIELD_GROUPS` and a default.

Typing is checked by the same Appearance properties as loading. A value its property rejects stays in `rejectedText` (by `section.property`), and the field shows it with the kit's `invalid` border, while the settings, the CSS variables and the file keep the last accepted value. A blur or a reset drops it, so the field returns to that value and an unchanged file is not rewritten. The UI Font takes any text: an empty one restores the kit face.

`characterOnlyFollowsFullTranslation` is stored inside `AppearanceSettings` only (no separate state). When the flag is set, `handleFontChange` automatically mirrors any Full Translation property change to Character Only in the same edit (`applyFontChange`).

The two Vietnamese boxes carry a reading `face` (`serif` / `sans` / `custom`, lhak-style-guide adoption ticket 16, as FanFiction Reader's). `resolveReadingType` (`AppearanceReducer.ts`) turns a section into the family, tracking and weight it renders: Serif and Sans are the kit's Bookerly (400, 0em) and Work Sans (430, -0.02em) whatever the saved fields hold; Custom is the saved `fontFamily`, `letterSpacing` and `fontWeight`. `wordSpacing` is the reader's on Sans and Custom; Serif renders `normal`. The Appearance tab shows Font, Weight and Letter Spacing only on Custom, and Word Spacing on Sans and Custom. A file saved before faces gets one from its stack's first family (`appearanceConfig.inferFace`).

All returned handlers are stable; they read what is shown through `draftRef` and the App File's own state, not the last render, so an edit made before React re-renders is not lost.

Entry point: `src/hooks/useAppearanceSettings.ts`. Used exclusively by `AppearanceManager` in `src/components/appearance/AppearanceManager.tsx`.

## PatternEntryRules

The canonical home for pattern-entry variable rules — called by `PersistTimeValidator.ts`, which the form and every write share.

Rules, both operating on the `PatternTemplateEngine.isVariableChar`-based extraction (a capital letter fused to a real word, e.g. the `Y` in "Yến", is never read as a variable). This module no longer owns the letter set: `PATTERN_VARIABLE_LETTERS` (X/Y/Z/`#`) lives beside `isVariableChar`, which both pattern matchers now share with the validator — see `src/utils/pattern/CLAUDE.md`, "What is a variable":

- **Structure** (`checkVariableStructure(source)`) — source-only, so it can run before a translation exists: each of X/Y/Z may appear **at most once**, and variables must be introduced in order — Y requires X, Z requires Y. `X给X` and `是Y的` (Y without X) are both invalid.
- **Symmetry** (`checkVariableSymmetry(source, translation)`) — full bidirectional check: every variable in source must appear in translation, and every variable in translation must appear in source.
- `validatePatternVariables(source, translation?)` composes both — runs structure always, symmetry only once `translation` is non-blank (supports form-time's progressive-typing UX, where the translation field may not be filled in yet).

Entry point: `src/utils/dictionary/PatternEntryRules.ts`.

## PersistTimeValidator

The one home for "is this entry valid for this dictionary". The Add/Edit form (`useDictionaryEntryForm`) and the persist path (`planAdd` and `planUpdate` in `DictionaryEdit.ts`, which add, update, patch and rename all pass through) call the same function, so a rule cannot hold on one and not the other. A move writes no new value: `planMove` is gated by `canMoveBetween` alone, and a move into a lookup table such as `characters` is refused there.

Exports:

- `checkEntry(dictionaryId, source, translation) → { base, character, pattern }` — one message per rule, `null` where it passes; the rules are independent of each other. `base`: empty check + `MAX_ENTRY_LENGTH` (10 000, the DoS limit) and an unknown dictionary id. `character`: a `characters` source is at most one character, counted in code points (a lone 𠮷 passes). `pattern`: `PatternEntryRules.validatePatternVariables`, for `patterns*` dictionaries.
- `firstEntryError(check) → string | null` — base, then character, then pattern.
- `validatePersistEntry(dictionaryId, source, translation) → string | null` — `firstEntryError(checkEntry(…))`.
- `baseValidation`, `MAX_ENTRY_LENGTH`.

The form derives one `checkEntry` result from what is typed on every render (`useMemo`, no state, no debounce) and reads everything off it: `showCharacterValidation` and `showPatternValidation` from `check.character` and `check.pattern`, so the live flags still show while the translation is empty, and `isFormValid` as `firstEntryError(check) === null`, so Save is disabled exactly when submit would refuse. Until 2026-10-13 the flags were state with three writers, and a 300 ms debounce re-checked the source against the translation it closed over, flagging a pattern entry fixed within that window. The character rule is enforced on every add, update, patch and rename; a move into `characters` cannot happen. Existing entries are not re-validated; only a write is.

Entry point: `src/utils/dictionary/PersistTimeValidator.ts`. Not barrel-exported — callers import it directly.

## EntryValue

A dictionary entry's value: reading it (`entryFields(value)` — every field for both the string and the object shape, absent metadata as `false`/`''`/`{}`; the UI reads entries only through it, while load and trie paths keep their own shape-validating checks), and the pure pieces of changing one field (`applyEntryPatch`, `toggleVariableType`). Also the single "build a dictionary entry's metadata object" function — `buildEntryMetadata({allowAsPatternVariable, semanticType?, allowedVariableTypes?}) → DictionaryEntryMetadata`.

**No dictionary-type gate, by design.** `planAdd`/`planUpdate` (`DictionaryEdit.ts`) are the sole real authority on whether metadata is kept — it decides object-vs-string storage purely from `dictionaryId`, discarding whatever this function returns for pure lookup-table dicts (`characters`/`conversion`/`punctuation`) regardless of shape. The three old gates were redundant with that, not competing sources of truth — no live bug existed before unification (unlike `MoveDialog`'s candidate #1), just three reimplementations of something a fourth place already owned. The dropped `allowedVariableTypes` patterns-only restriction was similarly dead in practice: the only UI that ever mutates `allowedVariableTypes` (`TypeToggleCell` in `VirtualRowComponent`, `SemanticTypePicker`'s X/Y toggle block) is itself patterns-gated, so the field structurally can never be non-empty for phrases/properNouns regardless of whether this function re-checks it.

Entry point: `src/utils/dictionary/EntryValue.ts`, barrel-exported from `src/utils/dictionary/index.ts`. `buildEntryMetadata` is called from `VirtualRowComponent.tsx`'s source-rename commit, `useDictionaryEntryForm.ts`'s submit handler, and `patchEntry` (`useDictionaryCRUD.ts`) — the one place a single-field edit (badge, toggle, inline translation, Rules-tab Matches view) is turned into a full update.

## MatchComparator

The single dictionary match ordering rule (ADR-010: specificity over provenance). Longer match wins; equal-length matches tie-break on lower priority number. Was independently reimplemented at 4 sites (JS sequential, JS parallel, WASM lookup, lookup-index post-fetch sort) before being unified — one of the 4 sites carried a `?? 0` undefined-priority guard the other 3 didn't need.

Interface: `compareMatchesBySpecificityThenPriority(a, b): number`, taking `{ word: string; priority: number }`. Priority is a required field; every caller has one (the only caller that could lack it, the Rust lookup index's post-fetch sort, was deleted with the index, ADR-108).

Entry point: `src/utils/dictionary/MatchComparator.ts`. Not barrel-exported — all 3 callers live inside `src/utils/dictionary/`. Called from `DictionaryManager.findAllMatches`.

## NumberProcessor

Phase 3 number conversion — pure JS, no WASM path. `TranslationEngine.js:348` instantiates `this.numberProcessor = new NumberProcessor()` once at construction; the Phase 3 call site (`TranslationEngine.js:6317`, inside a try/catch at `:6306-6353` that logs and continues on failure) calls `processTokens(tokens, options)`, the class's one public entry point. ~22 internal conversion helpers (`convertFourDigitYear`, `convertHundreds`, `convertThousands`, `convertPercentage`, `parseChineseNumber`, etc.).

`wasm-core/src/number_processor.rs` still compiles (kept as a spec/parity test suite per `wasm-core/CLAUDE.md`) but carries no `#[wasm_bindgen]` export and has zero runtime callers — do not confuse it with this module when debugging a number-conversion bug; the real behavior is entirely in this file.

**What it converts is pinned once, in `test-fixtures/number-parity.json`**: cases of a text and the spans it converts (`start`, `length`, `translated`). `src/utils/__tests__/NumberProcessor.parity.test.js` runs it against this module and `mod tests::parity` in `number_processor.rs` runs the same file through `process_tokens`, both asserting the consumed-token contract (`number_conversion` leader, `number_conversion_consumed` followers with `translated: null`). The native engine's `src-tauri/tests/engine_cases.rs` checks its own number code against the same spans. A conversion rule changes in the fixture first. A case the Rust spec intentionally does not match carries `ignore: { rust: "<reason>" }`; an empty reason fails (ADR-041, addendum 2026-10-07). `NumberProcessor.test.js` keeps only internal functions called directly and token-state input (already-translated tokens, empty and non-Chinese input).

Entry point: `src/utils/NumberProcessor.js`. Called exclusively from `TranslationEngine.js` Phase 3 block.

## App file

One of the five JSON files the app keeps beside the dictionaries: `config.json`, `appearance.json`, `transform-rules.json`, `books.json` and `intentional-duplicates.json`. Each is created by `createAppFile` (`src/utils/appFile.ts`) and wrapped by its own module (`appConfig.ts`, `appearanceConfig.ts`, `TransformRuleBackend.ts`, `BookRecordsBackend.ts`, `IntentionalMarksBackend.ts`), which keeps its own public functions. The file's module supplies only the IPC calls, a parser that reports dropped items, and what a failed read does. The App File owns the rest. **Rust owns each file's shape, TS owns its defaults**: an absent or set-aside file reads as the kind's empty value (`{}`, or `[]` for the rules) from `BlobKind::empty_value`, and the wrapping module parses it into the app's defaults. Until then Rust carried its own copy of the appearance defaults, which had drifted (no `paragraphSpacing`, `theme` or `characterOnlyFollowsFullTranslation`) and was invisible only because every load went through `fromRaw`. Pinned by `emptyAppFilePayloads.test.ts` and `test_blob_kind_empty_values_carry_a_shape_and_no_content`. Until then each module hand-copied the rest, and the copies drifted: appearance had no lock, so two saves could race.

- **Read once, cached, observable.** `read()` loads on first use, and a read that arrives while a load is in flight shares it. `subscribe`/`snapshot` report every change to the cache.
- **The file reports its own load state.** `state()` is `unloaded`, `loaded` (with the value) or `unreadable` (with the reason a save would give), replaced on every change, a failed read included. A component renders from an App File only through `useAppFile(file, select?)` (`src/hooks/useAppFile.ts`) over the file's exported read-only view (`appConfigFile`, `transformRulesFile`, `bookRecordsFile`: `subscribe`, `state`, `load`, no write). It starts a load whenever nothing is cached, after an invalidate too. Choices for one file stay in that file's hook: `useAppConfig` keeps the last config seen, and the Candidate finder selects one book's dismissals. Until 2026-11-18 (architecture review round 43, candidate #3) each hook rebuilt "loading, loaded or failed" with its own mount effect and cancelled flag, and the copies differed: only config reloaded after an invalidate, only the finder kept the failure reason, and the shelf loaded nothing and relied on the library scan reading first.
- **One write: `transform(fn)`.** It runs under one lock per file against the freshest value, and returning the value unchanged saves nothing. A file's own save functions are transforms: `saveAppConfig(patch)` merges, and appearance and rules replace the whole value.
- **`writeExternally(fn)`** is for a Rust command that writes the file itself (config's `callRustConfigWrite`). It runs on the same lock and drops the cache on success.
- **Dictionaries are not App Files.** Every write to them goes through the Dictionary Store's one queue (ADR-052, ADR-055), and a failed load never falls back to defaults (ADR-053, "Unread dictionary").

### Unreadable app files

**An App File that failed to load is never saved over**. Until then every loader turned a failed load into "no data" and cached it, so the next save replaced the file: one corrupt `books.json` and the next rescan erased every position and binding.

- **Unreadable content** (invalid JSON, not UTF-8, over the size limit): Rust's `load_blob` renames the file to `<stem>.corrupt-<ms>.json` beside it and returns the defaults with `quarantined` naming it; the App File toasts once (`reportQuarantine`). The data survives for recovery, and the next save lands on a fresh file.
- **A failed read** (permission, I/O — a retry may work): nothing moves, and nothing is cached. Books and rules are `onUnreadable: 'throw'`, so every read-modify-write fails before it saves. Config and appearance are `'defaults'`, so the app still runs, but every `transform` refuses ("Couldn't read X; not saving over it") until a load succeeds.

The protocol is pinned once by `appFile.test.ts`, each file's wiring by `UnreadFileNeverSavedOver.test.ts`, and the Rust half by the `test_blob_*` quarantine tests in `dictionary_commands.rs`.

## Backup

One dated ZIP of every dictionary and the five App Files, made by `src-tauri/src/backups.rs` into the folder beside the app's data folder and, if the user chose one, a second folder (`backupFolder` in `config.json`). Why and how long: ADR-122. **A safety copy** is one made before an import or a restore.

`DictionaryBackups.ts` decides when an automatic one is asked for (`createBackupSchedule`, opened by `useBackupSchedule`) and holds what was wrong with the last attempt; Rust decides whether anything changed. The Backups window (`BackupsDialog.tsx`, Dictionary tab) lists the copies and restores one dictionary or all of them, through the Dictionary Store's `restoreFiles`. Export and Import are separate: a ZIP the user makes and places by hand.

## Unread dictionary

A dictionary whose file exists but failed to load: invalid JSON, over 10 MB or 50,000 entries, nested too deep, or a read error that survived the retry. It is **left out of the provider's `dictionaries`** and listed in `unreadDictionaryIds` (both kept by the Dictionary Store), and nothing saves over its file until a Reload reads it cleanly (ADR-053). Until then the load protocol put `{}` in its place, the planners accepted it as an empty dictionary, and the next Add saved a one-entry file over everything it held.

- **Not quarantined**, unlike the app files: the file stays where it is. You press Reload, after fixing the file by hand if it is broken (the Dictionary tab's notice, or force reload, which retries every unread id).
- **Every edit refuses it for free**: the plans already reject a dictionary that is not in memory, and `EditCommitter` names the reason ("Couldn't read X.json; not saving over it"). Undo and redo refuse too, since the dictionary counts as changed.
- **A failed Reload of a loaded dictionary makes it unread.** Reload means "trust the disk", so the in-memory copy is dropped instead of saved over the file. A full load that cannot even list the dictionaries does this to all of them, an import's re-read included.
- **A missing file is not unread** (unless a full load failed, which marks every id). Nothing seeds the dictionary directory, so `patterns`, `phrases` and the other hard-coded ids have no file on a fresh install or after a reset. The parallel loader returns `{}` for them, and the first Add creates the file.
- **Translation runs without it.** The engine skips an absent id. The selector and the Add form label it "— couldn't read", and Cmd-6 says `unread`, not `pairMissing`.

Pinned by `DictionaryContext.unread.test.tsx` (the whole chain over a fake IPC) and `test_load_parallel_loads_a_missing_file_as_empty` in `dictionary_commands.rs`.

## AppConfig

The single module owning the app configuration lifecycle: load from disk, validate, cache, and save via read-modify-write. Entry point: `src/utils/appConfig.ts`. Its typed sub-objects include:

- **EngineConfig** — fields that affect translation behavior (`wasmEnabled`, `wasmMemoryLimit`, `activeProperNouns`)
- **UIConfig** — fields that affect UX only, zero translation impact (`defaultQuickAddDictionary`)
- **SessionConfig** — runtime-mutable UI persistence (`lastSelectedDictionary`)
- **BackupConfig** — the second backup folder (`backupFolder` on disk), which Rust reads from the file itself

All are slices of the same on-disk JSON file. `loadAppConfig()` loads once and caches; `saveAppConfig(patch)` merges the patch so callers only provide the fields they own.

**A write that decides from what it reads uses `transformAppConfig(fn)`, not `loadAppConfig()` then `saveAppConfig()`**. `fn(current)` returns `{ value, result }` and runs under the file's lock against the freshest config, so a write that landed after the caller's own read is not overwritten; returning `current` saves nothing, and `result` carries the decision back (`BookBindingContext`'s `writeAnswer` and tier move return whether the active list changed, and only then rebuild the engine). `saveAppConfig(patch)` is a transform that merges. Creating a dictionary is one too (`BookBindingStore.createDictionary`): it adds the new id to the active list and leaves the quick-add default alone. The list arithmetic is `activeListChange` in `BindingActivation.ts` (add an activated id, apply an open book's binding to the fiction slice, report whether the list changed), shared with `bindingConfigChange`, which adds the quick-add default on top. `handleToggleDictionary` is one too (ADR-059): it computes under the lock with `activeProperNounsAfterToggle`, passing the open book's bound dictionary in, because the file's value does not carry the binding.

**`subscribeAppConfig(listener)`** reports every change to the cached config: a load, a save, a Rust-side write (`callRustConfigWrite` drops the cache) or an `invalidateAppConfig`. A component that renders from config uses `useAppConfig()` (`src/hooks/useAppConfig.ts`, `useAppFile` over `appConfigFile`): every tab stays mounted, so a mount-time read goes stale when a book opening rewrites `defaultQuickAddDictionary`. The cache is empty before a load, after a Rust write and after a failed read, so the hook starts a load, serves the last config it saw while one is pending, and shows `DEFAULT_APP_CONFIG` (silently) for an unreadable file. A handler, which decides from the current value, still uses `loadAppConfig()` or `transformAppConfig`.

Tests that want the real lock, diff and no-op saves use `installFakeConfigDisk()` (`src/test/fakeConfigDisk.ts`), a fake `config.json` behind `window.electronAPI.loadConfiguration/saveConfiguration`; mutating `disk.raw` plays a Rust-side write. `BookBindingContext.test.tsx` and the Configuration tests use it; the other test files still mock `appConfig`.

**`saveAppConfig` is not the only writer of `config.json`.** `src-tauri/src/dictionary_commands.rs`'s `substitute_dictionary_reference` (rename, both directions) writes it directly, bypassing `saveAppConfig`; it is the only Rust writer (create no longer activates, see "Create no longer writes config in Rust" below). `appConfig.ts`'s cache is never invalidated by a Rust write on its own, so a `saveAppConfig()` made after one and before the cache is told would overwrite disk with whatever stale values the cache still holds for fields it doesn't explicitly patch.

**Create no longer writes config in Rust.** `create_proper_nouns_dictionary`/`create_fiction_dictionary_pair` only create files and return a plain `ok()`; the patterns-half rollback only removes the file. Activating the new dictionary is `BookBindingStore.createDictionary`'s own `transformAppConfig`, on the binding queue: it adds the id to `activeProperNouns` and touches nothing else (a quick-add default the reader set is not its to move), with no engine rebuild, like a toggle. With a book open the fiction slice stays the book's (`activeProperNounsForBinding`), so a new fiction dictionary the book is not bound to is created and listed but not activated; before, Rust appended it and left two fiction dictionaries active. A failed activation resolves `{ success: true, warning }` (the files exist and are loaded) and the Configuration tab shows the warning; before, an unreadable `config.json` was skipped without a word. `createAndBind` still writes the list once, through its bind. Rename keeps its Rust config edit (ADR-060 addendum).

**`callRustConfigWrite(fn)` is the seam for this** — a hand-placed `invalidateAppConfig()` after each handler's Rust IPC call reopened the race: `handleConfirmRename` called it two awaited `loadDictionary` round-trips too late, leaving a window where a concurrently-fired `saveAppConfig` (e.g. `handleToggleDictionary`, `handleSetDefaultQuickAdd`) could merge onto the pre-rename cache and revert Rust's write. `callRustConfigWrite` and `saveAppConfig` now share one FIFO lock (the config App File's — `writeExternally` and `transform`; see "App file") — any config-disk write, Rust-direct or plain, queues behind whichever is already in flight instead of racing it. `callRustConfigWrite` runs `fn`, invalidates the cache on success, then releases the lock, so the next queued write always sees fresh state. Create no longer goes through it, since its Rust command writes no config; rename does. Any new Rust command that writes `config.json` directly should route its TS caller's IPC call through `callRustConfigWrite` rather than hand-calling `invalidateAppConfig()` — the ordering mistake is no longer possible to make by hand-placement, not just documented against.

## tauriAPI

`src/tauriAPI.ts` is the typed IPC adapter between JS/TS and the Rust commands, and **the single source of the IPC type**: `ElectronAPI` (`ElectronTypes.d.ts`) is `typeof tauriAPI`, so a command is declared once, in the wrapper (and `src/__tests__/IpcCommands.parity.test.ts` holds `CMD` to Rust's `generate_handler!` list: a command that is declared but not registered, registered but not wrapped, or wrapped but not registered fails it), and `window.electronAPI.someCommandThatIsNotThere` is a compile error. Adding a command is a Rust function plus a wrapper here, nothing else. The same test holds each command's **argument keys** to its Rust parameters (a wrapper key Rust does not take, or a required parameter the wrapper does not send, fails it; an `Option` parameter may be left out, since Tauri ignores an unknown key and reads a missing optional one as `None`). **Response types are still written by hand on both sides and nothing checks them**; that would take codegen (`ts-rs`, `specta`), not in use.

One way in: `window.electronAPI`, installed by this module (`main.jsx`'s side-effect `import './tauriAPI'`). Every production caller reads it lazily inside a function, and every test stubs it as a plain global (`global.window.electronAPI = { … }`; `fakeConfigDisk` and `fakeDictionaryDisk` build on that). Production code does not import `tauriAPI` for a value — `TauriApiAccessPath.test.js` scans for it; type-only imports and `typeof import(…)` are fine, and `TranslationEngine.js` handing `window.electronAPI` to `DictionaryManager` as an option is injection of the same object. The name `electronAPI`/`ElectronAPI` is from the Electron days; renaming it touches ~14 production files, ~30 test files and the docs, for no behaviour change, and was left for its own commit. Two failure contracts, on purpose: most commands return `{ success: false, error }` (`callTauriCommand`), the ones whose every caller has a place to show the error reject (`callReaderCommand`: the Reader's, the native engine's, and backups except the restore). A backend module over the global was rejected in ADR-014: it is trivially stubbable and one adapter is not a seam.

## Token source

The `translationSource` string on a token: which phase wrote it, and whether the token is a **leader** (carries `translated`) or a **consumed follower** (`<leader>_consumed`, `translated: null`). One module owns the taxonomy: `src/utils/TranslationSourcePriority.ts` builds consumed sources (`consumedSource`), recognises them (`isConsumedSource`, `isPatternSource`), ranks leaders (`getSourcePriority`: Phase 1-5, 999 for an unrecognised string) and enforces the consumed-token contract (`validateConsumedTokenContract`, both directions, logged not thrown). Nothing else concatenates or tests the `_consumed` suffix. Sources stay plain strings on tokens because the Rust side emits them (`two_phase.rs`, `number_processor.rs`); `TranslationSourcePriority.sourceScan.test.js` holds every Rust-emitted string to `PHASE_PRIORITIES`, and `PHASE_PRIORITIES` is `satisfies`-checked against the `.d.ts` leader type.

## WASM readiness verdict

## WasmProcessorLifecycle

The shared initialization contract for WASM processors. Owns the invariant sequence every WASM processor must run before its instance is usable: `instantiateFn()` → instance method verification (the binary is loaded by `WasmSharedModule`, not the lifecycle). Wraps the sequence in exponential-backoff retry (transient errors only) and tracks initialization state (`isReady`, `hasFailed`, cooldown).

One WASM processor holds a `WasmProcessorLifecycle` instance today: Pattern. (There were seven: Dictionary went with ADR-073, StringProcessor with ADR-078, TextChunker, TextAssembler and TextTokenizer with ADR-079, ConflictResolution with ADR-083.) The class is generic over `{ name, expectedMethods }` and the registry over holders on purpose: ADR-083 kept `WasmCascadeRegistry` with one wrapper, because `WasmSharedModule` and the wrapper both register a retire handler. Every `instantiateFn` calls `loadSharedWasmModule()` (`WasmSharedModule.js`) rather than the generated `init`, so the binary is verified and instantiated once (ADR-009, "Current state"). The processor module provides `instantiateFn`: a function that receives the verified binary and returns the configured WASM instance. Domain-specific setup (e.g., loading pattern dictionaries into the WASM instance) happens inside `instantiateFn` before it returns. Runtime error handling (toasts, fallback mode) stays in the processor module — the lifecycle only owns the init lifecycle.

Entry point: `src/utils/wasm/WasmProcessorLifecycle.js`.

## PerformanceMonitor

Running timing stats for translations. Owns: the aggregate (`totalOperations`, `avgTime`, `minTime`, `maxTime`, `opsPerSecond`), `record(durationMs)`, `getMetrics()`, `reset()`. Every recorded operation updates the aggregate; there is no sampling, buffer or metrics cache (deleted 2026-10-09, `docs/guides/deleted-symbols.md`).

Exports `globalPerformanceMonitor` singleton. Readers: `usePerformanceMonitoring` (records each completed translation, reads `getMetrics().avgTime` for the stats chip) and the dev console's `performanceDashboard.getStats()`. `TranslationEngine` does not use it. There is no regression detector behind it (ADR-069).

Entry point: `src/utils/performance/PerformanceMonitor.js`.

## TranslationProfiler

Per-phase profiler for the 5-phase translation pipeline. Tracks wall-clock time per phase (pattern, properNouns, numbers, phrases, characters) plus total. Interface: `enable()`, `disable()`, `profile(phase, fn)` (async), `profileSync(phase, fn)`, `recordTime(phase, timeMs)`, `getReport()`, `printReport()`, `reset()`. Dev/debug tool: it reports a table and gives no advice. Its numbers include awaits, so they are wall-clock, not CPU share.

Single caller: `TranslationEngine` (`this.phaseProfiler = new TranslationProfiler()`). Accessed via engine methods `enableProfiling()`, `disableProfiling()`, `getProfilingReport()`. Not a production monitoring path — disabled by default (`enabled = false`).

Entry point: `src/utils/performance/TranslationProfiler.js`.

## Pattern Profiling (TwoPhasePatternProcessor)

Per-operation profiler internal to `TwoPhasePatternProcessor` — tracks wall-clock time/call-count for `extractSemanticTokens`, `buildVariableCache`, `processTokensWasm` (the 3 sub-steps of `processTokens()`). Interface: `enableInternalProfiling()`, `disableInternalProfiling()`, `resetInternalProfiling()`, `getInternalProfilingReport()`, `printInternalProfilingReport()`. Dev/debug tool — used to identify which sub-step of pattern matching dominates cost. Disabled by default (`enabled = false`), zero overhead when off.

Accessed via `TranslationEngine` delegators: `enablePatternProfiling()`, `disablePatternProfiling()`, `resetPatternProfiling()`, `getPatternProfilingReport()`, `printPatternProfilingReport()`. Not a production monitoring path. See ADR-021 addendum — same protected-dev-tool reasoning as `TranslationProfiler`, decided kept.

Entry point: `src/utils/pattern/TwoPhasePatternProcessor.js`.

## PatternStore

The parsed pattern list, the WASM pattern processor's lifetime, and whether Phase 1 runs. `initializePatterns(patternsDict)` turns the patterns dictionary into entries `{ originalPattern, template, allowAsPatternVariable }` (what `TwoPhasePatternProcessor` and the variable cache read), warns when a template drops a variable its pattern declares, and calls `reinitializeWasmPatternProcessor` with the raw dictionary, recording the result in `wasmAvailable`. When patterns are loaded and `wasmAvailable` is true, it builds the one `processor` (`TwoPhasePatternProcessor`). When it is false, no processor is built, Phase 1 is skipped and the user gets an error toast. It does no matching itself: the Rust matcher is the only one (ADR-101). `matchTokens(tokens, { activeProperNouns, dictionaryManager })` returns the matcher's results, or `null` when Phase 1 is skipped. A matcher failure (`PatternMatcherError`) is caught, counted by its `PatternFailureTracker` and toasted; any other error is rethrown uncounted, and `retire()` (called by the engine's `destroy()`) switches the store off without a toast (ADR-101 addendum 2026-11-30). Enough failures within the window set `enabled` to `false` for the store's lifetime. The engine's `applyPatterns` only applies what comes back (ADR-101 addendum 2026-10-21). Held by the engine as `patternStore`; formerly `SemanticPatternProcessor`.

Entry point: `src/utils/pattern/PatternStore.js`.

## PatternVariableCache

The dictionary lookup algorithm behind the pattern variable cache. Builds a `word → {translation, source, type}` map from dictionary state; `TwoPhasePatternProcessor` passes this map to the WASM matcher before executing.

Three lookup stages run in fixed order, each able to overwrite earlier entries: (1) phrase entries with `allowAsPatternVariable`, (2) proper noun single-token dictionary lookups, (3) full-text scan for multi-character proper nouns. The rule that types an entry lives in the module (`resolveType(source, metadata)`: the entry's `semanticType`, else `'concept'` for a phrase source, else `null` for untyped, read as `'unknown'` at match time). Every entry is kept whatever its type — which variable it may fill is decided at match time, not here. The tokens are always untranslated when Phase 1 builds the cache, so no stage reads a translation off them: a stage over already-translated proper noun tokens, a TwoPhase step over `patternSemanticType` and a `resolveType` callback supplied by the caller were deleted 2026-10-24 (0 of 67,113 tokens over 8,382 real-library calls had either field set).

Entry point: `src/utils/pattern/PatternVariableCache.js`.

## ProperNounCapitalizationMap

A `Map<string, string>` built once during engine initialization that maps `lowercase(vietnamese) → original-capitalized-vietnamese` for all active proper noun dictionaries. Used by the translation engine to restore proper-noun casing after post-processing lowercases output. Enforces a `MAX_PROPER_NOUN_TRANSLATIONS` size cap with a one-time warning on first overflow.

Entry point: `src/utils/text/ProperNounCapitalizationMap.ts` — `buildProperNounCapitalizationMap(dictionaries, activeProperNouns, limit)`. Assigned to `TranslationEngine.properNounTranslations` in `initialize()`.

## DictionaryOperationHistory

Dictionary undo/redo: a list of committed Dictionary Edits (`DictionaryEdit[]`), a cursor, a `MAX_HISTORY = 100` cap. `record(edit)` (drops the redo tail), `undo()` commits `invert(edits[cursor])`, `redo()` commits `edits[cursor + 1]`, `clear()`. Both go through the provider's `EditCommitter`, so a stale undo — one whose keys changed since — is refused with a warning toast naming the keys, and the cursor stays put.

The list and cursor live in a ref, not state: the edit an undo picks and the cursor move after it both happen inside the undo's turn in the commit queue, so a queued edit never records itself between them. A version counter re-renders `canUndo`/`canRedo`. Cleared on dictionary import (`onApplied`) and after a rename (`onRename`) — both rewrite dictionaries outside history — inside that operation's turn in the Dictionary Store's queue. A reload of one dictionary keeps it.

Entry point: `src/components/dictionary/useDictionaryHistory.ts`. Used exclusively by `DictionaryProvider` in `DictionaryContext.tsx`.

## DictionaryCRUD

All 7 dictionary mutation operations: `addEntry`, `addEntries`, `updateEntry`, `patchEntry`, `renameEntry`, `bulkDeleteEntries`, `moveEntries`. Delete and move each take a list, and `addEntries` (the Candidate finder's batch add, `planAddAll`: all or nothing, one edit, one undo, each row to its own dictionary), so one entry and many are the same operation with the same outcome policy (ADR-110). Each plans a Dictionary Edit and commits it through the provider's `EditCommitter`, recording it on success; this module adds error typing and the user-facing message (sanitize, validate and the typed value for `phrases`/`patterns`/`properNouns*` vs plain string dicts belong to the Dictionary Edit plans). `patchEntry` reads the current value inside its commit turn, so two queued patches each start from the other's result.

Injected dependencies: the `EditCommitter` and history's `record`, both stable, so all 7 returned callbacks are stable.

Entry point: `src/hooks/useDictionaryCRUD.ts` (moved from `src/components/dictionary/` in commit `27a42dd`, superseding ADR-026). Used exclusively by `DictionaryProvider` in `DictionaryContext.tsx`. Wiring tests (`src/hooks/__tests__/useDictionaryCRUD.test.ts`, real committer over a fake disk): I1 record-on-success, I3 error-propagates-clean, I4 single-toast-on-error (add/update/patch/delete only — `moveEntries` never toasts on failure, by design; `MoveDialog.tsx` owns error display for move ops via its own inline error banner).

## DictionaryTrie

The per-dictionary lookup structure. A prefix trie where each node owns `children: Map<char, TrieNode>`, `isEndOfWord`, `translation`, and `metadata`. Core operations: `insert`, `get`, `getWithMetadata`, and `findMatches(text, startPos)`, the one prefix walk (every word starting at `startPos`, shortest first, with `endPos` and `metadata`). `DictionaryManager.findAllMatches` and `PatternVariableCache` stage 2 both read matches through it; nothing outside the class touches `root`, which is `@private` (only the dispose test looks, to check it is emptied).

**`findMatches` walks by code point and reports UTF-16 offsets**. `insert` keys the trie by code point, so a UTF-16 walk could never match a word holding an astral character (CJK Ext-B, e.g. `𠮷`) although `get` could, and `PatternVariableCache` stage 2 hand-walked `root` by code point and so disagreed with it. `endPos` stays a UTF-16 offset because callers slice JS strings with it. Pinned by `DictionaryTrie.test.ts`.

`getStats`/`countNodes`/`getMaxDepth`/`getAverageDepth` stay because `DictionaryManager.loadDictionaries` calls `getStats()` for every dictionary at load, but only `getGlobalStats` (a dev-console read, `window.translationEngine.dictionaryManager.getGlobalStats()`) reads the result, and it costs four full-tree walks per dictionary at load. Left for its own review.

`dispose()` is mandatory before discarding an instance — recursively nullifies all node references for GC.

Entry point: `src/utils/dictionary/DictionaryTrie.js`. Consumed by `DictionaryManager` (one `DictionaryTrie` per loaded dictionary, built by `DictionaryTrieBuilder`).

## ScrollPositionRecovery

The retry algorithm for restoring scroll positions after a dictionary reload, translation update, or virtualized-list remount. Generic over the positions shape (`ScrollPositionRecovery<T>`) — the class never reads into `positions` itself, it's passed through opaquely to `attemptFn` on every call. Owns: RAF-first attempt, then exponential-backoff `setTimeout` retries (up to `maxRetryAttempts`, delay doubles each miss, capped at `maxRetryDelay`), plus timer handle lifecycle (`cancel()`). A frame-cadence `scheduler: 'raf'` mode existed for the dictionary table's restore and was deleted with it (2026-10-07).

Does not touch the DOM. Callers inject an `AttemptFn<T>: (positions: T) => boolean` — returns `true` when refs were ready and positions were written; `false` to trigger a retry.

One adapter: **`useScrollPositionManager`** (translator's 3-panel restore). The class is the retry algorithm and the hook is the DOM, kept apart on purpose (ADR-086): the algorithm is tested with a fake `attemptFn` and no DOM, and `tryRestoreScrollPositions` (exported from the hook file) is a pure function of refs and positions, tested directly. It checks every SAVED panel (`original`/`translation`/`characterOnly`) is mounted with layout (`scrollHeight > 0`), then writes `scrollTop`/`scrollLeft` per panel clamped to what the panel can scroll now. The hook constructs one `ScrollPositionRecovery<ScrollPositions>` via a stable `useRef`, "latest ref" pattern for the DOM refs. The generic `T` and injected `AttemptFn` were built for a second adapter, `useVirtualScrollRange`'s single-list restore, deleted 2026-10-07 when nothing used it; the generic stays (one type parameter, it keeps the class from reading `positions`), but add no options for a second caller until one exists.

Interface: `restore(positions, options?): Promise<void>` — resolves when attempt succeeds or retries are exhausted (never rejects; a `cancel()`-aborted sequence never resolves either — the returned promise is simply abandoned). `cancel()` aborts the pending RAF or setTimeout; second `restore()` call implicitly cancels the first.

Entry point: `src/utils/ui/ScrollPositionRecovery.ts`. Not barrel-exported — callers import it directly. Consumed by `useScrollPositionManager.js` only.

## CharacterOnlyBridge

The occurrence-scoring algorithm that maps a highlighted unit in the Full Translation or Original panel to the correct unit index(es) in the Character-Only panel. Handles two disambiguation strategies:

- **Sequential occurrence matching** (100 pts): counts how many earlier tokenIndex-ordered entries in `sourceArrays` contain `targetSegment` to determine which Nth occurrence in the target arrays to pick. Uses `tokenIndex` from metadata — not array order — to handle cross-chunk scrambled indices.
- **Context window scoring** (up to 20 pts): checks the character immediately before and after each candidate in `targetArrays.original` against a ±2-segment immediate context string (10 pts/match) and a ±CONTEXT_WINDOW distant context string (2 pts/match).
- **Position-ratio fallback**: used when total score is still -1 (no context signal found); maps `sourceIndex / sourceArrays.length` to the proportionally closest candidate.

Returns `number[] | null`: array of Character-Only unit indices, or `null` when no match exists. Multi-character source segments return multi-element arrays (one index per character).

Constants `MAX_MATCHES = 100` and `CONTEXT_WINDOW = 50` are exported for tests.

`findCharacterOnlyMatch(sourceIndex, sourceArrays, targetArrays)` is direction-generic — the params don't hardcode which side is "Character-Only." Two call sites use it in opposite directions: `resolveHighlights` (`sourceArrays=semanticArrays, targetArrays=characterOnlySemanticArrays` — Full Translation/Original → Character-Only) and `useHighlightInteraction`'s `handleSemanticSegmentClick` `character-only-to-original` branch (`sourceArrays=characterOnlySemanticArrays, targetArrays=semanticArrays` — reverse). On a total miss (`null`), the reverse-direction caller clears the highlight rather than falling back to a position-ratio guess, and `resolveHighlights` leaves the Character-Only panel unlit.

Entry point: `src/utils/highlighting/CharacterOnlyBridge.ts`. Called from `resolveHighlights` (`src/utils/highlighting/HighlightResolver.ts`, bounds check included) and from the `useHighlightInteraction` hook (`src/hooks/useHighlightInteraction.ts`), which owns the React plumbing (click handler, 10ms scrolls).

## Click-to-Highlight Lifecycle

The end-to-end path from clicking a segment to a highlight appearing elsewhere. Since 2026-10-10 `useHighlightInteraction` owns the dispatch, state and both triggers below; the origin and payload files still sit in front of it. A 3-branch fixed dispatch does not benefit from a dispatch table.

**Origin.** `HighlightableSegment.tsx` renders a clickable span; its `onClick` calls the caller-supplied `onUnitClick(unitIndex)` (must stay referentially stable — see its own doc comment on `React.memo`). `SegmentedParagraphs.tsx` threads `onUnitClick` down to every segment it renders in a paragraph loop. `ClickableTranslationOptimized.tsx`'s memoized `SegmentComponent` is the full-translation path's equivalent origin — same shape (a stable `onClick(unitIndex)` on a memoized span), separate file because it renders from `prebuiltSegments` rather than `SegmentedParagraphs`'s paragraph loop.

**Payload.** `useSegmentClickHandler` (`src/hooks/useSegmentClickHandler.ts`) wraps `onUnitClick` — validates bounds against `semanticArrays`, builds a `SegmentClickPayload` (`unitIndex`, `direction`), and calls the caller's `onSegmentClick`. This is the one seam for adding a new payload field — all 3 `Clickable*` components route through it. The hook still reads `semanticArrays.original[unitIndex]`/`.translated[unitIndex]` (not `metadata`/`source` — those reads were dropped too) but only for a dev-only `logger.log` call, never for the payload itself; don't confuse that dev-log read with payload construction when grepping the hook.

**Dispatch.** `useHighlightInteraction`'s `handleSemanticSegmentClick` (`Translator.jsx` passes it down as a prop) receives the payload and branches on `segmentInfo.direction` (`'translation-to-original'`, `'original-to-translation'`, `'character-only-to-original'` — a fixed 3-way `if/else`, not a lookup table; each branch does meaningfully different work, not just a different label). The first two light the clicked unit; `character-only-to-original` finds the unit to light with `findCharacterOnlyMatch` (source and target swapped) and lights nothing, with a warning, on a miss. Each branch schedules an auto-scroll of the panels it lit.

**State.** One lit unit (ADR-095): `LitUnit` is `{ index, arrays, fromCharacterOnly }` in a `useState` inside `useHighlightInteraction` — an index into the `semanticArrays` it was lit against, and whether the click came from the Character-Only panel. There is no reducer and no stored Character-Only index.

**Resolution.** `resolveHighlights(lit, semanticArrays, characterOnlyArrays)` (`src/utils/highlighting/HighlightResolver.ts`, memoized in the hook) derives what the panels show: `litIndex` for the Original and Full Translation panels, and `characterOnlyUnitIndex` (`findCharacterOnlyMatch`'s result, an array for multi-word units, `-1` for none) for the Character-Only panel. It returns nothing lit when `lit.arrays` is not the current `semanticArrays` (a new translation brings a new reference, so a stale index cannot apply to it, in the same render), when the index is out of range, and, for the Character-Only side, after a Character-Only click (so that panel is not mapped back). The memo matters: the Character-Only scroll effect depends on the identity of that array, so a fresh array per render would re-scroll on every render. A second effect scrolls the Character-Only panel after the resolved index appears; the click handler's own timer scrolls Original/Translation. The two scrolls cover different panels, so they are not one mechanism.

No ADR conflict here despite the original architecture-review candidate's claim — ADR-003 governs the JS-vs-TypeScript migration strategy, not decomposition; it says nothing about extracting hooks or dispatch tables from `Translator.jsx`, and `CLAUDE.md`'s deleted-symbols list documents ~10 prior extractions from that exact file.

## DictionaryBackend

The IO module for dictionary persistence. Owns the load protocol: parallel batch load via `loadDictionariesParallel` → one batched retry of the failed ids for cold-launch failures (file lock, Rayon thread pool warmup, OS read pressure) → classification of still-failed IDs. Returns raw (unsorted) data; callers own sorting, toasting, and React state.

Interface: `loadAllDictionaries(dictionaryIds: string[]): Promise<BatchLoadResult>` where `BatchLoadResult` carries `loadedDictionaries` (all IDs present; failed IDs initialized to `{}`), `stillFailedIds`, and `total`.

No React, no toast, no sorting. Testable as a plain async function — stub `window.electronAPI` and verify retry+classification behavior directly without mounting the provider.

Entry point: `src/utils/dictionary/DictionaryBackend.ts`. The Dictionary Store's `load` dependency, so the startup load, a single reload, a rename, force reload and import all use the same parallel+retry protocol.

## Dictionary Edit

One change to user dictionaries, described as data (ADR-052): a list of `{dictionaryId, key, before, after}` changes plus an `outcome` tag (`added | overwritten | addedAll(count, overwritten) | updated | deleted(count, missing) | moved(count, missing)`). `before`/`after` of `undefined` means the key is absent. Because every change records what it overwrote, undo is `invert(edit)` (swap `before` and `after`) and redo is the edit itself. One user action is one edit, even across dictionaries: a bulk delete is one `planDelete(dicts, targets)` over `EntryRef`s (`{dictionaryId, key}`, the entry a delete names; `deleted.missing` lists them), so one undo restores it all (ADR-052 addendum 2026-10-21).

Pure half, `src/utils/dictionary/DictionaryEdit.ts`: `planAdd/planAddAll/planUpdate/planDelete/planMove(dicts, …) → DictionaryEdit | {invalid: reason}` (`planAdd` and `planUpdate` take the raw `source`, `translation` and metadata and own sanitize → `validatePersistEntry` → typed value, so no caller can write an entry unchecked), `invert`, `applyEdit`, and `changedKeys(edit, dicts)` (keys whose current value no longer equals what the edit expects, compared field by field by `sameEntryValue`). Tested by a round-trip over every plan type: `applyEdit(applyEdit(d, e), invert(e))` equals `d`.

Committing half, `commitEdit` (`src/components/dictionary/EditCommitter.ts`, plain module), run by the Dictionary Store as one kind of operation on its queue (ADR-052, ADR-055); CRUD and history reach it through the `EditCommitter` interface (`commit(plan, onCommitted?)`), which the store satisfies. A commit plans against the current dictionaries at its turn in the queue; refuses the whole edit if any key changed since (`{refused, changedKeys}`); otherwise applies to memory first, sorts (incremental hint only for a one-key change or a rename), saves every touched dictionary, and on a failed save rolls memory back and writes the old contents back to every dictionary that did save (`{saveFailed, rolledBack}`); on success runs `onCommitted` (history's `record`, or its cursor move). It does not touch the engine (ADR-106). The one save protocol for CRUD and undo/redo alike.

## Dictionary Store

The user dictionaries in memory, the unread ones, and the list of dictionaries that exist (`dictionaryTypes`), with one queue for every write to them (ADR-055). `createDictionaryStore(deps)` in `src/components/dictionary/DictionaryStore.ts`, a plain module; `DictionaryProvider` builds one and reads it through `useSyncExternalStore`.

Operations, each one turn of the queue: `loadAll(options?)` (startup and force reload), `importAll(onApplied?)` (the import itself: the `importFiles` dependency asks for a file and rewrites the dictionary files, then every dictionary is re-read, all in one turn, so no save can land between the rewrite and the reload; returns `imported`, `reload-failed` or `failed`, never rejects), `restoreFiles(restore, onApplied?)` (the same turn for a restore from a backup, which also re-reads after a failure, since a file may not have been put back), `commit(plan, onCommitted?)` (a Dictionary Edit), `reload(id)` (the Reload button, a created dictionary; a failed read makes it unread, a new id is listed), and `rename(renames)` (a pair rename: loads each new id and drops each old one, in one publish). `onApplied` and the `onRename(listener)` listeners run inside the turn — import and rename clear history there, so no undo queued before them runs after them. `onRename` is also how everything in memory holding a dictionary id follows a rename (see "Dictionary id holder").

- **Memory is the source of truth.** Selecting a dictionary reads nothing from disk; opening the cross-dictionary workspace reloads nothing.
- **The snapshot's `lastLoad` is how the last full load went** — startup, force reload or an import's re-read, classified by `classifyLoadResult` (`ok`, `warning` naming the unread ids, `critical` when none read or the load threw), `null` before the first. `DictionaryProvider` derives `loadError` (the Translator's banner) from it and toasts each new one, so a good force reload clears the banner and a partial one warns as startup does; a critical force reload leaves the engine down. A reload or rename of one dictionary leaves it alone (ADR-072 addendum 2026-10-21).
- **A reload of one dictionary keeps history.** An undo whose keys the reload changed is refused by the changed-key check, like any stale undo.
- **Every operation that saved or re-read the files tells the native engine once, inside its turn** (`onSaved`), with the keys that are new: a commit over several dictionaries is one, and one that failed, rolled back or changed nothing is none. A full load tells it even when it throws, since Rust reads the files itself (#181). Keys a file gained while a failed full load or an import kept it unread are told when it is read again. The caller does not wait for the listener; the next operation does, so the files the index is built from hold no half of an edit. A reader no save set off (a dictionary turned on) takes a turn of its own with `betweenWrites(read)`.
- **No operation reaches today's running engine** (ADR-106). Its lookups are fixed at `initialize`, so an edit, reload, rename or import shows in translations only after the engine is rebuilt from the store's dictionaries: a force reload (Cmd/Ctrl-R, `reloadAllDictionaries` resolves to what the engine is built from, with the load's outcome) or a binding change.

- **A failed listing is never a shorter list.** At the first load the store opens with the built-in dictionaries (`listBuiltIn`) and a warning; later, a full load throws and every dictionary becomes unread, and a create or rename keeps the list in memory.

Deps: `listDictionaries` (`getDictionaryTypes`, which throws), `listBuiltIn` (`builtInDictionaryTypes`), `load` (`loadAllDictionaries`), `save`, `importFiles`. Tested without React over a fake disk (`DictionaryStore.test.ts`, `EditCommitter.test.ts`, `__tests__/fakeDictionaryDisk.ts`).

## MoveDialog

The single dialog for moving dictionary entries to another dictionary — covers both the single-entry (right-click context menu) and bulk (checkbox multi-select) cases via one `entries: string[]` prop. The two had already drifted: bulk move was silently missing the metadata-loss warning single-entry move had.

`entries.length === 1` drives the single-entry code paths: named overwrite detail (`Entry "X" already exists ... with translation "Y"`), named metadata-loss detail (lists the specific fields), and an entry preview with metadata tags (Variable/semantic-type chips). `entries.length > 1` drives the bulk paths: aggregate-count warnings (`N entries already exist...`, `N entries have metadata that will be lost`) and a plain first-3-preview with "...and N more" — no per-item metadata tags, kept simple since the aggregate warning already covers the concern.

One backend call, `moveEntries(...)`, for one entry or many (ADR-110; the single/bulk pair it replaced differed only in not-found handling and return shape). Nothing found rejects, so the dialog's banner shows it; some missing succeeds with a warning toast.

The dialog owns its own close-on-success (calls `onClose()` itself, then `onSuccess?.()` for parent-side cleanup like `resetSelection()`).

Trigger hooks stayed untouched: `useEntryEditAndMove` (single, context-menu — `moveEntry`/`closeMove`) and `useEntrySelection` (bulk, multi-select — `selectedRefs`/`showBulkMoveDialog`) are still two separate hooks with their own state. `DictionaryTableView.tsx` converges them at the render site only: `entries={moveEntry ? [moveEntry.source] : selectedRefs.map((ref) => ref.key)}` (bulk move is normal-view only, so every selected entry is in the selected dictionary), rendering exactly one `<MoveDialog>`.

The target is chosen with the **Dictionary picker**.

Entry point: `src/components/dictionary/MoveDialog.tsx`, styled by `src/styles/MoveDialog.module.css` (unprefixed class names — the old `bulkMove*`-prefixed classes that lived inside `EnhancedVirtualizedDictionaryTable.module.css` were deleted, not migrated).

## Dictionary picker

The text field that picks a target dictionary out of the ~65 an entry can move to (#57, #64): `src/components/dictionary/DictionaryPicker.tsx`, over the pure `DictionaryPickerModel.ts` (`src/utils/dictionary/`). The caller passes the targets, already filtered by `canMoveBetween` and in display order (`useMoveTargetDictionaries` for the Move dialog), with their move family and the selection; the cross-dictionary workspace is its second intended caller.

- **Matching** (`pickerMatchRank`, `rankPickerTargets`): a name's start, then its initials (`pntt` → Pham Nhan Tu Tien), then its letters in order, case, spaces and diacritics ignored, display order kept within a rank. A query with no letter or digit left (`修仙`, `-`) matches nothing, and the empty state says names use Latin letters: names come from ASCII ids. Names are read by `readableDictionaryName` (`properNouns-f_PhamNhanTuTien` → "Pham Nhan Tu Tien"); the words come from the id's capitals, so `DotA` reads "Dot A".
- **Empty field:** recent targets first (`RecentMoveTargets.ts`, module memory for the session, written after a successful move, gather or consolidation only), then every target under a heading naming the list ("63 pattern dictionaries").
- **Keys:** ↑↓ move, the first Enter picks and stops there, Enter on the picked row is left to the caller (the Move dialog moves).
- **Each row:** the kind as one glyph in a tinted square, full name on hover (式 patterns, 名 proper nouns, 词 phrases), the readable name, the tier tag (Base / Generic / Novel / Custom), markers (open book; "N from here", selected entries living there; "has N", selected sources it already holds, i.e. collisions; inactive, as the open book's binding implies it), and the entry count ("unread" for a dictionary not in memory).
- **Create rows** (`pickerCreateOptions`, #70): for a caller passing `onCreate` (the Basket; never the Move dialog), a name nothing matches offers "Create generic `_X`" and, outside the pattern family, "Create custom `X`", the name with spaces and diacritics dropped. A dictionary that exists, or either half of a pair that does, is not offered, and a name no id can hold offers nothing and says why, as does one with no letter or digit (`_-`). Picking one writes nothing.

## Dictionary table view

One dictionary as the Dictionary tab's table shows it, and the state that belongs to looking at that one dictionary: the selection, the open edit or move, the context menu. `DictionaryTableView.tsx`, rendered by `EnhancedVirtualizedDictionaryTable` with `key={selectedDictionary}`.

The key is the reset rule: switching dictionaries remounts the view, so its state starts fresh and nothing resets it by hand. Before, the table called five resets across four hooks from one effect, and each new piece of transient state had to be added to that list. The two recorded bugs in that code (the stripes stopping, composite keys persisting) were both coordination bugs of that kind.

What survives a switch lives above the view, in the table: the search term, any filter the new dictionary also supports, and whether the filter panel is open. `useDictionaryEntryFilter` clears the filters the new dictionary does not support itself, during render. The scroll state lives above the view too, because the scroll buttons and the row-position label above the rows read it. It returns to the top through `useVirtualScrollRange`'s `resetKey`, which the table builds from the dictionary, the debounced search term and the filter values, so a filter change also scrolls back to the top.

**Table columns** (`src/components/dictionary/TableColumns.ts`): `tableColumns(dictionaryId)` is the one place a kind's Source and Translation columns are chosen — width class, header label, header tooltip, and the Semantic tooltip. The header and every row read it, so their widths cannot drift. It is layout only and imports the CSS module, so it sits beside the table, not in the pure `entryCapabilities` table, which decides _which_ capability columns appear. Per-kind behaviour checks that are not layout (`highlightPatternVariables` in the row, the Add form's pattern checks) stay as single `isPatternsDict` calls.

The table has one mode. Find Duplicates' duplicate view, which once shared it (keyed by mode), was deleted 2026-11-29 and replaced by the Worklist (#66).

Tested through the table: `EnhancedVirtualizedDictionaryTable.test.tsx`'s "dictionary switch" block. Its two dictionaries share their sources, because `useEntrySelection` prunes selected keys whose entry is gone, which would hide a missing remount.

## Virtual table body

The scroll container and rows of a fixed-height virtualized table: `VirtualTableBody` (`src/components/dictionary/VirtualTableBody.tsx`). The Dictionary table view, the Rules tab and the Basket's lists (search results, basket, the Gather pane's sections) render their rows through it. It takes the list's `useVirtualScrollRange` result, every row (not the rendered slice), `getKey` and `renderRow(item, globalIndex)`, and owns the rest of `src/components/CLAUDE.md`'s virtualized-scroller rule: the slice, the whole-list spacer, each row's absolute offset at its global index, and `overflow-anchor: none`. It is the scroller itself: it fills the rest of its `Table` and scrolls vertically (`flex: 1`, `min-height: 0`, `overflow-y: auto`), so a caller passes through `style`/`className` only what differs; the Basket's lists passed nothing while that was each caller's job, and none of them scrolled. The caller keeps the scroll hook (the row-position bar and scroll buttons read it). Rows are `ITEM_HEIGHT` tall, not a prop: every list shares that height.

It can be `EntryContextMenu`'s `body`: the trigger's props and ref land on the scroll container, the ref beside `scrollRefCallback`. Before it, each of the three lists hand-copied the spacer and row wrapper and explained the rule in its own comment, and the copies had begun to drift (a spacer background the kit body already paints, a comment pointing at the wrong file). Architecture review 2026-11-17, candidate #3. The Reader is not one of these: its rows vary in height and it uses TanStack (ADR-042). Tested in `VirtualTableBody.test.tsx`.

## DictionaryColumnSchema

Not a module — the column-width contract now shared by the dictionary table's header (`getHeaderColumns` in `DictionaryTableView.tsx`) and row (`VirtualRowComponent.tsx`) renderers. Before this, "which columns exist, at what width, for dictionary type X" was defined independently in each of 3 files (the third, the duplicate view's, since deleted) with no shared source of truth — the same failure class `dictionary/CLAUDE.md`'s Reusable Row/Badge Building Blocks entry already names 5 prior instances of at the row/badge layer, this being a 6th, one level up.

There are 4 distinct column sets (patterns=6 columns, phrases/properNouns=4, simple dictionaries=3). Two mechanisms, chosen per-column by what actually constrains it:

- **CSS-module classes** (`src/styles/EnhancedVirtualizedDictionaryTable.module.css`) for Source/Translation/checkbox/X-Y-types — one class per (dictionary type, column) pair, even where two types currently share a value (e.g. patterns/phrases/properNouns all have a 25%-wide Source column today) — kept separate so each type's column set stays independently editable without hunting who else reuses a class. Applied to both the header `<div>` and the matching row `<div>` via the same className, composed with a role class (`.headerCell` for header chrome — bold + padding; `.cell`/`.cellEditable` for row chrome, pre-existing). The checkbox column doesn't compose cleanly across header/row (different padding) so it gets two independent classes instead of one shared class fighting over `padding`: `.checkboxCell` (rows, pre-existing) and `.headerCheckboxCol` (header).
- **A JS constant** (`DICTIONARY_SEMANTIC_COLUMN_WIDTH`, exported from `VirtualRowComponent.tsx`) for the Semantic-type column specifically — `SemanticTypeToggleCell`'s `width` is a JS prop, not a className, because that component is reused outside Dictionary entirely (`RuleRow.tsx`, `NewRuleModal.tsx`, `RuleMatchesModal.tsx`) with its own widths for Rules-tab layouts, so the column-width mechanism there can't cross into a CSS class without touching those unrelated callers.

Per-type column-layout narrative (which columns, what widths) lives as block comments in `EnhancedVirtualizedDictionaryTable.module.css` next to the actual width classes — not in `VirtualRowComponent.tsx`'s JSX, where a comment describing literal numbers that had since moved elsewhere would go stale silently.

## Dictionary match lookup

`DictionaryManager.findAllMatches(text, startPos, dictionaryOrder)`: scans the given dictionaries in order, asking each `DictionaryTrie.findMatches`, tags each match with its dictionary and priority, and sorts by `compareMatchesBySpecificityThenPriority`. A dictionary that throws is logged and skipped; before load or after `dispose()` it returns `[]`. `dictionaryOrder` is required: every caller passes one.

Synchronous and always a sequential JS scan, which `PatternVariableCache`'s per-position hot loop requires (it cannot await). The engine's phrase pass (`processRemainingPhrases`) and `findMatchesAtToken` call it too. **There is deliberately no lookup cache between the engine and `DictionaryManager`:** a semantic cache served stale translations and broke the 5-phase priority order (a proper noun must override a character). Anything that re-adds one must key or validate on phase priority — 1 patterns, 2 proper nouns, 3 numbers, 4 phrases, 5 characters — so an entry from a higher-priority phase beats one from a lower phase.

There is no JS "parallel" path (a `Promise.all` over synchronous trie walks ran sequentially) and no WASM tier. **The WASM dictionary lookup tier was deleted (ADR-073)** after a benchmark on the real dictionaries (13,338 characters; 3,525 + 3,570 + 2,281 proper nouns): its `translate` was 2.5x (distinct words) to 8.7x (repeated words, which the JS lookup cache serves) slower, its multi-dictionary lookup 22x slower, a reload cost 34 ms against 20 ms, and its linear memory grew from 4 MB to 18.6 MB over five reloads and never shrank. Parity held on word, translation and dictionary; only `metadata` differed.

**`findMatchesAtToken(tokens, pos, dictionaryOrder)`** asks the same question at a token: `findAllMatches` over the text from that token up to the next punctuation (`readLookupText`, which reads each token's own source text, `originalValue ?? value`, and reads across a space, so `墨 子` matches `墨子`), longest first; a position past the last token logs and returns `[]`. Each match is a `TokenMatch` carrying `tokenLength`, the number of tokens from `pos` through the last one it covers (spaces between them included), taken from the same walk that built the text; a match that would end partway through a token is not returned. Phase 2, Phase 4 and `applyMatchToTokens` claim `tokenLength` tokens and count nothing themselves (ADR-108 addendum 2026-11-22). It is how Phases 2 (`applyProperNouns`) and 4 (`processRemainingPhrases`) read matches, so every phase that looks a word up in the dictionaries across tokens asks the same way. It replaced a Rust lookup-index adapter (ADR-082) meant for texts of 50+ characters but never ran on real books, because chunks split at punctuation (0 of 35,760 calls); the index, the category per dictionary and the parity fixture were deleted (ADR-108). Pinned by `DictionaryManager.findMatchesAtToken.test.js`.

## TextChunker

Splits text into `TextChunk[]` at punctuation boundaries (`chunkText(text)`; content, punctuation, startIndex, lineBreaks, startedBy). The shape is declared once, in `src/types/TextChunk.d.ts`, with the fields `ChunkPostProcessor` adds (`translated`, `translatedPunctuation`, `translatedContent`, `openingPunctuation`); `TextChunker.js` and `ChunkPostProcessor.js` are `// @ts-check`ed against it, and `FormattingChunk`, `FullTextChunk` and the batch step's chunk are `Pick`s of it, so renaming a field fails type-check at every reader. One implementation, `src/utils/text/TextChunker.js`, splitting on every Unicode punctuation category (`\p{P}`: Pc Pd Pe Pf Pi Po Ps; symbols such as `$` and `+` stay in the text), one module-private regex. `isPunctuationSeparator(char)` is its method. A Rust twin was deleted (ADR-079): no faster, and it chunked 0.0-0.2% differently on real text (measured over 5 novels, 17M characters; nearly all `——` before closing punctuation).

**Rules** (`test-fixtures/chunker-parity.json`, read by `TextChunker.parity.test.js`): split on Unicode punctuation including dashes (Pd: `-`, `—`, `——`) and `_` (Pc), and keep a `/` between two ASCII digits whole (`23/30`, `3/4`) while splitting any other `/`. A mark inside a `keepTogether` span (an occurrence of an active proper-noun key with punctuation in it, `findKeyOccurrences`; ADR-112) is content, not a separator. `content` is trimmed through `TextChunk`.

**`startIndex` of a chunk with empty content is unspecified** (a leading punctuation chunk gets 0, a trailing one after a line break -1), and nothing reads it: `chunkStartChar` (`TranslationEngine.js`) only reaches chunks with Chinese content. The fixture holds `null` for it and the harness skips it; a chunk with content must match: `text.slice(startIndex, startIndex + content.length) === content`. `TextChunk` trims `content` and skips the same leading whitespace in `startIndex`, so an indent is not part of either (until 2026-10-24 `startIndex` pointed at it, and a single-chunk text opening with whitespace recorded every unit's `originalStart` two or more characters early, so the Chinese panel's clickable units were the indent characters). The old `endIndex` field had no reader and was deleted. If something starts reading punctuation-chunk positions, define it first (the chunk's own first character is the natural meaning) and change the chunker.

## TextTokenizer

The Phase-0 tokenization seam: splits raw input text into `Token[]` (type, value, start, end) before the 5-phase pipeline runs (`tokenize(text): Token[]`, `src/utils/text/TextTokenizer.ts`). One implementation, pure JavaScript. A Rust twin was deleted (ADR-079): about 8x slower than the JS code, and its final output was the reference.

**Classification.** The text is NFC-normalized first, so `start`/`end` index the normalized text in UTF-16 units. Then one token per CJK ideograph (Unified, Extension A U+3400–4DBF, Compatibility U+F900–FAFF), per run of ASCII letters, per run of ASCII digits, per run of Unicode `White_Space`, and per ANY OTHER code point, typed `punctuation` (so `_`, U+FEFF and an astral symbol are punctuation, one token each). **Punctuation is never grouped**: `……` is two tokens and `：“` is two, because the punctuation dictionary is keyed by single characters, so each token has a full match. Grouping them (the old JS regex did) left `：“` unmatched and `cleanupFormatting` spaced it (`ạo : Tiền` against `ạo: “Tiền`), which the real-engine harness caught on 28 of 48 character-only windows (ADR-079).

**Fixture.** `test-fixtures/tokenizer-parity.json` holds 11 cases (`expected` values and types), asserted by `src/utils/__tests__/TextTokenizer.parity.test.ts`. Verified against an independent port of the deleted Rust classifier over the whole 55-book library: 0 differing lines of 3,769,999, 173,682,420 tokens.

## Engine Reinitialization

The operation behind the "Reload Dictionary" button (Cmd/Ctrl+R) and, once a Reader exists, behind switching books. The user-facing label says reload; the operation **discards the engine and builds a new one**.

`useTranslatorEngine`'s `reinitialize(rawDictionaries, options)` (the `reinitializeEngine` of `useEngine()`) optionally re-reads `config.json` (`forceConfigReload`) and takes `activeProperNouns` from it, or takes the list its caller hands over (`activeProperNouns`, the binding's rebuild), yields a frame, then runs the same `runEngineInit` the mount path uses: destroy the outgoing engine (if any) → `filterDictionariesForEngine` → `engineRef.current = createTranslationEngine()` → `initialize()`. The previous engine is destroyed before the replacement is constructed — `runEngineInit` does this itself, on both the mount path and every `reinitialize()` call, not just the explicit `destroyEngine()` the `useForceReload` path also calls beforehand.

**Every init is serialized, mount included.** A call that arrives while an init runs waits behind it instead of being dropped, and calls that pile up collapse into one run with the latest dictionaries and options (`forceConfigReload` is OR-ed, so a forced reload is never downgraded, and a handed-over `activeProperNouns` survives a later request without one). Each waiting caller resolves with that run's outcome, `{ ok: true } | { ok: false, error }`, and the promise never rejects. `BookBindingContext`'s rebuild adapter turns `!ok` into a throw, which is what feeds the store's `applyError` and a tier move's `failures`; `useForceReload` shows the message. A failed init also lands in `initError`/`enginePhase`, which is what each tab's error panel reads. (The old design returned early on a busy call, so a binding applied mid-init never reached the engine, and reported success from the previous engine's `isReady()`.)

**The engine's active list is a snapshot, on purpose.** The `activeProperNouns` the engine is built with is the one `useTranslatorEngine` holds; a Configuration toggle changes saved config and not the engine until a reload (ADR-066). It is not exposed on `useEngine()`. The engine decides "is this match a proper noun" with `isActiveProperNounSource` (`FictionDictionaryFilter.ts`).

Three consequences worth stating plainly, because the name hides all of them:

- **Nothing inside the engine survives.** Any state that must outlive a reinitialization — a Reader's scroll position, current line, open-book binding, translated-window cache — belongs to the caller, never the engine.
- **Switching books is the same operation.** Write `activeProperNouns` to `config.json`, then `reinitialize(raw, { activeProperNouns })` with the list just written (#128). There is no separate book-switch path.
- **There is no in-place dictionary reload.**

Distinct from `WasmProcessorLifecycle`, which governs the module-scope WASM processors. Those are **not** per-engine: `WasmPatternProcessor` holds module-level `wasmPatternProcessor`/`wasmModule`/`lifecycle`, and `PatternStore.initializePatterns` calls `reinitializeWasmPatternProcessor`, which resets and re-initializes that shared processor with the new pattern set. So two concurrently-initialized `TranslationEngine` instances cannot hold different pattern sets — the last to initialize owns the global one. **One engine instance per app, structurally** — enforced by `EngineProvider` (`src/components/EngineContext.jsx`), which constructs the engine once above the tab container and is the sole caller of `useTranslatorEngine`; `Translator.jsx` (and any future tab needing translation) consumes it via `useEngine()` rather than calling the hook itself.

Entry points: `src/components/EngineContext.jsx` (`EngineProvider`, `useEngine`), `src/hooks/useTranslatorEngine.js` (`reinitialize`, `runEngineInit`), `src/utils/TranslationEngine.js` (`createTranslationEngine`, `destroy`). See also the `useReloadRetranslate` entry below for the capability function layered on top.

## useReloadRetranslate

The capability function `Translator.jsx` supplies as `forceReloadCtx.retranslate` for `useForceReload` (`forceReloadCtx.reinitializeEngine` is `useEngine()`'s own, with no wrapper) (see ADR-027-era `ForceReloadContext`).

**Not** absorbed into `useForceReload.js` itself — doing so would have replaced 2 composed capability functions with ~8 raw primitives (`engineRef`, `reinitialize`, `translateText`, `translateCharacterOnly`, `setStreamingText`) as `ForceReloadContext` fields, widening that interface from 10 fields to ~16 — the opposite of deepening. Instead, two small hooks construct the same 2 composed functions `Translator.jsx` already supplied, keeping `ForceReloadContext`'s shape unchanged while moving the logic + its tests out of the 1300+-line component.

- **`useReloadRetranslate({ engineRef, translateText, translateCharacterOnly, setStreamingText })`** — `src/hooks/useReloadRetranslate.js`. Requires a ready engine and throws `Error('Engine not ready')` otherwise (the 100ms/+500ms settle waits were deleted: a reload's `ok` outcome already means the engine finished initializing, and proceeding unready streamed `translateText`'s placeholder string under a success toast; `useForceReload` shows the throw as "Retranslation failed"). Then runs `translateText`, streams the result, and queues `translateCharacterOnly` with `setTimeout(…, 0)` — not awaited, so the success toast fires first (pinned by a test). Owns the success toast.

It is directly unit-tested (`useReloadRetranslate.test.js`) with fake timers and mocked `engineRef`/dependencies — no `Translator.jsx` mounting required.

## DictionaryEntryForm

All form logic for creating and editing a dictionary entry: field state, `initialSource` auto-populate (never the clipboard), rough-translation generation from the character dictionary, character/pattern validation, existing-entry detection across all dictionaries, and submit. `handleSubmit` returns `Promise<boolean>` — `true` means saved; the component calls `onClose()` only on `true`.

Receives `{ updateEntry, addEntry, dictionaries }` injected from the caller's `useDictionary()` call — not called internally — so tests use plain mocks without DictionaryContext. DOM refs (`sourceInputRef`, `translationInputRef`) are created inside the hook and returned; the component binds them to `<input ref={...}>` elements. The `DictionaryEntry` component retains `useDictionary()`, `onClose`, and JSX rendering only (~300 LOC).

Entry point: `src/hooks/useDictionaryEntryForm.ts`. Called from `src/components/dictionary/DictionaryEntry.tsx`.

### Existing entry

The entry the Add form's notice names for a source: `findExistingEntry(dictionaries, source, target, editedSource?)` in `src/utils/dictionary/ExistingEntry.ts`. The target's own entry wins when it holds the source ("Already exists in this dictionary · Saving will update the existing entry"); otherwise the first holder in the dictionary display order ("Found in X · Use this translation"). Lookup tables count as holders; the entry being edited is not existing for itself. The form stores only the source it asked about (when the translation field gains focus; cleared by a source edit or Dismiss) and derives the match each render, so it follows a shortlist or dropdown switch and edits made elsewhere. Until 2026-11-26 the first dictionary in disk order won and the match was stored: with the source in the target and in a dictionary listed before it (1,066 of 56,777 production sources sit in more than one entry dictionary), the form showed "Found in X" and never warned that saving overwrites (architecture review round 47, candidate #1).

## DictionaryTrieBuilder

The one trie-construction path: `DictionaryManager.loadDictionaries` builds every trie here (the persisted trie cache was deleted, ADR-075). No `this`, no I/O, no logging — `DictionaryManager` still owns disposal, Map storage, and logging invalid entries; this module owns only the entry-by-entry trie insert. A dictionary's priority is not decided here (see "Dictionary priority ladder").

One export: `buildTrieFromDictionary(dictionary)` — builds a `DictionaryTrie` from raw dictionary JSON, returns `{trie, entryCount, invalidSources}` with node metadata `{allowAsPatternVariable, semanticType}`; invalid entries (no string value, no `.translation` field) are collected rather than logged internally, so the caller decides how to surface them.

Which dictionaries the engine loads is now decided once, by `filterDictionariesForEngine` inside `TranslationEngine.initialize`.

Entry point: `src/utils/dictionary/DictionaryTrieBuilder.ts`. Not barrel-exported — sole caller is `DictionaryManager.js` in the same directory (matches the `MatchComparator.ts` convention).

## AppearanceConfig

The validation adapter for appearance-settings IPC reads/writes — the `AppConfig` discipline (`validateApiResult` + per-field `fromRaw` typecheck) applied to the previously-unvalidated appearance seam. Before this module, `useAppearanceSettings.ts` and `App.jsx`'s startup FOUC-prevention bootstrap each independently spread-merged raw IPC data into state with no per-leaf type check — a wrong-typed field (e.g. `fontSize: 123`) would reach `applyAppearanceToCssVars` unchecked. Same failure class as two prior confirmed bugs.

`fromRaw(raw)` validates per-leaf, not per-section: a bad `chineseText.fontSize` falls back to `DEFAULT_APPEARANCE.chineseText.fontSize` alone — sibling leaves in the same section (a valid `fontFamily`) survive. Each text field is checked by its Appearance property, the same check typing in the Appearance tab runs; `theme: 'light'|'dark'|'auto'` is checked by union membership. A section's fields are its default's keys: the Chinese box (`ChineseFontSettings`) has no face, weight or word spacing, and a reading box (`ReadingFontSettings`) has all of them, each required. `customColors` (declared on `AppearanceSettings`, zero read sites anywhere) is intentionally omitted from `fromRaw`'s output, matching pre-existing behavior.

The cache, lock and unread refusal are the App File's (`createAppFile`, GLOSSARY "App file"), as for every other App File. The module exports the file's view as `appearanceFile`; `useAppearanceSettings` renders it through `useAppFile`, so its load state and an unreadable file's reason come from there, and the hook holds only the unsaved `draft` and the rejected typed text, saving through one `commit`. No `toRaw` either — `AppearanceSettings`' internal shape already matches the IPC wire shape (unlike `AppConfig`'s engine/ui/session regrouping).

`loadAppearanceConfig()` always returns a fully defaults-filled `AppearanceSettings` (never partial, never throws on a `success:false` envelope — only on a malformed envelope shape) — same contract as `loadAppConfig()`. `saveAppearanceConfig(settings)` throws on `success:false`.

`DEFAULT_APPEARANCE` moved here from `useAppearanceSettings.ts` (still re-exported from there for `App.jsx` and existing test imports) to avoid a circular import between the hook and this module.

Entry point: `src/utils/appearanceConfig.ts`. Read by `useAppearanceSettings.ts` (`appearanceFile` and `saveAppearanceConfig`) and `App.jsx`'s startup bootstrap (`loadAppearanceConfig`) — both previously called `window.electronAPI.loadAppearanceSettings`/`saveAppearanceSettings` directly.

## Appearance property

One setting a text box holds as free text (font, size, letter spacing, line height, paragraph spacing, and on a reading box weight and word spacing), with what it accepts and the CSS variable it is written to. The table in `src/utils/appearanceProperties.ts` is the one place both live: `fromRaw` checks a loaded value with it, `useAppearanceSettings` checks typed text with it, and `applyAppearanceToCssVars` and the Appearance tab's preview name the variables from it (`appearanceCssVar`: `--chinese-text-`, `--full-translation-` or `--character-only-` plus the property's suffix). Before it, each property was listed by hand in the type, the loader, the writer and the form, the form re-supplied defaults the types left optional, and a typed value was checked only at the next launch.

What each accepts: a family list, any non-empty text; a size, a positive length in px, rem, em or pt; letter and word spacing, `normal` or a px/rem/em length (letter spacing also maps the old `tight` and `wide` to the lengths they meant, from a `Map` so a saved `constructor` is no keyword); a line height, what the Reader's row estimate resolves (`lineHeightToPx`); a weight, 1 to 1000; a paragraph spacing, a px/rem/em length, the units the Reader's row estimate resolves (`cssLengthToPx`), unit required.

Not Appearance properties: the face, which is a choice and decides what a reading box's family, tracking and weight render (`resolveReadingType`), and the UI Font, which writes the kit's own variables.

## DictionaryConfigManagement

The state, mount-time load/migration effect, and CRUD/rename/quick-add handlers for the Configuration screen's proper-noun dictionary list — extracted so `ConfigurationManager.tsx` stays render-only, matching the hook-extraction pattern already applied throughout `src/components/dictionary/`.

Owns: available/active dictionary lists, loading/error state, new-dictionary-modal and rename-mode state, default-quick-add-dictionary state, the mount effect (loads dictionaries, then runs `createMissingPatternHalves` from **Dictionary pair** — migration failure is a silent `logger.warn`, non-fatal by design, not surfaced to the user), and the handlers (`handleToggleDictionary`, `handleCreateDictionary`, `handleStartRename`, `handleCancelRename`, `handleConfirmRename`, `handleSetDefaultQuickAdd`, `handleMoveTier`, and the preset ones: `handleApplyPreset`, `handleSubmitPreset`, `handleDeletePreset`, with the name dialog's state; see **Dictionary preset**).

Calls `useDictionary()` internally rather than taking it as an injected param — single call site, unlike the `DictionaryProvider`-composed hooks in `src/components/dictionary/` (`useDictionaryCRUD`, `useDictionaryHistory`, etc.) which need injection to share state across composition. Raw `useState` setters are exposed directly for the 3 pure-UI-state fields (`showNewDictionaryModal`, `newDictionaryName`, `renameValue`) — no invariant to protect, so no action-wrapper ceremony.

Entry point: `src/components/configuration/useDictionaryConfigManagement.ts`. Sole caller: `ConfigurationManager.tsx`.

## Dictionary pair

A fiction (`properNouns-f_X`) or generic (`properNouns-_X`) proper-nouns dictionary together with its patterns half (`patterns-f_X` / `patterns-_X`), coupled by name (ADR-027, ADR-048); a custom `properNouns-Foo` is a single file. Rust creates and renames a pair as one operation; `src/utils/dictionary/DictionaryPairs.ts` is the one place that also brings the app's in-memory `dictionaries` along: `createDictionary(id, ops)` (pair or single file by `hasPairedPatterns`, then loads every half), `renameDictionary(oldId, newId, ops)` (swaps every half in memory as one Dictionary Store operation — which halves moved is decided by the old id, as Rust's cascade is), and `createMissingPatternHalves(ids, ops)` (the mount-time migration for dictionaries made before their tier was paired). `ops` is `DictionaryContext`'s `loadDictionary`/`applyRename`, injected. Callers: the Configuration tab (generic and custom) and `BookBindingContext` (fiction, which adds its queue, book records and fiction-list refresh around the same calls).

## Dictionary id holder

Anything that keeps a dictionary's id and so must follow a rename, a promotion or a demotion. There are three kinds, each carried by one owner:

- **Rust's**: the pair's two file names, and `config.json`'s `activeProperNouns`, `lastSelectedDictionary` and `defaultQuickAddDictionary`, rewritten with the file move and rolled back with it (ADR-060).
- **Saved**: the book records (bindings and dictionary sets), the intentional marks and the presets. `carryDictionaryId(oldId, newId)` (`src/utils/dictionary/DictionaryIdCarry.ts`) reads off the two tiers whether it is a rename, a promotion or a demotion, tries every holder, and reports each one: `null`, or why it still names the old id. The Book Binding Store calls it on its queue.
- **In memory**: undo history (cleared, since its edits name the old ids), the Dictionary tab's selection, the dictionary picker's recent targets, the cross-dictionary workspace (both baskets with their targets, chips and conflict decisions, and the Worklist card), and the open book's binding (`bindingAfterRename`: renamed with its dictionary, answered "none" when it is promoted). They follow the Dictionary Store's `onRename`, inside the turn that drops the old id and before any subscriber hears of it.

The last two are separate on purpose (ADR-067 addendum 2026-12-11). Pinned by `DictionaryIdCarry.test.ts`, `CrossDictionaryWorkspace.gather.test.ts` and `DictionaryManager.rename.test.tsx`.

## DictionaryListOrganizer

Pure 3-way category split (Base / Generic / Fiction) for the Configuration screen's dictionary-id list, each bucket in the dictionary display order. `categorizeDictionaries(ids)` buckets by the naming convention: `properNouns-f_*` → fiction, `properNouns-_*` → generic, everything else (including bare `'properNouns'`) → base.

Entry point: `src/utils/dictionary/DictionaryListOrganizer.ts`. Not barrel-exported — sole caller is `useDictionaryConfigManagement.ts`, matching `MatchComparator.ts`'s single-caller convention.

## Dictionary Kind / Dictionary Tier

A dictionary id answers two independent questions, both owned by `DictionaryIdClassifier.ts`:

- **Kind** — what shape its entries have: `patterns` (`patterns`, `patterns-f_*`, `patterns-_*`), `phrases`, `properNouns` (`properNouns`, `properNouns-*`), or `lookupTable` (the string-only tables: `characters`, `conversion`, `punctuation`). Kind decides move family, the Semantic column, and entry validation. Call sites ask it through `isPatternsDict`/`isPhrasesDict`/`isProperNounsDict`/`isLookupTableDict`, never `kindOf(id) === '…'` — a kind literal is spelled like an id literal, so the comparison would read as (and trip the gate for) a raw id check.
- **Tier** — where it sits in the precedence ladder: `root` (bare `properNouns` / `patterns`), `fiction` (`*-f_*`, one novel), `generic` (`properNouns-_*`, a shared theme), or `custom` (a user-created `properNouns-Foo` with neither marker). The Configuration screen shows `root` + `custom` together as "Base"; the tier keeps them apart because only a custom id has a name of its own (`bareNameOf`, rename). The priority ladder ranks a root and a custom proper-nouns dictionary the same (3).

### Dictionary priority ladder

A dictionary's rank, lower first: `priorityOf(id)` in `DictionaryIdClassifier.ts`, the only source. Proper nouns rank by tier (fiction 1, generic 2, root and custom 3); the fixed names take `patterns` 2, `phrases` 3, `characters` 4, `punctuation` 5, `conversion` 6; any other id (a `patterns-*` pair half included) 10. It breaks ties between equal-length matches (ADR-010), and orders `getDefaultSearchOrder`. `DictionaryManager` stores it per dictionary at load. Nothing passes its own table: until 2026-10-20 a `priorities` option was threaded hook → engine → manager with a hand-copied default, though only one table was ever passed (architecture review round 34, candidate #2).

### Dictionary display order

The one order a picker lists dictionary ids in: `inDisplayOrder(ids, first?)` in `DictionaryIdClassifier.ts`. `first` when given, then the six fixed names (`properNouns`, `phrases`, `patterns`, `characters`, `conversion`, `punctuation`), then every other id A–Z; it returns a new array. A list built from `Object.keys(dictionaries)` comes in disk order, so every picker goes through it: the Add form's dropdown and the Dictionary tab's selector (through `quickAddChoices`, which returns this order, and the tab's own sort for "Show all"), the Move dialog, the binding dialog's fiction list, the Candidate row's "Add to" (its opened dictionary as `first`) and the Configuration screen's buckets. Until 2026-11-24 those were five rules and one unsorted list (architecture review round 46, candidate #5). `QuickAddTarget`'s `byTier` is not a display order: it decides which dictionary an Add targets, so it stays apart.

Both are total: every fixed name (`phrases`, `characters`, …) is tier `root`, and an unrecognized id is kind `lookupTable` — the most inert kind (not movable, no Semantic column, no pattern validation).

The id space is closed: every id is either one of the fixed names or built by `toProperNounsDictionaryId`/`toPatternsId`. **What an id may be** is `isValidDictionaryId`: ASCII letters, digits and `_ . -`, no `..`, at most 100 characters counting the prefix (so a proper-nouns name has 88). The create and rename forms check a typed name against it first (`dictionaryNameProblem`), and every IPC wrapper that names a dictionary checks it before calling Rust. Rust's `validate_dictionary_id` is the safety net and looser on purpose; `dictionary_id_rules.json`'s `idValidity` table pins that everything TS accepts, Rust accepts (ADR-060 addendum). Code that needs a single _specific_ dictionary (`=== 'characters'`) compares the literal; code asking a kind or tier question asks the classifier rather than re-deriving it from a prefix.

**Entry capabilities**: what an entry of a given kind can carry, answered by `entryCapabilities(id)` from one `Record<DictionaryKind, …>` table in `DictionaryIdClassifier.ts`:

| Kind          | `variableFlag` (VAR) | `semantic`     | `variableTypes` (X/Y) |
| ------------- | -------------------- | -------------- | --------------------- |
| `patterns`    | `toggle`             | `whenVariable` | yes                   |
| `phrases`     | `toggle`             | `whenVariable` | no                    |
| `properNouns` | `always`             | `always`       | no                    |
| `lookupTable` | `none`               | `none`         | no                    |

`showsSemanticType(id, allowAsPatternVariable)` is the combined question every surface asks (table rows, the Worklist's card, Rule Matches, the Add form's picker). The dictionary table's filters are derived, not stored: pattern-type filter when `variableTypes`, the one all/allowed/not-allowed variable filter when `variableFlag === 'toggle'`, the semantic filter when `semantic !== 'none'` — the panel and the filter reset read the same fact. A semantic type hidden by `whenVariable` (VAR off) is still saved, never dropped. Layout (column classes, header labels) stays keyed by kind; only which capability columns appear comes from the record. The engine does not read it — it treats proper nouns as always-VAR by dictionary list, not by branching on kind.

**Entry cells**: the row side of the capabilities. `src/components/dictionary/EntryCells.tsx` holds `EntryVarCell`, `EntrySemanticCell`, `EntryTypeCells` (X/Y) and `entryPatcher(patchEntry, id, source)`, the fire-and-forget patch with its catch. Each cell reads `entryCapabilities`/`showsSemanticType` and nothing else. The views that list entries (the Dictionary table's rows, Rule Matches) render them inside their own layouts, which stay per view. Before, the Dictionary row chose its VAR badge and X/Y cells by kind branch while Rule Matches read the capabilities, and the two had drifted.

An always-on VAR (proper nouns) shows a fixed "✓ VAR" badge only in a view whose rows can come from dictionaries of different kinds, `mixedKinds` (Rule Matches). There it tells a proper noun from a phrase with VAR off. In the one-dictionary Dictionary table it would sit on every row and tell nothing, so the row shows none and the proper-noun Translation header says it once in its title.
The click-to-edit cell is `src/components/EditableCell.tsx`, shared by the Rules forms and the entry rows, which label their cells `Source for X` / `Translation for X`.

## Quick-add target

Which dictionary Cmd-5 (proper noun) and Cmd-6 (structural pattern) add to. One rule, `quickAddTarget(kind, view, dictionaries)`, decides it for every surface — Translator modal, Dictionary tab, Reader — over a **quick-add view**: the `{ defaultQuickAddDictionary, activeProperNouns }` pair the decision reads.

**On the Dictionary tab the same digits pick a table, not a modal**. `dictionaryTabNavigation(key, { loadView, dictionaries, unreadDictionaryIds })` (`src/utils/dictionary/DictionaryTabNavigation.ts`) answers `select` a dictionary, `refused` with the toast text, or `null` for a key that is not one of the six. Cmd-1..4 name `characters`, `phrases`, `properNouns` and `patterns` outright, and call `loadView` for none of them. Cmd-5 and Cmd-6 ask `quickAddTarget`, so a `none` target (patterns half missing or unread) becomes `refused` with `quickAddMissMessage`'s text. `matchHotkey` decides only that a digit reaches the Dictionary tab (`dictionaryTabHotkey`); `TabbedInterface` applies the answer, and the Translator and Reader digits stay `DIGIT_ACTIONS`' (different outcome: open a modal).

One source for every surface: `BookBindingContext`'s `loadQuickAddView()`.

- **A book open in the Reader** — config _as its binding implies it_ (`quickAddViewForBinding` in `BindingActivation.ts`: `quickAddTargetForBinding` + `activeProperNounsForBinding`, the same arithmetic `BookBindingContext` writes on bind), for the Translator and the Dictionary tab as much as the Reader. No Add reads a fiction id from config that the binding did not put there; see `src/utils/reader/CLAUDE.md`.
- **No book open** — config as loaded.

`useDictionaryModals({ owner })` reads that one loader from the binding provider for both the Translator and the Reader, and every opener, Cmd-1..6, loads through it — Cmd-1..4 too, because their dropdown offers the view's dictionaries. The Dictionary tab's Cmd-5/Cmd-6 switch the table rather than open the form, so `TabbedInterface` calls `quickAddTarget` over `loadQuickAddView()` directly. The form's "Full" line asks the engine through `useEngine().engineAccess` as `owner` (`'translator'` or `'reader'`); the hook builds that function once, so no surface passes an engine function down.

Rule: Cmd-5 takes the default if it is active, else the first active proper-nouns dictionary by tier (`fiction → custom → generic`, alphabetical within a tier, never root), else `properNouns`. Cmd-6 mirrors it (ADR-048): the patterns half of the default if it is active and paired (fiction or generic), root `patterns` if the default is root `properNouns`, else the patterns half of the first active paired dictionary by tier (`fiction → generic`), else root `patterns`. The only miss is a pair whose patterns file does not exist in memory (`pairMissing`).

**Quick-add choices** — the dictionaries the Add form's dropdown offers, `quickAddChoices(view, ids, opened)`, decided over the same quick-add view as the target: every non-proper-noun kind; a proper-nouns dictionary while the view has it active; a paired patterns dictionary while its proper-nouns half is; and always `opened`, the dictionary the form opened on, so a fallback target is never missing from its own dropdown. The Dictionary tab's selector lists the same choices: it renders the view from `useAppConfig()` and the binding (`quickAddViewForBinding`, the rule the loader applies) and calls `quickAddChoices(view, ids, selectedDictionary)`, so the selected dictionary is always listed, the tab never disagrees with an Add while a book is open, and a config save or bind made on another tab shows at once. Until 2026-11-26 it loaded `loadQuickAddView()` in an effect each time the tab was shown; before that it filtered raw config with its own copy of the rule. "Show all", or config not yet loaded (`null`), lists every dictionary. The view travels with the open modal (`useDictionaryModals`' modal state → `DictionaryEntry`'s `quickAddView`); a form given no view shows no dropdown. **Quick-add dialog**: `useDictionaryModals` owns the whole dialog — it reads its own providers (`DictionaryContext`, `BookBindingContext`) and returns `handlers`, one opener per Add action keyed by the dispatch table's action types (`QuickAddAction`), which each surface spreads into its handler map as is, and `dialog`, the rendered error boundary + `DictionaryEntry` wired from its modal state and keyed per open; the modal state itself never leaves the hook. No caller renames its openers; only tests inject `shortlistMemory`. Each surface passes its `owner`, from which the hook makes the form's `translatePreview` (`translatePreviewOn(engineAccess, owner)`, `useFullTranslationPreview.ts`); a surface on the native engine passes `nativePreview` instead, new for each index, so an open form asks again after an edit. The form shows the seeded source's Full Translation on the running engine as a "Full" line under the gloss, on today's engine asked through `EngineAccess` as that surface (the Translator as `'translator'`, the Reader as `'reader'`), where it reflects the dictionaries as of the last rebuild. The Dictionary tab's form gets none and shows no such line. The Translator renders `dialog`, the Reader renders `useReaderCommands`' `quickAddDialog`; a new quick-add field is a change to this one module.

**Quick-add shortlist** — the dictionaries a Cmd-3 (`properNoun`) or Cmd-4 (`structuralPattern`) Add switches between without the dropdown, `quickAddShortlist(kind, view, dictionaries)`: the root dictionary, then each active custom and generic proper-nouns dictionary by tier (Cmd-4: their patterns halves, dropping custom and missing files). Fiction is left out — Cmd-5/Cmd-6 reach it. The form shows it as a toggle row; the opening key cycles it and Option-1..9 jumps (`shortlistKeyTarget` in `DictionaryEntry.tsx`), keeping typed fields (`selectDictionary`, unlike the dropdown, which clears). `useDictionaryModals` remembers the last shortlist pick per kind for the session, shared by the Translator and the Reader, and opens on it while it is still on the shortlist; otherwise root.

## Selection mapping

Turning a selection in a translation panel — the Translator's Full Translation, the Reader's Translation panel — into the Chinese it came from, so the quick-add keys (Cmd-1..7) can be pressed where the reader is actually looking. The selection **snaps** to the whole units it touches; their **covering span** is the source text from the earliest unit's start to the latest unit's end, gaps included, because a dictionary entry is one contiguous run of Chinese however the translation reordered it. A span that crosses a line is **refused**. A selection over no unit is **unmapped** and the key keeps the raw text, as it does for a selection anywhere else.

Only the Chinese travels, with its **selected place**: the text it is in and the range there, which the native engine's surfaces need to say what won over an added entry ("Native engine"). The Original panel is mapped for that alone (`mapOriginalSelection`), in the Reader and in the Translator on that engine: its text is taken exactly as selected, never snapped. The selected Vietnamese is deliberately **not** used as the Translation guess: it is whatever phase won in the engine — often a phrase value, where a proper noun wants its per-character reading — so the Add form guesses as it always does, a matching Transform Rule first, then the character gloss.

Each surface registers its own mapper (`useSelectionMapper`) rather than the hotkey registration holding one, because Cmd-7 belongs to the tab container, which knows no panel. `src/utils/highlighting/SelectionMapping.ts`.

**What an Add starts from** is one question, `resolveQuickAddSource`, asked by every Add route: the mapped Chinese; else the refusal; else the plain selected text; else, with nothing selected, the clipboard. It reads the clipboard only in that last case and never writes it. The Add form itself never reads the clipboard — its `initialSource` is all it starts from, so a form opened by a button (the Dictionary tab's Add) opens empty. The Reader's palette asks it too, when it opens.

## SegmentedParagraphs

The shared paragraph-grouped segment renderer for the two char-only Clickable*Semantic components (`ClickableOriginalSemantic.tsx`, `ClickableTranslationSemantic.tsx`). Both had independently re-implemented an identical paragraph-wrapping loop (map paragraphs → div with conditional `marginBottom` on all but the last → inner map building a clickable/non-clickable segment) despite genuinely different title formats, highlight arity (`isUnitHighlighted` called with 1 vs 2 highlight args — see `UnitHighlightPredicate`), click directions, non-clickable className logic, and fallback/empty-state branch counts (Original has 2 branches — missing text vs empty semantic array; Translation has 1).

Interface: `renderSegmentedContent({ segments, paragraphs, getTitle, isHighlighted, onUnitClick, getNonClickableClassName, renderFallback, containerClassName, paragraphClassName, paragraphSpacingVar })`. The function owns the loop, the fallback dispatch (`segments.length === 0`), and the `<HighlightableSegment>` construction. Every piece that actually differs between the two callers is an injected callback — `renderFallback` in particular stays caller-owned specifically because the two components' empty-state branch _counts_ differ, not just their content.

Plain function, not a component — matches the pre-extraction style (both callers used plain arrow functions) and avoids introducing a new reconciliation boundary between the callers and `HighlightableSegment`'s own memoization.

Entry point: `src/components/char-only/SegmentedParagraphs.tsx`. Not barrel-exported (the `char-only/` folder has no index file) — imported directly by both callers, matching how `HighlightableSegment.tsx` is already imported.

## PositionBasedSegmentBuilder

The direct-placement fast path for `precomputeOriginalSegments` (original Chinese panel): when every semantic-array entry already has `originalStart`/`originalEnd` metadata (set during `postProcess`), walks entries sorted by `originalStart` instead of running the greedy scan. Avoids the scan's first-available tie-breaking, which can diverge from the Vietnamese panel's assignment order for duplicate translated words. Only fires for single-chunk Full Translation texts (no internal punctuation): a later chunk calls `setPositionByMatch` with a chunk-local `tokenIndex` while `addUnit` stored the global one, so no unit matches and `originalStart` stays `-1`. Character-only never sets `originalStart`, so its original panel always runs the scan, and prose with sentence punctuation does too.

Split out of `SegmentPrecomputer.ts`; self-contained, shares no state or matching logic with `precomputeOriginalSegments`. Not that pair; the split doesn't reopen ADR-036. Its existing tests (`SegmentPrecomputer.test.ts`, `describe('buildSegmentsFromPositions (fast path)')`) test it black-box through `precomputeOriginalSegments`'s routing and needed no changes — they never imported the function directly, since it wasn't exported before this extraction.

Interface: `buildSegmentsFromPositions(text, semanticArrays) → Segment[]`. Takes `Segment`/`SemanticArrays` as type-only imports from `src/types/SemanticTypes.d.ts`, where `Segment` moved from `SegmentPrecomputer.ts` on 2026-10-11, so the two modules no longer import each other even at type level.

Entry point: `src/utils/highlighting/PositionBasedSegmentBuilder.ts`, barrel-exported from `src/utils/highlighting/index.ts`. Sole caller: `precomputeOriginalSegments` in `SegmentPrecomputer.ts`, gated by the `allHavePositions` check.

## emptySemanticArrays

A small dedup extraction from `TranslationEngine.js`, scoped file-wide rather than to a single method — no call site is on the DO-NOT-EXTRACT list (`translateSinglePass`/`postProcess`).

`emptySemanticArrays()` — the `{ original: [], translated: [], metadata: [] }` fallback shape for `semanticArrayBuilder?.getArrays() || ...`. Zero `this` state — a plain exported function, not a TranslationEngine method. Entry point: `src/utils/highlighting/SegmentPrecomputer.ts`, barrel-exported.

## Memory signals on macOS

**The app targets macOS only, where the web view is WKWebView, and WebKit has no `performance.memory`** (checked in the deployed app: `typeof performance.memory === "undefined"`). Everything that read it was inert there and has been deleted (ADR-069 and later). The input limit is a fixed `MAX_INPUT_TOKENS` (15,000) held in `engine.maxInputTokens`.

What bounds memory is deterministic: the Reader's single decoded book. **The pressure-reactive batch stack was deleted:** it was inert on macOS, and its cleanup was reachable only from those inert triggers, so it never ran. Git history is the way back if a Windows target ever exists; that port would choose its own memory signal after measuring. **Open, not built:** a real memory signal for the reloads below. App-process RSS would not do, since WebKit's content runs in a separate process; two data points in the termination log are too few to design from.

**The app sometimes reloads by itself mid-reading (reported 2026-10-03, built app, unpredictable).** No app code does it: the only `window.location.reload()` calls are buttons on error screens. Tauri's macOS runtime reloads the page when WebKit terminates the web-content process (memory pressure, a crash or a watchdog). Cause unconfirmed; memory is the leading guess. `src-tauri/src/webview_diagnostics.rs` now records each termination: it sets Tauri's `on_web_content_process_terminate` handler, which replaces the default, so it appends a line to `webview-terminations.log` in the app data folder (a `launch` line at startup, then `web-content-terminated` with the uptime and the count this run) and reloads exactly as the default did. Read that log after a reload to see when it happens and how long the session had run.

## ProgressiveBatchText

The running translated text of `translateWithProgressiveBatches`. Owns one step per batch, in a fixed order: `translatePunctuation(batch, translateText, allChunks)` (neighbour lookups for comma spacing read `allChunks`, every chunk of the text, because the batch holds only translatable ones), `reconstructText`, `cleanFullText`, append. It keeps the cumulative text, which the batch event (`onBatchComplete`) carries. A batch that throws propagates: there is no fallback text.

Interface: `createProgressiveBatchText({ translatePunctuationText, chunkPostProcessor }) → { addBatch(batch, allChunks) → { batchText, cumulativeText } }`. Plain module, no engine state, so tests feed it chunks.

The engine's per-batch order is: `addBatch`, then `onBatchComplete`. The builder is not touched per batch: casing is set once, by FullTextAssembly. It fires from the progressive loop, after the add, so `partialText` includes the batch that just finished. The event carries text and counts only, never semantic arrays (ADR-105); the caller throttles. This text is not the final text: batches are cleaned with `cleanFullText`, and the whole text is finished once, afterwards, by FullTextAssembly.

Entry point: `src/utils/text/ProgressiveBatchText.ts`. Not barrel-exported. Sole caller: `TranslationEngine.js`'s `translateWithProgressiveBatches`.

## FullTextAssembly

The Full Translation result, built from every chunk once the batches are done. Owns, in this order: punctuation translation over _all_ chunks (comma-quote spacing reads a chunk's neighbours), `applySmartCapitalization` over all chunks, `reconstructText` then `finishFullText` once (the only NFC step), `matchWordSegments` against the finished text, then `setTranslatedCasing` on the builder for every unit the segment match placed (a unit it did not place keeps the form the phases gave it), and the result arrays copied by `snapshotSemanticArrays`. Segment matching reads the arrays as the batches left them and is case-insensitive, so the casing step comes after it.

Interface: `assembleFullText(chunks, { chunkPostProcessor, translatePunctuationText, properNounTranslations, builder }) → { translatedText, semanticArrays, prebuiltSegments }`. Unlike CharOnlyAssembly it works on the engine's shared `SemanticArrayBuilder`, which the batch phase filled, and mutates it once at the end (`setTranslatedCasing`). Everything else is injected, so tests need no engine.

Not owned: the batch loop and its preview text (ProgressiveBatchText), the builder's contents (the phases fill it), and the precondition guard it keeps verbatim: no translated chunk, or no semantic units, gives `prebuiltSegments: []` and a log line.

Entry point: `src/utils/text/FullTextAssembly.ts`. Not barrel-exported. Sole caller: `TranslationEngine.js`'s `translateWithProgressiveBatches`.

## CharOnlyAssembly

The Character-only result, built from tokens the engine has already stamped. Owns, in this order: the output text (`translated ?? value` per token, with `needsSpaceCharOnly` deciding the space after each), one semantic unit per `chinese_char` whose `translated` differs from its `value`, `finishCharOnlyText` over the whole text, the position back-fill, which also takes each unit's casing from the range it placed. The back-fill searches each unit's text, case-insensitively, in the _finished_ text, moving a cursor forward so repeated words get distinct, increasing positions; it must run after finishing (finishing rewrites the text). A unit the search cannot find stays unmapped (`translatedStart = -1`) and does not move the cursor.

Interface: `assembleCharOnlyResult(tokens, translatePunctuation) → { translatedText, semanticArrays }`. Pure; it builds its own private `SemanticArrayBuilder`, so it touches no engine state.

Not owned: the stamping pass (`TranslationEngine.processCharacterOnlyTokens`, which uses `this.applyMatchToTokens`) and `prebuiltSegments: []`. The pass looks up `characters` with `characterMatchFor`, a synchronous point lookup over `DictionaryManager.lookupCharacter`, shared with Phase 5 (ADR-087); it does not call `findMatchesAtToken`. Punctuation tokens are not matched at all: `applyMatchToTokens` ignores a non-Chinese start token, and `cleanupFormatting` translates punctuation later, through the same punctuation dictionary scan Full Translation uses (ADR-089).

Entry point: `src/utils/text/CharOnlyAssembly.ts`. Not barrel-exported. Sole caller: `TranslationEngine.js`'s `translateWithCharactersOnly`.

## NumberLiangFix

The post-pass that reads 两 as a tael unit after a converted number. When a token's `translated` is a number (`/^\d+(?:,\d{3})*$/`) and the first non-consumed token after it (consumed followers of the number are skipped) is 两 translated `lưỡng`, that token becomes `lượng` and its `translationSource` becomes `number_plus_liang_fix` (a Phase 3 source string). It must run after Phase 5, because 两's translation does not exist before then; the engine calls it once per `translateSinglePass`, inside `postProcess`'s `profileSync`, even when Phase 5 failed.

Interface: `fixNumberPlusLiang(tokens): void`. Mutates the tokens in place; no engine state.

**Known limits, kept on purpose.** It depends on the user's `characters` dictionary mapping 两 to exactly `lưỡng` (the bundled default has no 两; the production file does), so a different value switches the rule off without a signal. It fires only after a number `NumberProcessor` converted, so only multi-character numerals qualify: `五百二十两` gives `520 lượng`, `五两` stays `Ngũ lưỡng`. A phrase hit wins (`五百两人` gives `500 hai người`). Changing the coverage is a translation-quality decision, not part of this module.

The native engine has the same rule in `alone_after` (`src-tauri/src/engine/split.rs`; ADR-121), decided as the span is made. It asks for a number of the number rule and the `characters` entry, so a `phrases` entry that is `两` alone keeps its word there.

Entry point: `src/utils/NumberLiangFix.ts`, beside `NumberProcessor.js`. Not barrel-exported. Sole caller: `TranslationEngine.js`'s post-Phase-5 step.

## WordSegmentMatcher

The greedy word-position matcher that maps each translated semantic unit onto its actual position in the final assembled output text, producing clickable word segments (`spacing` | `semantic` | `remaining`) in output order. Bug history: an intransitive-comparator bug, fixed by sorting ALL same-length candidates by `tokenIndex`, not just same-translated-text ones.

Algorithm: build candidates from semantic-array entries with non-null translations → sort by `compareByTokenIndex` (Chinese text order), longest first within one `tokenIndex` (a short word cannot claim a place inside a longer one it shares a token with) → find each candidate's first non-overlapping occurrence in the NFC-normalized, lowercased output text → re-sort by actual output position → build segments left-to-right.

Overlap is checked against a sorted list of disjoint claimed ranges by binary search, so there is **no cap on units**: until 2026-10-24 the loop stopped after 1,001 placed units (a performance guard on a quadratic scan) and every later unit fell into a `remaining` segment, losing click-to-highlight in a Translator-tab text of about 1,500 characters or more. Do not reintroduce a limit; pinned by the 1,500-unit test in `WordSegmentMatcher.test.ts`.

Interface: `matchWordSegments(semanticArrays, outputText) → WordSegment[]`. Pure function — no engine state touched anywhere in the algorithm.

Entry point: `src/utils/highlighting/WordSegmentMatcher.ts`, barrel-exported from `src/utils/highlighting/index.ts`. Sole caller: `assembleFullText` in `src/utils/text/FullTextAssembly.ts`.

## useForceReloadContext

Builds the `ForceReloadContext` that `Translator.jsx` hands `useForceReload` (the interface lives here; `useForceReload.js` imports it as a JSDoc `@typedef`). It makes `cancelTranslations` and `destroyEngine` from `engineRef`, `cancelAllTranslations` and `setIsTranslating`, inside `useCallback`, because `useForceReload`'s `handleForceReload` leaves `ctx` out of its dep array (the "stable capability methods" convention). Every other field passes through from another hook.

The execution context `Translator.jsx` hands `useAutoTranslateTrigger` has no factory: it is a plain object literal, typed by that hook's `TranslationExecutionContext`. `type-check:ratchet` checks both objects where `Translator.jsx` builds them: a dropped field, a misspelled key and a ref passed where a function belongs each fail.

Entry point: `src/hooks/useReloadExecutionContexts.ts`. Sole caller: `Translator.jsx`.

## Transform Rule

A user-authored rule that auto-transforms a dictionary entry's Translation guess and stamps its `semanticType`, keyed off 1-4 leading or trailing Chinese characters of the entry's Source text.

Schema:

```ts
interface TransformRule {
  id: string; // stable identity — survives key edits
  matchKind: 'suffix' | 'prefix';
  key: string; // 1-4 Chinese chars, matched against the tail (suffix) or head (prefix) of Source
  charCount?: number; // optional exact total-Source-length constraint (not the key's own length)
  relocate: boolean; // relocate-or-not toggle (false = stay, true = relocate to opposite end) — never a literal word count, see below
  moveReplacement?: string; // if set, substitutes for the key's own glossed words instead of moving them verbatim
  capitalizeExceptN: number; // N words left lowercase
  semanticType: SemanticType; // stamped on the entry when this rule matches
  enabled: boolean;
  label?: string; // optional human note, e.g. "Nanjing-style city suffix"
}
```

`charCount` constrains the TOTAL Source text length, exact-match only — omitted means no constraint. Lets a rule target short names specifically (e.g. only 3-char sources ending in `城`) without also firing on long ones ending the same way. Distinct from `key`'s own 1-4 char cap. **Characters are code points** everywhere in the engine (`charCount`, key length, the per-character gloss, rule and entry ordering), as `parseValidatedKey` already counts: `𠮷` is one character. A variation selector after a Han character counts as its own (a key cannot contain one, a source can).

**Matching precedence**: a `suffix` match always wins outright over a `prefix` match on the same entry — prefix rules are only even considered when no suffix rule matches at all. Within one `matchKind` pool, longest `key` wins on conflict. `(matchKind, key)` is unique at the persistence layer — two rules can't share both fields, but `"城"` can exist once as a suffix rule and once as a prefix rule simultaneously.

**Transform application order is fixed, not configurable**: the capitalize step always runs before the move step, on the original (pre-move) word order. This isn't an arbitrary choice — `titleCaseExceptLastN`'s "except last N" only means the intended words when applied before reordering; running it after `moveLastNWordsToBeginning` would target the wrong words. Traced from the canonical worked example: rough gloss `"nam kinh thành"` → `titleCaseExceptLastN(text, 1)` → `"Nam Kinh thành"` → `moveLastNWordsToBeginning(result, 1)` → `"thành Nam Kinh"`.

**Suffix rules reuse the existing tail-anchored helpers** (`titleCaseExceptLastN`, `moveLastNWordsToBeginning` in `src/utils/wordTransformHelpers.ts`). **Prefix rules have their own mirrored, head-anchored helpers** (`capitalizeExceptFirstN`, `moveFirstNWordsToEnd`) — `matchKind` selects which helper pair runs; the `relocate`/`capitalizeExceptN` field pair is shared, not duplicated per direction.

**`relocate` is always a boolean relocate/stay flag.** It was once a word count (`moveWords: number`); the boolean type itself now enforces the `{0,1}` domain instead of only prose enforcing it. `TransformRuleBackend.loadTransformRules` migrates any persisted legacy `moveWords` key to `relocate` on load (`Boolean(moveWords)`) — in-memory code and new saves only ever see `relocate`. The word-count actually moved (or, with `moveReplacement` set, replaced) is always `[...rule.key].length` (the key's own character count), never derived from `relocate`. `relocate: true` moves to the opposite end (`moveLastNWordsToBeginning`/`moveFirstNWordsToEnd`, or with `moveReplacement` set, `replaceLastNWordsWithText`/`replaceFirstNWordsWithText`); `relocate: false` leaves the words (or replacement text) in the key's own position (a no-op for plain moves, or `replaceLastNWordsInPlace`/`replaceFirstNWordsInPlace` with `moveReplacement` set). The Rules UI (`BinaryToggleChips`) always renders a Stay/Move chip, never a numeric input.

`moveReplacement`: substitutes custom text for the key's own glossed words instead of relocating them verbatim. Worked example: suffix key `山脉` (2 chars), gloss `"Thái Nhạc sơn mạch"`, replacement `"dãy núi"` — `relocate: true` → `"dãy núi Thái Nhạc"`; `relocate: false` → `"Thái Nhạc dãy núi"`.

Storage: a dedicated file, Tauri-fs-synced the same way dictionaries are (own Rust read/write commands) — deliberately NOT folded into `appConfig.ts`'s `config.json`, both because Transform Rules are a growing list (closer in cardinality to dictionary entries than to `AppConfig`'s handful of scalar/short-list fields) and to sidestep `AppConfig`'s documented direct-Rust-write cache-invalidation landmine (see the `AppConfig` entry above) entirely rather than risk a third occurrence of it.

**Saving changes**: `TransformRuleBackend.commitRuleChange(change)` is the one write, a `transform` on the rules App File. Each change is a function of the rule list and runs at its turn against the rules that last saved successfully, so a failed save drops only its own change and the changes behind it re-plan without it; a change that throws at its turn (a conflict) saves nothing. Two hooks read it. `useTransformRules()` is read-only (`rules`, `isLoading`) and follows the backend's cache through `useSyncExternalStore`, so the Add form sees a save the moment it lands. `useTransformRuleEditor()`, called only by `RulesManager`, adds the pending overlay (`rules` shows the saved rules with pending changes applied), the conflict check made when a change is made, the four operations, and the load and save toasts. The earlier design kept the queue and a second copy of the saved rules in hook refs, and gave the Add form's read-only instance the write operations too.

**Explicitly out of scope**: `patterns*` dictionaries. Source text there is a literal template containing an `X`/`Y` placeholder character rather than plain Chinese content, so "trailing/leading N Chinese characters" doesn't carry the same meaning — Transform Rules apply only to `phrases`/`properNouns*` entries.

**A matched rule's casing wins outright over `generateRoughTranslation`'s dictionary-type default** (title-case-all for `properNoun*`, lowercase-all otherwise), for both dictionary kinds — a rule match implies proper-noun-like content (it stamps `semanticType`) regardless of which dictionary the entry happens to be filed under. Mechanically this is moot for `properNoun*`: `titleCaseExceptLastN` unconditionally re-cases every word it touches, ignoring prior casing, so "replace" and "compose-after" produce identical output there. The real effect is on `phrases` (default lowercase-all) — a matching rule title-cases the non-suffix words there too, intentionally making a `phrases` entry read like a proper noun when a rule fires. Implementation: skip the dictionary-type-default casing step entirely when a rule matches; apply the rule's own `capitalizeExceptN` → `relocate` sequence directly to the raw per-char gloss join instead.

**Rules tab authoring UI** (wayfinder ticket, resolved via `/prototype`): table-and-modal layout — dense sortable table (enabled toggle, up/down reorder, edit/delete per row), add/edit via modal dialog. Undo/reset for a wrong auto-applied guess belongs on the dictionary entry form itself (a revert icon next to the Translation field in `DictionaryEntry.tsx`), NOT on the Rules tab. Duplicate `(matchKind, key)` conflicts: inline form error naming the colliding rule, Save blocked until resolved. Three full variant mockups (this one plus a master-detail and a card-grid layout) are preserved on the throwaway branch `prototype/rules-tab-ui` for reference — not on `main`.

**Apply-path lives in `TransformRuleEngine.ts`, not the Quick-Add form hook**: `joinCharGloss`, `generateRoughTranslation`, and `initialEntryGuess` are plain functions in that file taking `dictionaries`/`rules` as explicit params — no React dependency, same module as `findBestMatch`/`applyRule`/`findConflict`. `useDictionaryEntryForm.ts` (the Quick-Add form) is the sole caller, and loads rules via the shared `useTransformRules()` hook (the same one `RulesManager.tsx` uses) rather than a private loader — previously it hand-rolled its own `loadTransformRules()` effect, a second implementation of the same load `RulesManager` already owned.

**Initial entry guess**: `initialEntryGuess(rules, dictionaries, source, target) → { translation, roughGloss, semanticType }` in `TransformRuleEngine.ts` — everything the Add form writes when it is **seeded**, from one pure call. `semanticType` is always complete: a matched rule's type, else the target kind's default (`'character'` for proper nouns, `''` otherwise), so a re-seed never leaves a stale type behind. Seeding is a transition, not a reaction to state: the form seeds once per mount, when `useTransformRules().isLoading` turns false (success or failure — a failed load seeds the rough gloss), and again only when the "Every dictionary" dropdown switches the target. The shortlist switch never re-seeds (typed text is kept). A `dictionaries` identity change — including a failed save's optimistic-write rollback — never re-seeds; before this, it overwrote what the user had typed. Every open of the quick-add dialog is a fresh mount (`<DictionaryEntry key={openId}>`), so an Add fired while the dialog is open gets a new form rather than a new source in the old one. **Rule preview**: the New Rule dialog's "rule's guess" column is `previewRuleGuess(draft, rules, dictionaries, source, target) → { guess, winner }` — `initialEntryGuess` over the saved rules plus the draft (treated as enabled while being written), so it shows what the Add form would really guess; a row whose `winner` is another rule is marked "shadowed by <key>" (e.g. an existing suffix `京城` over a draft `城` for 南京城). With Enabled off, the dialog adds that the Add form won't use the rule.

**Load-time validation**: `src/utils/dictionary/TransformRuleValidation.ts`'s `validateTransformRule(raw): TransformRule | null` now runs per-item, after `migrateLegacyMoveWords`, before the array reaches React — whole-rule drop on any invalid field (no meaningful default exists for identity fields like `key`/`semanticType`), never a partial repair. `loadTransformRules()` returns `{ rules, droppedCount }` instead of a bare array (stays React/toast-free, matching `DictionaryBackend`'s "IO module returns data, caller owns toast" convention); `useTransformRules.ts`'s mount effect fires `toast.warning` when `droppedCount > 0`. `TransformRuleBackend.ts` also now runs the IPC envelope through `validateApiResult` (previously an ad hoc `result.success && result.data` check, inconsistent with every other blob loader). `parseValidatedKey`/`parseValidatedNumber` live here too, so the same file backs both form-time (`NewRuleModal.tsx`/`RuleRow.tsx`) and load-time validation — mirrors the `PatternEntryRules.ts` precedent (shared home for dictionary-entry structure/symmetry checks) and fixes a pre-existing directory-direction oddity: Transform Rules' form-time validator was the only one of this codebase's persist-adjacent validators living in `components/` rather than `utils/dictionary/`.

**Rule field commit**: what an edited Transform Rule value _means_ lives in `TransformRuleValidation.ts`, not in the two editing surfaces. `commitRuleField(rule, field, raw)` (the inline `RuleRow`, per field on blur — `key`/`charCount`/`capitalizeExceptN`/`moveReplacement`/`label` only; the toggles hand over typed values) and `commitRuleDraft(draft)` (`NewRuleModal`'s Save, whose gate and message are `ruleDraftProblem(draft)`) apply one rule per field: `key` is trimmed; an empty `charCount` is absent (any length); an empty `capitalizeExceptN` is invalid, never a silent 0; an empty or whitespace-only `label`/`moveReplacement` is absent, and a non-empty one is trimmed. RuleRow's optional cells commit an emptied value through `EditableCell`'s `allowEmpty` (`useInlineFieldEdit` otherwise never commits empty). `validateTransformRule` reads empty `label`/`moveReplacement` on disk as absent too — so a hand-edited `moveReplacement: ""` no longer deletes the key's words (`applyRule` applies any defined replacement, `""` included; no UI ever wrote one). The conflict check runs on the trimmed key. Widgets stay per surface — the schema-driven renderer ADR-039's sibling investigation rejected stays rejected.

## Book Loading

The Reader's backend seam: raw bytes in, decoded lines plus a line index plus an encoding report out. Two Rust modules, split so that everything with a decision in it is testable from a byte slice.

**`src-tauri/src/book_loader.rs`** is pure — no Tauri, no filesystem, no state. Owns `fingerprint(size, prefix)`, `detect_encoding(prefix, is_whole_file)`, `report_from_detection(encoding, prefix)`, `report_for_override(bytes, label)`, `index_lines(text)`, `load_book(bytes, override)`, and `BookContent` (one text buffer plus `(start, end)` offsets per logical line). Four facts are load-bearing:

- **Detection reads a 64 KiB prefix, decoding reads the whole file.** Detection is roughly two orders of magnitude slower than decoding, and a prefix is equally decisive.
- **GB2312, GBK and GB18030 are three labels but one decoder.** `encoding_for_label` collapses all three onto `GB18030` and reports the label `GBK` plus `strictly_clean`, rather than inventing a distinction the decoder cannot make. `strictly_clean` means no GB18030-only four-byte sequences, no user-defined code points (which land in the Unicode private use area), and no malformed sequences. Detection can only judge it from the prefix, so `load_book` re-decides it over the whole file — two corpus books are clean for their whole first chapter and reach outside GBK thousands of lines later.
- **A single-byte detection result is a red flag, not an answer.** One malformed byte anywhere disqualifies the correct multi-byte encoding in the detector, and a single-byte encoding then decodes every byte without error — whole-file mojibake that looks like success. Such a result becomes `EncodingConfidence::Low`, and `load_book` returns `LoadOutcome::NeedsEncodingChoice` **without decoding**. Only an explicit override opens the file.
- **`rank_multibyte_candidates` excludes single-byte encodings from the pool entirely**, rather than scoring them low: they produce zero replacement characters on any input and would win every tiebreak.

**`src-tauri/src/book_commands.rs`** holds the thin commands — `scan_library`, `open_book`, `read_book_lines`, `fingerprint_book` — and `BookCache`, a managed state holding **exactly one** decoded book keyed by fingerprint. One engine means one active book, and a decoded novel is tens of megabytes, so an LRU of them would be a memory leak with a politer name. A book is replaced when a different one opens and freed when the app exits, never closed on tab switch; there is no close command (deleted, it had no caller). The untrusted value crossing IPC is the _book name_, pinned by `resolve_book_path` to a single path component; the library root is a folder the user picked in a native dialog and is not otherwise constrained.

The fingerprint is byte size plus FNV-1a over the first 64 KB of raw bytes. The existing content-hash helper is unusable here — it is a 32-bit hash over _decoded_ text, and the fingerprint must exist before the encoding is trusted.

Tests are inline `#[cfg(test)]`, and the corpus is the fixture: the real library at `~/Downloads/_FICTION` (override with `READER_CORPUS_DIR`, opt out with `SKIP_READER_CORPUS_TESTS=1` — a missing corpus fails loudly rather than skipping silently).

## Reader Tab

`src/components/reader/` — the bookshelf model. The library is a destination; opening a book replaces the shelf; Back is pure navigation and leaves the book decoded, so returning is instant.

`ReaderTab.tsx` owns the view state and the library path (`config.reader.libraryPath`, `null` meaning "let Rust resolve the default"). `Bookshelf.tsx` lists the folder; `BookReader.tsx` is the virtualized reading panel; `EncodingPrompt.tsx` replaces the text — not a banner over it — when `status: 'needsEncoding'` comes back, and when the reader asks to reopen a book that did open with a different encoding (the palette's "Reopen with a different encoding…"; `EncodingChoiceTrigger` says which). A reopen decodes the same bytes again, so the fingerprint and the record's answers carry over, while the chapter outline is dropped and elected again over the new text (`refreshBookRecord`).

**One `BookReader` instance per open book.** `ReaderTab` keys it by fingerprint, so a switch from the palette remounts it exactly as Back and a shelf click do, and nothing one book left behind — measured row heights, the scroll offset, a cache keyed by line range — reaches the next. The hooks under it treat `fingerprint` as fixed and have no book-change branch; state that must outlive a book lives in `ReaderTab` (ADR-050).

**`BookLinesStore`** (`src/utils/reader/BookLinesStore.ts`; `useBookLines(store)` is its `useSyncExternalStore` adapter; `BookOpening` makes one per open and fetches its opening pages before the Reader mounts) is the windowed line cache: 500-line pages fetched around the viewport, dropped once more than `PAGE_KEEP_RADIUS` pages away, so memory tracks the window rather than the distance read — a page that lands after the reader has left its reach is dropped too, without a notification, and every result after `close()` is dropped. Its `error` is the oldest failed page still inside the window: another page landing does not clear it, only that page landing on a retry or the reader scrolling out of its reach. Eviction does not bump `linesVersion`. A page `fetchPages` fetched is pinned, kept outside the window until a `requestRange` covers it (src/utils/reader/CLAUDE.md). `getLine` returns `undefined` for a line whose page is still in flight — distinct from `''`, which is a real blank line. Line numbers are the file's own, blanks included, because reading position is a raw file line number (see "Book Records" below).

Virtualization is `@tanstack/react-virtual` (ADR-042), not the in-repo `useVirtualScrollRange` — see that ADR for why the existing hook could not be extended.

**Last book and launch resume.** `config.reader.lastBook` is the fingerprint of the book opened most recently; `config.reader.resumeOnLaunch` is true while a book is on screen. Opening a book sets both; Back (and a book waiting on an encoding choice) clears only `resumeOnLaunch`. Quitting clears nothing — the close handler in `App.jsx` flushes the position and destroys the window, with no Back — so the next launch reopens `lastBook` once the first scan lands, and a reader who went Back first lands on the shelf. Either way the shelf's "Continue reading" card offers `lastBook` (`findLastBook`, `src/utils/reader/LastBook.ts`, matching by fingerprint, so a renamed file is still found; never after a `recordsUnknown` scan). Both writes are best-effort: a failed one costs the next launch's resume, never the open.

### Book opening

The way from choosing a book to its text on screen. The reader's latest action wins: a newer open, Back, asking for another encoding or an Omissions reload replaces the opening in progress, and an opening it replaces never reaches the screen. The launch resume is the exception: it gives way to anything the reader has already done.

A **full open** decodes the book. A **reopen** is the same book again while Rust still holds its decode, so it only re-reads the record; a switch dropped partway can leave another book there, and then the next open is a full one, in the encoding the book was first opened with. Owned by `src/utils/reader/BookOpening.ts`; `ReaderTab` decides the screen from each outcome (ADR-118).

### Book Records

Persisted per-book state — reading position, dictionary binding, elected outline pattern and its manual override — lives in `books.json`, a 4th `BlobKind` alongside config/appearance/transform-rules (`src-tauri/src/dictionary_commands.rs`). Reconciliation (deciding what changed, what moved, what to write) is entirely TS-side; Rust's only addition is `fingerprint_book`, a thin command that reads a file's size plus its first 64 KB — never the whole book — so identity checks stay cheap even over a large library.

**Each record holds the reader's answers and observations.** The **reader's answers** (`position`, `manualChapterPattern`, `binding`) can't be regenerated, so no refresh ever writes them. **Observations** (`title`, `lastKnownPath`, `sizeBytes`, `modifiedMs`, `available` from the scan; `lineCount`, `encodingLabel` from an open; `chapterOutline` from election) are overwritten whenever their source sees the book again, and kept otherwise — except that an open reporting a different `encodingLabel` drops `chapterOutline`, since election read the text as decoded before. The map is keyed by `fingerprint`, not path, so a rename or move survives. **`src/utils/reader/BookRecord.ts`** holds the rule: `READER_ANSWER_FIELDS`, `emptyBookRecord` (the one set of defaults) and `refreshBookRecord` (defaults, then the existing record, then the new observations, with the answers re-applied last), which both the open and the scan go through. `BookRecordValidation.ts` repairs a malformed field to its `emptyBookRecord` value rather than dropping the record — for an answer that means "not started", "never answered" or "trust election", a smaller loss than losing the record's existence.

_Avoid_: authoritative/cached (for the two kinds of field; `chapterOutline` is neither regenerated by a scan nor the reader's answer — it is an observation only election makes).

**`src/utils/reader/ReconcileLibrary.ts`** runs after every `scan_library`, as one **reconciliation plan**. `planReconciliation(records, scanBooks)` decides once, from the unlocked read, which files are unchanged — a scanned file's `(sizeBytes, modifiedMs)` matching an `available` record at that same path — remembering each one's fingerprint; that skip is what makes rescanning an unchanged library free. The rest (`needFingerprint`) get fingerprinted, then the plan's `resolve(freshRecords, fingerprints)` runs as a `transformRecords` against a re-read — finding trusted files' records by fingerprint, never re-deciding "unchanged", so a concurrent position save survives. It relinks an existing record to its new path (a move/rename — `position` carries over untouched) or creates a fresh one (`position: null`). A previously-`available` record matched by nothing this scan flips to `available: false` and stays in the map, so a later rescan that finds its fingerprint elsewhere re-links it silently. A file whose fingerprint failed — or a trusted file whose record vanished between the reads — is off the shelf this pass only: the record at its path stays `available` and is not listed as missing.

**A scan that cannot be reconciled** (the records failed to load or save — see "Unreadable app files") still shows the scan. Every scan comes to one **shelf outcome** (`scanShelf` in `ReconcileLibrary.ts`): `loaded` (each book with its fingerprint, plus the missing list), `recordsUnknown` (the scanned books in the shelf's own order, `byShelfTitle`, with no fingerprint field at all and no missing list, since no record was read), or `scanFailed` (the error). The shelf shows "—" for progress, binding and chapters under `recordsUnknown`, with a notice to rescan. `useLibrary` (`src/hooks/useLibrary.ts`) renders the folder setting from config (`useAppConfig`), never a copy, so the shelf, a book open and the Candidate finder's background read the one saved folder, and it scans when the setting is first known and whenever it changes; Choose folder and Use default only save it. A folder that could not be saved, from either button, leaves the setting and the shelf as they were, with its `folderError` (until 2026-11-26 a failed Use default still switched the shelf, unsaved). That and `ReaderTab`'s `openError` are shown above the shelf without replacing it.

**`src/utils/reader/BookRecordsBackend.ts`** owns `books.json`'s read-modify-write: `transformRecords(fn)` is the only write — queued behind every write before it (the books App File's `transform`; see "App file"), handed the freshest records, saving what `fn` returns unless it returned them unchanged — so a scan's reconciliation write and a debounced position flush (see "Reading Anchor" below) can never race and drop one side's changes. The lock and the save live inside the App File, so no caller can save out of order; a read that must see queued writes uses `readSettledRecords()`, and `loadBookRecords()` is the unqueued snapshot. Its in-memory cache is observable (`bookRecordsFile`, read through `useAppFile`: `useBookRecords`, the finder's dismissals; the index prune, `pruneBookIndex`, reads its `state()`): the shelf reads each book's progress off it live rather than from a copy taken at scan time, so Back from reading shows where the reader got to without a rescan.

### Omission

A piece of text the reader told one book to hide: a source site's branding injected into the novel (`@黄色小说/class12/1.html` 434 times in 焚尽八荒, alone on a line, at a line's end and inside a word). One exact, case-sensitive string; a book's Omissions are one of the reader's answers on its record (`omissions`), set from the Reader palette's "Omitted text…" (`OmissionsDialog.tsx`, one per line, seeded with the palette's source text).

Hidden as the book's lines enter the frontend (`BookLinesStore`, through `compileOmissions` in `src/utils/reader/Omissions.ts`), so the Original, Character-only and Translation panels read the same text and highlighting needs no mapping. The file is never changed and line numbers stay the file's own: a line that held only omitted text and whitespace reads as a blank line, it is not removed. A changed list remounts the reader (`ReaderTab`'s `changeOmissions`): the cached translations are keyed by line range, which must stay a pure function of the text. What Rust reads from the file itself (the Candidate finder, its context lines, chapter election) still sees omitted text.

_Avoid_: filter (taken by the dictionary and rule filters), scrub, junk.

### Reading Anchor

Where the reader is in the book: the topmost line touching the viewport, plus how far scrolled into it (a 0..1 fraction). It is the one answer to "where is the reader", and everything else follows from it: the persisted reading position is the anchor written to disk, the line shown in the chapter strip is the anchor's line, and the translation window is centred on it. A jump, a restore on open, a re-anchor after a dictionary reload and a relayout after an Appearance change all set the anchor or restore it. None of them keeps its own copy.

Two rules belong to the term itself:

- **A jump's settling is not a move.** When the Reader jumps to a line, rows the virtualizer had only estimated get measured, and the scroll event that follows would walk the anchor backward. The anchor is the line jumped to, and that is also what gets persisted.
- **Row heights that change while the Reader is hidden are fixed on return.** Appearance is its own tab, and a reload can come from the Translator. Either one changes row heights while the Reader is not visible and so cannot be measured. The anchor captured before the change is re-applied when the Reader becomes visible again.

_Avoid_: scroll position (that means pixels, and a pixel offset is never persisted), current line (only half the anchor).

**`src/utils/reader/ReadingAnchor.ts`** holds all of it, with no React. Time, animation frames and storage are passed in, so its tests drive the clock by hand. **`useReadingAnchor`** (`src/hooks/`) adapts it to React: it forwards the book, tab, engine-version and Appearance signals, plus the reader's pointer and keys on `window` and a wheel over the panels (`onWheel`, on `BookReader`'s `readerBody`); these hand a re-anchor back. Its interface is `{ anchorLine, viewportLines, readLine(), onScroll, onWheel, scrollToLine }`.

The anchor is measured in the master panel's scroll handler (`onScroll`), from the virtualizer's own measurements. There is no IntersectionObserver, although the Reader spec (#21) proposed one: the handler already runs on every scroll and reads the same geometry. Restoring is `ReadingAnchor`'s own frame loop, not `ScrollPositionRecovery`, because that helper writes pixel `scrollTop` values and the anchor is a line plus a fraction that only the virtualizer can turn into pixels.

How the position is kept:

- **Writing.** Writes to `books.json` are debounced by 1.5s. A pending write is flushed when the Reader tab loses `isActive`, when the book closes, and on app exit. App exit reaches it through the one-slot `PendingPositionFlush.ts` registry, from `App.jsx`'s `onCloseRequested`.
- **Restoring on open.** `scrollToIndex` runs on the next frame, retrying each frame while the panel has no layout yet. Once the row is measured, `scrollTop` is nudged by the stored fraction. Then the restored position is held like a reload's anchor (below) until the first fill settles, because the rows above it are still estimates that measure taller as they render (#72).
- **Holding.** While the restore is pending or a re-anchor runs, a scroll is measured but not saved: the anchor is the one being held. The reader's own input ends the hold.
- **Dictionary reload.** The anchor is re-applied every frame until the refill has been quiet for 250ms. A 1.5s grace period covers a refill that has not started yet, and there is a hard ceiling of 15s. The reader's own input ends it at once.
- **Appearance change.** Every panel's measurement cache is dropped, and the anchor is restored once on the next frame.
- **While the Reader is hidden.** Both of the last two wait until the Reader is shown again. If both happened, the panels are measured first and the reload loop does the restoring.

### Reader Panels

The Reader shows the same lines three times, side by side: the Vietnamese translation, the Chinese original, and the character-only gloss. Each is at its own natural height, because a line wraps differently in each language. The translation panel is the **scroll master**, and the other two are **followers**. Followers are aligned to the master by line index plus a sub-line fraction, never by pixel ratio: a pixel ratio compounds three panels' height estimates, which are mostly guesses at 75,000 lines. Followers never drive. A wheel over one scrolls the master, and a follower that moves by itself is pulled back.

A **panel row** is one line as one panel renders it. A Vietnamese row whose translation hasn't landed yet shows its Chinese, dimmed and not clickable, at nearly its final height, so it barely moves when the Vietnamese arrives. A **blank line** (`isBlankLine` in `PanelRows.ts`: whitespace-only, and _not_ `undefined` — an unfetched line keeps its full estimated height) collapses to nothing in all three panels, and the panels' row-height estimate asks the same function, so a row's collapse and its estimate cannot disagree. `useWindowedTranslation` hands out the rows (`getRow`) along with one `contentVersion` that changes whenever any row's content does. What every row shows is decided in one pure module, `src/utils/reader/PanelRows.ts`: `projectPanelRows(entries)` folds the landed chunks into a frozen snapshot whenever a chunk lands or leaves, and `rowAt(snapshot, panel, index, line, isBlank)` answers one row from it plus the line as it stands now. Its rules — stand-in Chinese without runs, a gloss not yet landed left out rather than blank, the original panel pending only on its own page and filling back in what no run covers — are table-tested there. A line split across chunks, only some of them landed, shows the landed Vietnamese with the rest of its Chinese in place, dimmed (`isPending` runs), so the reader can see what is still untranslated.

**The chunk line fold** (`src/utils/reader/ChunkLineFold.ts`) is the one rule that turns translated chunks back into file lines: `chunkLineRanges` divides a chunk's text between its lines (surplus engine newlines fold into the last line, missing ones leave empty ranges), and `orderChunksByLine` puts a line split across chunks back in book order. `assembleTranslatedLines` (plain line strings) and `linePieces` (the landed pieces per line) are built on it, and `LineSegments.ts` cuts its runs from the same `chunkLineRanges`, so a row's runs equal its plain text. `ChunkLineFold.test.ts` asserts that over 200 seeded random chunk sets, including split lines and out-of-order arrival. Window planning stays in `TranslationWindow.ts`. The Chinese-panel segment builder is deliberately outside the fold: its offsets come from `chunk.startChar`, not from what earlier chunks contributed. Both memos (`chunkLinePieces`' `WeakMap`, `LineSegments.ts`' `sliceChunkCached`) are unchanged.

**Highlighting is click-only.** Clicking a run lights that unit in all three panels (`useReaderHighlight`), and clicking it again clears it; each run also carries a native `title` tooltip. There is no hover highlighting, on purpose: lighting a unit on mouse move would re-render all three virtualized panels on every move, undoing the per-row memoization the panels depend on.

_Avoid_: left/right panel (the layout is not the role), source panel (ambiguous between the original and the gloss).

**`src/hooks/useReaderPanels.ts`** owns the set: the three virtualizers and their width estimates, the one-way sync (`usePanelSync`), re-alignment when a row's measurement changes, wheel forwarding, paging, and fetching the book's pages around what the master is about to paint (`requestRange`, 600 lines of slack each way). It returns `{ master, followers, panels, pageBy, isBlankAt }`, and `BookReader` spreads each entry of `panels` into a `<ReaderPanel>`.

### Window Filler

Translates the region the reader is in, on demand, as the anchor moves. `WindowFiller` in `src/utils/reader/WindowFiller.ts`, a plain class built once per book instance with the Reader's two engine calls (`translateChunk` and `translateGloss`, each passed `PACED` so it holds a 20 ms frame budget at its turn on **EngineAccess**, src/utils/reader/CLAUDE.md); `useWindowedTranslation` is its React adapter (one effect calls `update`, `useSyncExternalStore` reads it, unmount calls `dispose`) and keeps only the row getters and `contentVersion`.

`update(inputs)` re-plans: it marks the cache stale on a new `dictionaryVersion` (even while disabled), prunes to the keep band, plans the fetch band nearest the anchor first (`TranslationWindow.ts`), and runs `fillPlan` (`WindowedTranslationFill.ts`) over the missing chunks, re-projecting rows (`PanelRows.ts`) as each lands. It owns the chunk cache from its construction on (a reopen hands it one already warmed with the opening chunks, `warmOpeningChunks` in `ReaderWarmUp.ts`, src/utils/reader/CLAUDE.md), the rows snapshot (`{rows, version, isTranslating}`) and the two staleness counters — `generation` (every plan; `isStale`) and `lifetime` (dispose only; `isAbandoned`), which must stay separate (`src/utils/reader/CLAUDE.md`). An update that cannot plan (disabled — the Reader hidden or the engine down — or no geometry yet) still counts as a plan, so a running fill starts no further chunk. `isTranslating` clears in three places, all inside it: an update that cannot plan, a plan that finds nothing missing, and the end of the newest plan's fill.

**Settled** (`isSettled`, with `settles` counting each time it turns true): the lines on screen are fetched and translated, and no chunk is queued or running, from the newest plan or an older one still finishing its chunk. It is what background work waits for, where `!isTranslating` is not enough: `isTranslating` is also false before the first plan, while disabled, while the lines on screen are still unfetched (a plan that could plan nothing), and while an older plan's chunk is still on the engine. On an open it flipped false 2–4 times in the first ≈100 ms (#82).

**The native engine has a filler of its own**, `NativeWindowFiller` (#165). It keeps lines, not chunks, and fills all three panels with one call per plan: the lines on screen lead the request. Answered lines wait and land once per frame, whichever calls they are from: those on screen first, half a screen at a time, then all the rest (#180). A landing waits up to three frames for one that is not more than 8 ms old (`LANDING_BUDGET_MS`, `FramePacing.ts`). `useWindowedTranslation` holds both fillers and asks only the one the setting names; a row that one has not filled yet shows the other's. `src/utils/reader/NativeLines.ts` reads the answer into rows, and names an **entry** by its file line and the Chinese it covers, which is what a click lights in all three panels.

Not shared with `useOutlineTranslations` (ADR-043). Tested without React in `WindowFiller.test.ts` and `NativeWindowFiller.test.ts`.

### Reader Commands

Everything the reader can ask the Reader to do: step a chapter, open the outline, page, reload or bind dictionaries, add an entry, switch books. Each is **one action**, named by the hotkey dispatch table's own action type (`previousChapter`, `quickAddCharacter`, …), and reachable by up to three **routes**: a palette row, a hotkey, or a button. Every route runs the same function, so a palette row and the key its hint advertises cannot do different things.

Every route the Reader offers, it owns: its action record is passed straight to `useHotkeyHandler` as its `handlers` map (keyed by the same action types), under `ownTab: 'reader'`. Its Add actions are `useDictionaryModals`' `handlers`, spread into the record unchanged.

The palette also has **rows of its own**, which are not actions: switching to another book, and reopening the open book with a different encoding. They have no key, and an action id is a hotkey action type, so these rows carry no action id and run their own function. They are the palette's Books group. What they need comes from the shelf as one record, `ShelfNavigation` (`books`, `switchBook`, `reopenWithEncoding`, in `PaletteCommands.ts`): `ReaderTab` builds it and `BookReader` hands it to `useReaderCommands` without reading it. Until then it travelled as three separate `BookReader` props that `BookReader` never read.

An Add action takes the text to pre-fill, and both routes get it from `resolveQuickAddSource` (see "Selection mapping"). Which actions take it is one table fact, `SOURCE_ACTION_LABELS` in `HotkeyDispatchTable.ts` — Cmd-1…7, with Cmd+Shift+N bound to `quickAddProperNoun`, the same action as Cmd-3 — read by the hotkey hook and the palette alike; every other action gets no text by either route. The palette asks when it opens, because typing into the palette's search box clears the page selection; a refusal makes its Add rows toast instead of opening. A hotkey asks when pressed.

**`src/hooks/useReaderCommands.ts`** holds the action record, the Add dialog, the palette, and the fiction Adds filed under the book's binding. **`src/utils/reader/PaletteCommands.ts`** is the palette's row table (label, shortcut hint, group, search keywords, action id), and **`ReaderActions.ts`** names the actions.

_Avoid_: command (for one row; that is a palette row), shortcut (for the action; a shortcut is one route to it).

### Chapters

What the Reader knows about a book's chapter structure. The **outline** is the list of chapter headers: the lines that match the book's elected pattern, or the pattern the reader chose instead (the **override**). A matching line of over 40 characters is prose that mentions a chapter, not a header; election still counts it, so the shelf's chapter count can be slightly above the outline's length. The **current chapter** is the last header at or before the reading anchor, so reading before the first header means no current chapter. **Stepping** follows a media player's previous-track rule: back from inside a chapter returns to that chapter's start, and back from its start goes to the one before. Chapter **titles** translate in the background in batches of about 200 characters, nearest the current chapter first, and only once the Window Filler has **settled**: a batch is checked again when its turn comes on `EngineAccess`, and one whose turn comes while the filler is busy does not run, but waits for the next settle (`OutlineGate`, `EngineTurnDeclinedError`). So the current chapter's title may stay Chinese until an open settles. A title translated against older dictionaries keeps showing until its replacement lands.

**`src/hooks/useChapters.ts`** holds all of it behind one interface (`headers`, `current`, `canStep`/`step`, `displayTitle`, `override`), for the chapter strip, the outline panel and the binding dialog. Inside it, `useChapterOutline` runs election and applies the override, `useOutlineTranslations` translates the titles, and `ChapterNavigation.ts` finds the current chapter and a step's target.

_Avoid_: section, part (for a chapter; a volume pattern is still a chapter pattern here), TOC (for the outline).

### Reader Engine Calls

The Reader's four calls on the shared engine: a chunk of book text, its character-only gloss, a batch of chapter titles, and the character-only gloss of one string for the Candidate finder. Each is one call as the Reader owner of **EngineAccess** (below), so none of them is ever in flight beside another Reader call or a Translator call. None carries `onPreempt`: a Reader call is one chunk long, so the Translator waits for it. A chunk or gloss call from the **Window Filler** is paced (`PACED`): at its turn it waits up to three frames, holding the turn, while the current frame is more than 20 ms old.

**`src/utils/reader/ReaderEngine.ts`**'s `createReaderEngine(access)` maps each need to an engine method and shapes the result; it holds no queue. `useReaderEngine` builds it once in `ReaderTab`, which never unmounts, and hands it to each `BookReader` as its `engine` prop. It is the only producer of the `EngineCall<T>` brand that the fill hooks require. Its `native` holds the same needs on the native engine, all over one call, `translateWithIndex`. They take no turn: that engine keeps no state between calls and runs off the page's thread. `BookReader` picks one set or the other by the setting.

## EngineAccess

Who may call the translation engine, in what order, for both translating tabs. `translateWithSegments` resets engine-wide segment state on entry, so two calls in flight at once corrupt each other. One FIFO chain serves both tabs, and on top of it **ownership follows the visible tab**:

- **A hidden tab's call is refused** (`EngineAccessRefusedError`) at the moment of the call. A call already queued runs even if the tab switches before its turn: it is short, and dropping it would only log a skipped chunk. The Reader's `isEnabled` gate stays the normal path, so a refusal means a new caller forgot it.
- **A call from the visible tab preempts the other tab's preemptible calls.** A call is preemptible when its caller passes `onPreempt` (the Translator's document run passes one that cancels its `translationRunner`; a Reader chunk and the Translator's character-only call do not). The visible tab's call starts only once the engine has actually stopped, because the queue waits for the preempted call to settle. A call still waiting when it is preempted is skipped (`EngineAccessPreemptedError`). A call without `onPreempt` is drained, never cancelled.
- **A preempted Translator run keeps its partial output**, toasts "Translation paused", and is not restarted: the reader translates again. `useDeferredRetranslate` is unrelated to preemption: it still redoes the Translator's input lazily after a Reader-triggered dictionary reload, because re-translating a hidden document is cost, not only contention.
- A rejected call never blocks the calls behind it. The engine is read when a call's turn comes, not when it is queued.
- **Replacing the engine takes a turn too** (`replace`, ADR-085 addendum): every rebuild waits for the call in flight, preempts the preemptible ones, and holds the queue until the replacement is initialized, so no call runs on a destroyed or half-built engine. A result from the outgoing engine is still stale (`engineVersion`), and the caller's to discard.

**`src/utils/EngineAccess.ts`**'s `createEngineAccess({getEngine, getVisibleTab})`; `useTranslatorEngine` builds one beside `engineRef`, and `EngineProvider` exposes it as `useEngine().engineAccess`. `VisibleTabProvider` sits above `EngineProvider` for that reason. `engineRef` stays for readiness, reload and init, but a translate call never goes through it: `src/__tests__/EngineAccess.guard.test.js` scans production code for a call outside the allowed callers (`ReaderEngine.ts`, `Translator.jsx` and the Add form's `useFullTranslationPreview.ts`). Pinned by `EngineAccess.test.ts` (one call at a time, refusal, preemption, drain, the swap's turn) and ADR-085.

### Dictionary Binding

Which fiction dictionary a book uses, kept on the book's record and keyed by fingerprint so renaming or moving the file preserves it.

**`binding: null` means never answered; `{ fictionDictionary: null }` means the answered "no fiction dictionary".** They are different values on purpose: collapsing them into one nullable string loses the answered-none case, and the offer then comes back on every open forever.

**`src/utils/reader/FictionDictionarySuggestion.ts`** derives a suggestion from the file name — strip the extension and the Chinese title, fold Vietnamese diacritics, run the words together (`Tạp đồ 卡徒.txt` → `properNouns-f_TapDo`). Measured against the real library it lands on the right existing dictionary for 15 of 23 books; the rest are deliberate hand-shortenings (a franchise name for a fan work, a dropped trailing "truyện", a spin-off sharing its parent's set) that no rule recovers. `FictionDictionarySuggestion.test.ts` uses the real corpus as its fixture for exactly that reason — a synthetic one would let a regression pass. So the suggestion is pre-filled and then gets out of the way: picking a different existing dictionary is one dropdown away, not behind a mode switch.

**`src/utils/reader/BindingActivation.ts`** is the authority rule as arithmetic. `activeProperNounsForBinding` keeps every non-fiction entry and **replaces** the fiction slice with exactly the bound dictionary (or nothing) — replacing, not adding, because a list left over from the previous book would otherwise translate this book's proper nouns against another novel's names. `quickAddTargetForBinding` points the default quick-add dictionary at the binding, and clears a default only when it pointed at some fiction dictionary that is now inactive. `bindingConfigChange(current, { activate?, binding? })` is the one diff of those two config fields — what an answer writes, and what a tier move writes (`activate` adds the promoted generic, `binding` applies only when a book is open) — reporting `activeChanged` (the engine's set changed) apart from `changed` (anything to save), both measured against `current`. `dictionaryInUse(binding, missing)` is the rule "the recorded answer, unless its dictionary is missing", once.

**ConfigurationBindingView** is what the Configuration screen shows and locks while a book is open: `configurationBindingView(config, openBook)` in `BindingActivation.ts`, a pure function the screen's hook calls in a `useMemo`. It returns the effective active list, the effective default, `isDefaultLocked` and `isRowLocked(id)`. The checkbox's disabled state and the toggle's refusal both call `isRowLocked`, so they cannot disagree. **The two locks differ on purpose**: a fiction row is locked while any book is open, bound or not (an unbound book's answer is "no fiction dictionary", so its rows are not where to add one), but the default is locked only for a book bound to fiction (Cmd-5 then follows the book; an unbound book leaves a generic default in force, which stays editable). A `bound` that does not name a fiction dictionary reads as none, as in `quickAddViewForBinding`, which it builds on. Every Add decides over the store's `loadQuickAddView` instead; this is the same arithmetic for the screens that render from config through `useAppConfig` (the Dictionary tab's selector calls `quickAddViewForBinding` directly, needing no locks). A toggle's new list is still computed under the config lock by `activeProperNounsAfterToggle` (ADR-059); the view only decides whether to refuse it. Pinned by `BindingActivation.test.ts`, with `useDictionaryConfigManagement.binding.test.tsx` as the wiring test.

**`src/components/BookBindingStore.ts`** owns the open book's binding for the whole app: a plain module like the Dictionary Store, made by `createBookBindingStore(deps)`, with one queue for every operation and one immutable snapshot (`openBook`, `binding`, `missingFictionDictionary`, `isApplying`, `error`, `applyError`). Its `deps` are the book records, the dictionary list (read only for the open-time existence check), the pair create and rename, the Dictionary Store's `onRename` (subscribed from `attach()`, which the adapter calls in a mount effect and undoes with `detach()`), and the engine's `reinitializeEngine` with the Dictionary Store's `getDictionaries`, taken with their real contracts: the store's own `rebuildEngine` reads the map at call time, passes the `activeProperNouns` its config write just stored (no forced re-read, #128) and turns an `ok: false` outcome into the rejection its failure paths catch; config it reaches through `appConfig` directly, so its tests (`BookBindingStore.test.ts`, no React) run over `installFakeConfigDisk()`. **`src/components/BookBindingContext.tsx`** is the adapter, mounted above `TabbedInterface` (inside `EngineProvider`, since applying a binding reinitializes the engine): consumers subscribe through it to the fields they read (`useBookBindingSelector`, `useSyncExternalStore` over the store with a selector), take the operations from one stable object (`useBookBindingActions`), and read what is React's, the dialog's open flag and the fiction list, from `useBookBindingUi`; the provider itself subscribes to nothing (ADR-117). The store is made once, and what it needs from other contexts (`reinitializeEngine`, `loadDictionary`, `applyRename`, the Dictionary Store's `getDictionaries`) reaches it through a latest-value ref, so a changed identity is picked up at the next call. `bind` and `createAndBind` resolve `true` once an answer landed, and the adapter closes the dialog on that and leaves it open to show a failure; they resolve `false` when the reader left the book meanwhile, so a late answer never closes another book's dialog. It sits flat in `src/components/` rather than in `reader/` for the same reason `EngineContext` does: every tab consumes it, so filing it under one tab would have the other two importing into that tab's folder. Applying is one serialized operation — write `activeProperNouns` + `defaultQuickAddDictionary`, then `reinitializeEngine(..., { activeProperNouns })` — and is skipped entirely when the computed list already matches, so reopening the book already open costs nothing. An unbound book applies `null` **without persisting one**: it reads immediately with no fiction dictionary, and the offer stays on screen. The same apply writes the book's **dictionary set** (below) into the rest of the list.

**The recorded answer and the dictionary in use can differ.** `binding` is what the book's record says; `boundFictionDictionary` (`selectBoundFictionDictionary`) is the fiction dictionary actually applied. They part when the bound dictionary no longer exists on disk (renamed in Finder, lost to a reset or import): on open, the bound id is checked against a fresh `listProperNounsDictionaryIds()` — not the Dictionary Store's list, which may not have loaded on the first open after launch — and a missing one is applied as "none" and named in `missingFictionDictionary`. The record is left alone, as every reader's answer is; the binding banner says the dictionary is missing until the reader answers again. Anything that files or reads "this book's names" (every Add's quick-add view, the Configuration tab's fiction rows) reads the dictionary in use, never `binding`.

**An answer belongs to the book it was given for; everything else an operation reports belongs to one opening of it.** Each announce is an opening. `bind` and `createAndBind` take the book as the reader answers, not at their turn on the queue. If the reader has left by the time the answer lands, it is saved into that book's record and nothing else changes: no config write, no rebuild, nothing on screen, and a failure is only logged. An open left before its apply starts writing config is skipped; one that has started finishes, so config and the engine never disagree (2026-12-11; before, a create that outlived its book put its dictionary in use for the next one).

**An open applies its book's record as it is when the apply's turn comes, not as it was announced.** The announced answers show at once, and stand only when the record cannot be read or is missing. An operation ahead on the queue may have rewritten the record since the announce: an answer given in an earlier opening of the book, a rename, a tier move, a move's "keep them". Applying the announced set instead left the dictionary out, and the next change saved that older set over the record (found and fixed 2026-12-11). So a new operation that writes book records awaits its write on this queue and needs nothing else.

**A rename or a tier move runs on the binding queue, and carries the new id to every Dictionary id holder** (see that entry): Rust moves the files and rewrites `config.json`, memory follows through the Dictionary Store's `onRename`, and `carryDictionaryId` rewrites the book records, the marks and the presets. So the Configuration tab creates and renames every dictionary through `createDictionary`/`renameDictionary` rather than calling Rust itself: a rename has Rust rewrite `activeProperNouns` and a create has TS rewrite it, so each runs on the binding queue behind any apply in flight (ADR-062). Every rename has book records to update: a fiction dictionary is named by bindings, any other by dictionary sets. `fictionDictionaries` is the Dictionary Store's list filtered to fiction ids, derived in `BookBindingContext`; the tab's own rows are the same list. Rename runs in the apply queue: Rust rename, then the pair reloaded under its new name with the open book's `binding` moved in that same turn (through `onRename`, from the store's `attach`), then the saved holders — no engine rebuild, since config already names the new id and the data is unchanged. Until 2026-12-12 the binding moved only after the saved holders were written, so for three file writes the active view named a dictionary already gone from memory. A saved holder that could not be written is reported (`filesMoved: true, success: false`), not rolled back; the open-time check catches every record left behind. Only a failed book-record write makes the open book's dictionary missing, and it puts the binding back on the old id the record still names: a mark or a preset says nothing about the book (until 2026-12-11 a promotion read any failure as that one).

**Promote and demote are a rename across tiers.** Right-clicking a Fiction or Generic row in the Configuration tab offers `moveDictionaryTier` (`BookBindingContext`): `properNouns-f_X` ⇄ `properNouns-_X`, patterns half included, through the same Rust rename. A book binds only to fiction, so promoting answers "none" for every book bound to it (`unbindDictionary`) and adds the generic to each one's dictionary set, so those books keep its names; it is also activated in config, which the open book's set then saves. Other books get it only when the reader turns it on in each. Demoting takes the dictionary out of every book's set (`dropFromDictionarySets`) and every preset, since only a binding may name fiction, and leaves the fiction slice to the open book's binding. Either way the engine is rebuilt when the dictionary is in use, since priority follows tier (`priorityOf`); the rebuild reads `getDictionaries()`, the store's current map, because the rename has landed there before React re-renders. **A plain rename never changes tier.** The tier is part of the typed name (`f_`, `_`, none), so `BookBindingStore.renameDictionary` refuses a rename whose `tierOf` differs before anything moves; until 2026-10-12 typing `f_X` → `_X` in the rename field promoted a dictionary with its books still bound and no rebuild. Rust's rename stays permissive on purpose: `moveDictionaryTier` uses the same command (calling the pair rename directly, not the store method), so a guard there would need a flag to tell the two apart (architecture review 2026-10-12, candidate #1).

_Avoid_: bound dictionary (for what is applied — say the dictionary in use; "bound" is the recorded answer, which can name a dictionary that no longer exists).

**While a book is open, the Configuration tab's fiction checkboxes are a read-only reflection of the binding; generic and theme dictionaries stay fully editable there, and each change to them is saved into the book** (see **Book dictionary set**; the tab says "Saved for" the book above its rows). `useDictionaryConfigManagement` derives what it renders through `activeProperNounsForBinding` rather than from its own mount-time config read, and a generic toggle is computed from that same derived list — a toggle computed from the stale raw list would write the previous book's fiction dictionary back to disk, which the engine's next reinitialization would then load.

**The default Cmd-5 dictionary is the book's while a book bound to fiction is open, and cannot be set then.** `quickAddViewForBinding` points every Add at the bound dictionary, so `useDictionaryConfigManagement` shows that as `defaultQuickAddDictionary` (through `quickAddViewForBinding`, not the saved key), disables the bookmark buttons (`isDefaultLockedByBook`) and refuses `handleSetDefaultQuickAdd`. A write would change nothing now and the next fiction bind overwrites it. A book with no binding leaves a generic default in force, so it stays editable; so does everything once the book closes (2026-10-07, architecture review round 15, candidate #3).

**Closing a book gives up its authority, and nothing else.** `BookOpening` calls `announceClosedBook()` whenever the Reader stops showing a book — Back to the shelf, or a newly picked book waiting on an encoding choice — and `isBookOpen` goes false: the Configuration tab's fiction rows unlock, and every Add's view is config as loaded again. Closing writes no config and rebuilds nothing, so the last book's dictionaries stay active until the Configuration tab or another book changes them; it also stops saving into the closed book, so a change made with no book open is config's alone. Resetting the fiction slice to none on close was considered and rejected: it would rebuild the engine on every Back, and leftover config does no harm once no book claims it. Reopening a book calls `announceOpenBook` again, whose apply is a no-op when the list already matches.

**What the dialog opens on is `initialBindingDraft`** (`FictionDictionarySuggestion.ts`): the book's answer if it has one, else the suggestion — an existing dictionary when one has that name, a pre-filled create when none does, none when nothing could be derived. The answer "none" opens on none with the suggestion waiting behind it. A recorded dictionary that no longer exists (`missingDictionary`) is no answer: it opens as if the book had never answered.

The offer itself is a dismissible banner (`BindingBanner.tsx`), never a modal, and dismissal is session-local: it is not an answer, so nothing is written. **`src/components/reader/ReaderBinding.tsx`** is the reading view's binding UI, as three pieces that each read the provider themselves: `BindingButton` in the header, `BindingNotices` (the banner and a failed apply) and `BookBindingDialog`. `BookReader` places them and passes only the book's title, file name and chapter override. **`src/hooks/useBindingOffer.ts`** is the stateless derivation they share — the suggestion, whether to offer (`shouldOffer`), and the binding button's label — while `BookBindingContext` stays about persisting and applying an answer app-wide. Dismissal is `BindingNotices`' own state, lasting as long as the reading view, so Back and reopen offer again. Applying may fail and reading carries on, so the engine can still hold the previous book's fiction dictionary: the context's `applyError` (set only by a failed config write or engine rebuild, never by a refused name or a failed save) shows in `BindingNotices`, under the banner, whenever the dialog is closed, with a way back into it. `BindingDialog.tsx` carries all four answers plus the chapter-outline election table, since it is the one moment the reader is already looking at this book's metadata. Creating a new pair reuses `create_fiction_dictionary_pair` (ADR-027) — no new backend work for create or rename.

### Book dictionary set

The non-fiction proper-nouns dictionaries a book reads with — root, custom, generic and theme — plus the Cmd-5 default when it is one of them: `dictionarySet` on the book's record (`BookDictionarySet` in `ReaderTypes.ts`), a reader's answer like the binding. Decided 2026-11-29 (grilling, not an ADR); before, these were one global choice the Configuration tab owned for every book.

- **Applied on open, with the binding.** `announceOpenBook(book, binding, dictionarySet)` replaces the whole non-fiction part of `activeProperNouns` with the set (`activeProperNounsForBinding` with a set), then appends the bound fiction dictionary; the default becomes the bound dictionary, else the set's. A record with `dictionarySet: null` (every book until the reader changes something, existing books included: no migration) reads with `DEFAULT_DICTIONARY_SET`, `properNouns` only and no default. A dictionary in the set that no longer exists is skipped (`existingDictionarySet`, against the same disk listing as the binding's check) without a notice, and the record is left as it is.
- **Saved as it changes, not on close.** Once the open book's answers are applied, `BookBindingStore` subscribes to config, and every change to the non-fiction list or a non-fiction default is written into the book (`dictionarySetFromConfig` → `setBookDictionarySet`): a toggle, a preset, a create, a rename, a tier move, a Rust config write, with no writer having to know about books. Saving on close alone would lose a change on quit (no Back runs) or a crash. A fiction default is the binding's, so the set keeps its own then. The subscription starts only after a successful apply and ends on close or the next announce: before that, or after a failed apply, config can still hold the previous book's set, and saving it into this one is the leak the binding exists to stop.
- **Changes reach only the open book.** A dictionary activated or created with a book open joins that book's set alone; one activated with no book open joins config, which the next book replaces with its own set. Renames, promotions and demotions are the exceptions, carried into every record (see **Dictionary Binding**), and so is a move's "keep them" (see **Reach**).

### Reach

The books that read a dictionary: every book for `phrases` and root `patterns`; for root `properNouns`, every book whose **Book dictionary set** includes it (a book with none saved does); for a fiction dictionary, the one book bound to it; for a generic or custom one, the books whose set names it. A pair's patterns half has the reach of its proper-nouns half. Never-opened books count; the no-book active list does not, since the next book opened replaces it.

A move's **impact** is the difference between the source's reach and the target's: a book in the source's reach and not the target's **loses** the moved entries, one in the target's and not the source's **gains** them. A change of processing order (a proper noun moved into `phrases`) is not an impact.

Both are pure, over the book records: `dictionaryReach` and `moveImpact` in `src/utils/dictionary/DictionaryReach.ts`. Impact is counted per moved entry, over every dictionary of the family holding it before and after the move, so a book still reading a copy left behind loses nothing, and a target that already held the entry gives its readers nothing new. The workspace shows it as the **impact line** at both commit points ("3 books lose 14 entries · 1 gains 2", `describeImpact`; `ImpactLine.tsx`), which opens to the books one by one, never asks for confirmation, stands out only when a book loses entries and shows nothing when none changes. For a non-fiction target a **"keep them"** tick, on by default and back on for each card and each new target, adds the target (a patterns target's proper-nouns half) to the losing books' sets once the commit lands, except a book that read the moved entries only in a root dictionary (`properNouns`, `patterns`, `phrases`), which nearly every book reads: that book loses them, and with no other losing book no tick is offered (`keepingBooks`; a gather out of root `patterns` once gave a generic dictionary to 53 of 56 books, 2026-11-30): `BookBindingStore.keepReading`, which activates it in config for the open book (rebuilding the engine, and the set saves itself) and writes every other book's record (`addToDictionarySets`); with no book open config is left alone. A fiction target gets no tick, and the line says those books lose the entries. Undo takes back the entries only, and says how many books still read the target.

_Avoid_: bound books (for a dictionary's reach — binding names fiction only).

### Dictionary preset

A named list of non-fiction proper-nouns dictionaries, saved in `config.json` (`dictionaryPresets`) and shown as buttons above the Configuration tab's rows: `src/utils/dictionary/DictionaryPresets.ts`. Clicking one adds its dictionaries to the active list (`activeAfterPreset`) and turns nothing off; with a book open the set saves them like a toggle. Applying copies, so editing a preset later changes no book that used it. "Save active as preset…" stores the active non-fiction dictionaries under a name (unique, non-empty); right-click renames or deletes. A preset never holds fiction (the binding owns it), so a demotion drops the id from every preset and a rename is carried in (`presetsAfterRename`, from `DictionaryIdCarry.ts`). A dictionary that no longer exists is skipped when applied, logged, and left in the preset.

## Tab Order

`src/constants/tabs.ts` owns `TAB_ORDER`, and both the nav bar (`TabbedInterface.tsx`) and the `Option/Alt+digit` shortcuts (`HotkeyDispatchTable.ts`) derive from it by index — so the shortcut for a tab is its position in that array, kept in sync by construction rather than by editing two files. `HotkeyDispatchTable.test.ts` still pins each binding literally: the array is the mechanism, but the specific bindings are in the user's muscle memory and a reordering must fail a test rather than silently follow the array. The Reader is first and took `Option/Alt+1`; the five tabs that predate it each moved down one.

## ChapterOutlineStore

One open book's chapter outline: first-open election (candidates plus the elected pattern), the manual override, and the headers for whichever pattern is in effect. Plain module with `subscribe`/`getSnapshot`; `useChapterOutline` is its `useSyncExternalStore` adapter and only starts it on mount and closes it on unmount. Three orderings live here: the newest headers request wins; election's outcome always lands, and its headers are fetched against the override as it is when election resolves; the override is written to the book record at the moment it is chosen, in call order, not after its headers arrive (before, two quick picks could persist out of order). After `close()` late results are dropped and nothing is written; `open()` is idempotent, so a StrictMode remount only lifts the close. `useLibrary` and `useBookLines` have similar ref-ordered state and were left out of this slice.

Calls `window.electronAPI` and `BookRecordsBackend` directly (one adapter is not a seam, ADR-014); tests stub the global and mock `BookRecordsBackend`, as `ChapterOutlineStore.test.ts` does. Entry point: `src/utils/reader/ChapterOutlineStore.ts`.

## CommitFeedback

What the user is told when a Dictionary Edit does not land. Pure: `describeFreshFailure(result, failMessage)` for a CRUD commit, `describeReplayFailure(action, result)` for undo/redo, `describeOperationError(error, verb)` for a thrown error, each returning a `Feedback` (`{ level, message }`) or `null`, which the caller toasts. Before, `commitOrThrow` and `useDictionaryHistory` each worded the outcomes, and six CRUD methods each carried their own catch.

Two kinds of caller because `refused` means two things. A **fresh plan** (`useDictionaryCRUD`) planned the edit against the dictionaries it commits to, so a refusal is a bug and is an error. A **replayed** edit (undo/redo) may have gone stale, so a refusal is a warning that names the keys. They share the half-applied advice ("could not be fully reverted — reload dictionaries before editing further"), once. Undo and redo with nothing to replay say nothing: the UI gates on `canUndo`/`canRedo`. `ValidationError` carries a `severity` (`'error'` by default; `'warning'` for deleting an entry already gone) so the one catch can toast it at the right level.

Entry point: `src/components/dictionary/CommitFeedback.ts`. Used by `useDictionaryCRUD.ts` and `useDictionaryHistory.ts`.

## Dictionary labels

What a dictionary is called on each screen, from `src/utils/dictionary/DictionaryLabels.ts`. Four names, on purpose, because what stands next to the name differs: `getDictionaryLabel` (short, for a provenance column: `f_X`), `getDictionaryDropdownLabel` (the move dialogs: `Proper Nouns - f_X`, root `Proper Nouns (Base)`, `Patterns - f_X`), `dictionarySelectorLabel` (the Dictionary tab's selector: root `Proper Nouns`, `Patterns - f_X`) and `configurationDictionaryName` (the Configuration screen: root `General Purpose Dictionary`, otherwise the bare name). All four build on `bareNameOf(id)` in `DictionaryIdClassifier.ts`, the inverse of `toProperNounsDictionaryId`: a name after the kind prefix, or the id itself for a root.

Seven hand-written `.replace('properNouns-', '')` copies on four screens used to decide this, and disagreed: the selector said "Pattern - X" where the move dialogs said "Patterns - X". `SourceConventionScan.test.js` now fails on any `.replace('properNouns-'` or `.replace('patterns-'` outside the classifier. The rename field's seed and the tier menu's text use `bareNameOf` directly, since they show the name as text, not as a label. `getDictionaryLabel`'s old doc example claimed `'Harry Potter'`; it returns `HarryPotter`.

## Slide-over

The one panel that slides in over the Book Reader's right edge: the chapter outline or the Candidate finder, never both (`src/utils/reader/SlideOver.ts`, one `SlideOver` state in `BookReader`). The finder variant carries the **lit line**, the line a finder row's jump landed on, lit in all three panels, so it clears whenever the finder is left. Leaving the finder cancels a running run; its finished list stays for the session. Opening the outline while it is open applies the new `focusSearch` (the jump-to-chapter shortcut focuses the search again); opening the finder while it is open changes nothing. A close names the panel it closes and is ignored while the other one shows.

## Candidate finder

A Reader panel for the open book (design settled in wayfinder map "Candidate finder for new proper nouns"; built so far: the run, ranked table, progress and cancel (#44), the coverage mask and Also-in tag (#45), Add one candidate (#46), dismiss and restore (#47), the library background index and spread gate (#48), context lines, glosses and jump (#49), Transform Rules type, boost and chips (#50), batch add and batch dismiss (#51), budget and quality check (#52, ADR-111 "Measured")). It lists strings that are probably proper nouns but are not yet in the book's active proper-noun dictionaries, ranked, with context lines and a quick add. It never writes a dictionary on its own: every add is a user action per row (or a batch the user triggers).

**Run** (`candidate_finder.rs`, `candidate_finder_commands.rs`, `CandidateFinderStore`):
The pure Rust analysis takes the book's lines, the `phrases` keys and the proper-noun keys (below) and returns every survivor with count and line count, or nothing when cancelled; the command runs it on a blocking thread over the cached book handle, with a frontend-chosen run id (unique for the app session, never reused, so a cancel arriving after its run has ended stops nothing later) for progress events (`candidate-finder-progress`: stage `reading`/`counting`/`scoring`, percent 0-100) and cooperative cancel. Closing the panel cancels a running run and keeps a finished list; unmounting the Reader (switch, Back, encoding prompt) drops it. What a run reads is `CandidateFinderStore`'s to decide, not its hook's: the open book's quick-add view (`loadQuickAddView`; none means the configuration couldn't be read, and the run refuses), then the Dictionary Store's own snapshot with no await between (`getDictionarySnapshot`, through `snapshotFinderDictionaries`), then the background from config and the book records, each read through its App File with a failed read falling back (no library folder, no background books) so the run goes on. `useCandidateFinder` only hands over the view loader and the snapshot reader.

**Candidate**:
A string of 2-8 characters in the open book that the finder judges likely to be a proper noun and that no active proper-noun dictionary holds. Phrases and characters do not count as holding it.
_Avoid_: suggestion, new word, unknown word

**Coverage mask**:
The spans of the book already matched by the book's active proper-noun dictionaries, taken out before counting so fragments of existing entries and strings glued to them are not candidates. It follows the Phase 2 matching rule (leftmost, longer wins, a strictly longer match starting inside the span defers the earlier one); Phase 1 pattern claims are ignored, and so is a longer phrase that takes a name's place (ADR-119). Rust has its own matcher (`mask_spans`); `src/test/fixtures/coverage-mask-parity.json` is read by it and by `CoverageMask.parity.test.js` over Phase 2 itself. A run sends the keys of the active proper-noun dictionaries (the mask) read from the Dictionary Store when it starts; an active dictionary that is unread refuses the run and is named. Masking sees Han runs only: a key with a space, Latin letter or digit never masks (Phase 2 can match across a space). A name left over after masking (a deferred occurrence) that an active dictionary holds is dropped too.

**Pattern coverage** (`CandidatePatternCoverage`): the mask does not model Phase 1, so TS drops, before ranking, a survivor that an active patterns dictionary (the root plus the pair of each active proper-noun dictionary) reads whole: `#` is a numeral run, other characters are literal, and each X/Y/Z must hold a known variable (a `phrases` entry with `allowAsPatternVariable`, or a key of an active proper-noun dictionary), so `三星卡片` falls under `#星X` with X = `卡片`. A slot holding an unknown string does not cover: that string may be the missing name. Allowed variable types are not checked. Whole text only; a fragment such as `星卡片` still lists. Applied once, when the run lands, over the dictionaries that run read (`snapshotFinderDictionaries`, `CandidateFinderStore`), so an Add never re-tests the list (ADR-111 addendum 2026-10-26).

**Book index** (`book_index.rs`, `candidate_finder::build_sidecar`, `backgroundBooks`):
The spread gate's background table. One **sidecar** per book, `book-index/<fingerprint>.bin` in app data: the sorted FNV-1a 32-bit hashes of the book's strings of 2-8 characters seen at least 3 times, with the encoding label and a format version in the header; written atomically (temp file, rename), valid while fingerprint, encoding and version match, otherwise rebuilt. Built when the Reader opens a book (`index_open_book`) and backfilled with progress (stage `background table`, the first 40% of the bar) at a run that finds one missing, three books at a time (`BUILD_THREADS`; more cost memory faster than they saved time). A candidate frequent in more than 2 other books' sidecars is dropped (binary search per sidecar); with fewer than 4 other indexed books the gate is skipped and the run reports `weakFiltering`, which the panel shows as a notice. The background set is every other available book except those bound to the same fiction dictionary (`backgroundBooks`, TS). A library scan that reconciled records calls `prune_book_index` with every record's fingerprint and the rest are deleted. The folder is a cache: deleting it only makes the next run rebuild.
_Avoid_: global table, word list

**Candidate row Add** (`createCandidateAdder` in `CandidateAdd.ts`, `useCandidateFinder`'s `adder`):
A row's translation field is seeded by `initialEntryGuess` (the Add form's guess, re-seeded when the "Add to" target changes); the dropdown is `quickAddChoices` over the book's quick-add view, opening on `quickAddTarget('properNoun')` (the Cmd-5 dictionary). Add calls the Dictionary Store's `addEntry` (`planAdd` + commit) with no dialog; a failure stays on the row. The panel derives which rows are added from the Dictionary Store's snapshot (an active proper-noun dictionary holds the source), so a row leaves on Add and returns on Undo, and "N added since this run, re-run to update" is that count. The view is the one the shown list's run read: the store's done snapshot carries it (`view`), so a run cancelled or refused after reading a new view leaves the Add targets as they were. The engine is not rebuilt (ADR-106). `createCandidateAdder` is plain (no React), takes that dropdown, the Dictionary Store's dictionaries, the Transform Rules, a `rank` and the store's `addEntry`/`addEntries`, and writes what an Add writes once for both (`add` and `addAll`: the translation trimmed, `allowAsPatternVariable: false`, an empty type as none); the hook only adapts it. `rank` comes in built by the hook over the rules and the opened dictionary alone, so an Add, which makes a new adder, keeps it and does not re-rank the list.

**Also-in tag**:
The mark on a candidate that an inactive proper-noun dictionary already holds ("in X, not active here"). The candidate stays listed; an inactive dictionary never masks.

**Dismissed candidate**:
A candidate the reader has rejected for this book. It is a reader's answer kept in the book's record, so no scan, open or re-run ever writes or clears it.
_Avoid_: ignored, blacklisted

**Rule boost**:
The ranking weight a candidate gets when an enabled Transform Rule matches it. The same rule match pre-selects its `semanticType` in the row; with no rule match the row arrives with the proper-noun default type.

**Rules pass (#50, `CandidateRanking`, `candidateType`).** Rust returns every survivor by count; TS ranks them: an enabled rule match multiplies the count by 3 (`RULE_BOOST`), ties go to the raw count, then the longer text, then the text, and the list is cut to 1000 (`MAX_RANKED`, the size the held-out recall was measured at; the number is this build's choice, #43 names none). `adder.rank` changes identity only with the rules or the opened dictionary, so a rule edit re-ranks the cached survivors and an add does not. Each row's type dropdown (CHA, LOC, ORG, OBJ, CRE, CON) shows the ranked row's type, the one `candidateType` gave for the opened dictionary (the rule's type, else `character`, muted): `initialEntryGuess(...).semanticType` without building its gloss, pinned equal by a test. It is the same for every Add-to choice, since every choice is a proper-nouns dictionary (`candidateAddChoices` opens on `properNouns` even when a hand-edited config names another kind) and the rules read a target only as proper nouns or not, so the chips and the row read one answer (architecture review 2026-11-26, candidate #3). Changing the dropdown overrides it; changing the Add-to dictionary drops the override. Add writes the type shown. Chips (All, Typed by rule, No rule) filter the ranked list after the cut. Ranking is for the opened dictionary; a row retargeted to another dictionary keeps its position.

**Candidate list view (`candidateListView`, `CandidateRanking.ts`).** What the panel lists from the ranked survivors, and the one place its order lives (ADR-111 addendum 2026-11-08): dismissed rows and rows a dictionary now holds leave first, then the rule and length chips filter, then the Top N cut (100, 250, 500 or all), then the sort (Most likely or Longest, which reorders only the rows the cut kept). It also returns `added`, the rows a dictionary came to hold since the run, dismissed ones aside and whatever the chips hide, for the "N added since this run" notice. Because the cut follows the removals, Top N refills: an Add or a dismiss under Top 250 brings rank 251 into view. The step functions are private to the module, so its tests and the panel cross the same interface.

**Unfolded row, glosses and jump (#49).** A row unfolds to the first three lines that hold the name (`candidate_context`, a plain substring scan of the open book on a blocking thread, returning the lines with their file numbers and how many lines hold the name in all), each line clipped to 60 characters around the name by the reading module (`useCandidateReading`'s `context`, which hands out the book's own stretch as `source` plus a cut flag per end and keeps each name's lookup for the book, so a fold and unfold scans once; the panel draws the dimmed cut marks, and the gloss translates `source` as is, so a `……` the book wrote survives — until 2026-11-26 the panel stripped every `…` to undo its own marks), "N more lines in the book" and where the type comes from (`typeProvenance`, the same lookup `initialEntryGuess` makes). Clicking a context line calls `scrollToLine` and lights that line in all three Reader panels (`ReaderPanel`'s `litLine`, cleared when the finder closes). A far jump shows the Chinese dimmed until the Vietnamese fills in, by the Reader's existing pending-row rendering, not by anything the finder adds. Every Chinese string in the panel carries a character-only gloss from the Reader engine (`useCandidateReading`, cached per string until the dictionaries change, a tab switch included; while the Reader is hidden or the engine is down a cached gloss is still shown and a new one is refused, and a row refused then asks again once the engine is up); a row asks for it only once an `IntersectionObserver` has reported it in view (context lines of an unfolded row ask at once), so a run never glosses its whole list. The backend part of a jump (`read_book_lines` of a 200-line window, anywhere in 凡人修仙传) takes 4-5 µs (#52); measured in the running app (#52), the target row is on screen 78-138 ms after the jump from line 1 (9 jumps, 50% to the last lines, median 106 ms). How long the Vietnamese takes to fill in is **not measured** (the windowed translation did not start in the measuring session); the inferred 0.1-0.3 s from the Reader's banded translation stands.

## Gather

Moving a selection of entries, collected from any number of dictionaries of one move family (active or inactive), into one target dictionary, which may be created for the purpose. Every collision (two selected entries with the same source text, or a source the target already holds) is resolved before the gather commits: one whose copies, the target's included, agree in every field merges on its own, and every other waits for the user; the gather is one action and one undo. The originals are removed: a gather never copies.
_Avoid_: merge, bulk move, collect

## Consolidation

A gather whose selection is one duplicate group: every entry with the same source text across the dictionaries of one move family becomes one surviving entry, with a translation and metadata the user chooses, in one dictionary the user chooses; the other copies are deleted.
_Avoid_: dedupe, merge duplicates

## Commit point

Where a consolidation or a gather is shown before it commits, and then committed: the Worklist card's Consolidate and the Basket's Gather (`createCommitPoint`, `src/components/dictionary/CommitPoint.ts`). It previews the move and commits that same preview; what the user chose, and what else holds the commit back (busy flags, the create), stays with the cross-dictionary workspace. The table's own Move is not one.
_Avoid_: move module, commit step

## Move preview

What a commit point shows before it commits, for a consolidation and a gather alike (`MovePreview`, `CommitPoint.ts`): the moved copies, the target, the plan, its problem, whether it can commit, and the Reach impact. All of it is read from the one family index the view shows, so a consolidation's impact equals that of a gather of its one duplicate group. A pending target is planned as an empty dictionary. A Gather with a conflict open passes no resolutions: the impact shows and nothing is planned. Two previews are the same move when they make the same edit (`sameMove`), "keep them" aside.
_Avoid_: dry run, move plan

## Move outcome

What a consolidation or a gather came to (`MoveOutcome`, `CommitPoint.ts`): the commit result, what "keep them" did, how many unticked copies a consolidation left where they are, and the mark it wrote over them. A gather that stopped before its commit (its create failed, or its basket or an entry in it changed meanwhile) is an `invalid` result with nothing else. `describeMove` (`CommitFeedback.ts`) words it for either kind.
_Avoid_: consolidation result, gather result

## Move family

The dictionaries an entry may move between: the lexical family (`phrases` and every proper-noun dictionary) or the pattern family (every patterns dictionary); lookup tables belong to none. A gather, a consolidation and a duplicate group each stay inside one family, so the same source text held as a pattern and as a phrase is not a duplicate.
_Avoid_: group, category, half

## Family index

Every copy of every source held by the dictionaries of one move family, read once per Dictionary Store snapshot, family and active list (`buildFamilyIndex`, `src/utils/dictionary/FamilyIndex.ts`): the family's dictionaries in memory in display order, and per source its copies (`FamilyCopy`: dictionary, fields, whether translations read it) in that order. Unread dictionaries and lookup tables are absent. The Worklist's duplicate groups are its sources with two or more copies, and the Basket's search index is it with folded text added; the cross-dictionary workspace keeps one for both modes.

## Intentional duplicate

A duplicate group the user keeps on purpose, typically a fiction dictionary overriding a generic translation, or the copies a partial consolidation left alone. It leaves the Worklist until the set of dictionaries holding a copy changes; editing a copy keeps it intentional.

Its mark lives in `intentional-duplicates.json` (an App File, `IntentionalMarksBackend.ts`), keyed by move family, source and the sorted set of dictionary ids holding a copy (`IntentionalMarks.ts`): a copy added, deleted or moved changes the set, so the mark lapses and the group comes back. I marks the card's group; a marked group leaves every Worklist filter, _All_ included, and shows only under _Intentional (N)_, where I unmarks it. Neither is recorded in history. A partial consolidation marks the survivor plus the copies left out, and its history entry carries the effect (`HistoryEffects`, `useDictionaryHistory.ts`), so its undo removes that mark and its redo writes it again. A dictionary rename or tier move rewrites every mark holding the old id, its pair's patterns half included (`carryDictionaryId`, beside the book records and presets).
_Avoid_: ignored duplicate, resolved duplicate, override

## Per-novel duplicate

A duplicate group whose copies all live in fiction dictionaries. A book reads with one fiction dictionary, so no book ever sees two of its copies, and a difference between them is each novel's own reading rather than a conflict.
_Avoid_: fiction conflict

## Cross-dictionary workspace

The Dictionary tab's view over every phrase, proper-noun and pattern dictionary at once, active and inactive, one move family at a time (a switch at its top, _Names & phrases_ or _Patterns_, each with its basket's size; Cmd+[ / Cmd+]), in two modes, the Worklist and the Basket (Tab, with no field or control focused; `WorkspaceView.tsx`). Cmd-7 opens it on its Worklist; Cmd-1..6 leave it for that dictionary. A plain module (`createCrossDictionaryWorkspace`, `CrossDictionaryWorkspace.ts`) over the Dictionary Store, read by `DictionaryManager` through `useSyncExternalStore`; its family, filter and skips last for the session. Unread dictionaries are absent from the store's snapshot, so they are left out.
_Avoid_: duplicate view (Find Duplicates, which the Worklist replaced), cross-dictionary search

## Worklist

The cross-dictionary workspace's housekeeping queue: one card at a time for each **duplicate group** (one source held by two or more dictionaries of one move family; `buildDuplicateGroups`, `DuplicateGroups.ts`, over the family index). Filters: _Differs_ (the default: the translation or a metadata field differs, a proper noun's never-read VAR flag counting as on), _Same translation_, _Involves inactive_, _Per novel_ (differing per-novel duplicates, which leave _Differs_) and _All_; a text box narrows by source or translation. J/K move the card, S skips (the group stays, tagged). On the card the group is consolidated: include ticks pick the copies that take part, the survivor card sets the entry, "Keep in" picks its home with the dictionary picker (suggested: a generic, else a base, ticked copy; it may hold none of them), and Enter commits `planGather` through the Dictionary Store as one edit and one undo. Unticked copies stay where they are, so a partly consolidated group stays a duplicate group. The plan is made from the dictionaries the card shows, so an entry changed since is refused with its key named. It replaced Find Duplicates (ADR-114).
_Avoid_: duplicate list, queue view

## Basket

The cross-dictionary workspace's gathering mode (`BasketView.tsx`): a live search over every dictionary of the current move family, and a basket of entries built over several searches, one per family for the session. The search (`searchBasket`, `BasketSearch.ts`, over the family index) matches the source or a copy's translation as a case-insensitive substring, diacritics significant (`thai` does not find `thái`); a query of Han characters only matches sources only; no regex. Results are grouped by source with every copy, ranked exact → prefix → contains → translation-only, then shorter source, then display order, uncapped and virtualized. Filters: dictionary chips with a count each, active/inactive, and VAR and semantic type (names & phrases) or pattern type (patterns), with the Dictionary tab's rules (`EntryFilters.ts`). A adds the group under the cursor, Shift+A its first copy; a click adds or removes one copy. Building a basket writes nothing. T picks the family's target with the Dictionary picker; the right pane then shows the target's end state (`GatherPane.tsx`): _Conflicts_ (two basket copies of one source, or a source the target holds), _Incoming_ (the rest) and _Already in target_ (folded, filtered by the search). A copy living in the target cannot be added, a result whose source it holds is tagged "in target", and a "Not in target" filter hides those: picking a target other than the current one turns it on, and turning it off brings back the sources the target holds, to merge into it. A conflict whose copies, the target's included, agree in every field merges on its own ("N identical, merged"); any other waits until the user picks a survivor or accepts the card (Enter), and Gather (Cmd+Enter) is unavailable while one is open. Gather commits `planGather` as one edit and one undo, and the moved entries leave the basket. A target picked through a Create row is **pending** (`pickNewBasketTarget`, #70): it writes nothing and is planned as an empty dictionary; Gather first creates it through the Book Binding Store's create (the Configuration tab's path; "Create generic" makes the pair), inactive and bound to no book, and commits only once the Dictionary Store holds it. A failed create moves nothing and says why; leaving the workspace creates nothing. Creation is outside the edit: undo returns the entries and leaves the new dictionary (no dictionary is ever deleted), with a toast saying it stays, and redo moves them back in. One family's share (its refs, filters, target, pending create, "Not in target", conflict decisions and "keep them" tick) is a `FamilyBasket` (`FamilyBasket.ts`), replaced whole on every change.
_Avoid_: selection, cart, cross-dictionary search

## Keyed cursor

The place J/K move in the Worklist's queue or the Basket's results, held by the item's key as well as its index: when the list is rebuilt around it, it stays on its item, or at the same index if that item is gone. A trip to the other mode or out of the workspace keeps it; a new query or filter, another target (in the Basket) or a family switch starts it over.
_Avoid_: selection, highlighted row

## Survivor card

The one resolver for a source held by several copies (`SurvivorCard.tsx`): each copy with an include tick and a survivor pick, over the survivor's fields (translation, VAR, semantic type, X/Y types), every one editable and marked "differs" where the ticked copies disagree (`differingFields`, the rule behind _Differs_). Fields show as the home dictionary's kind treats them (`entryCapabilities`): a proper-noun home hides VAR and always shows the type, and a proper noun kept in `phrases` starts with VAR on (`movedValue`). Pure: the workspace module stores each card's **Survivor choice**. The Worklist card and the Basket's conflicts use it; on a conflict the target's own copy is a choice (locked, first), and choosing it keeps that entry and writes nothing to the target.
_Avoid_: merge dialog, conflict resolver

## Survivor choice

What the user did on one survivor card (include ticks, the survivor pick, field edits) and the survivor derived from it (`SurvivorChoice.ts`): one rule for the Worklist card and a Gather conflict. The copy in the target (the home's on the Worklist, the target's own on a conflict) is locked, always included, and the survivor when nothing is picked; otherwise the first ticked copy. A pick drops the edits. The workspace keeps each card's choice and its own extras: the home and the "keep them" tick on the Worklist, `decidedOver` on a conflict.
_Avoid_: card state, conflict state

## Gloss

The one-line character-only reading shown beside a source in the cross-dictionary workspace: one `characters` lookup per Han code point in the Dictionary Store's copy (`glossOf`, `CharacterGloss.ts`), a non-Han run kept as written. Cached per source until `characters` is written, so an edit there shows at once; no engine is read.
_Avoid_: translation preview
