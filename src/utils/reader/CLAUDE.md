# src/utils/reader — Gotchas

The modules' doc comments hold the reasons and the measurements. This file holds the rules that cross modules or fail silently. Read the named module's header before changing it. Two folders carry their own rules:

- [`records/`](records/CLAUDE.md): `books.json`, a new record field, the book's binding and what an Add targets
- [`panels/`](panels/CLAUDE.md): the reading anchor, scrolling the three panels together, row heights

## Windowed translation: signals that fail silently

The modules and their roles: GLOSSARY.md "Window Filler". The native engine is the default, and "The native engine's path" below replaces what is marked "Today's" here and the chunk-scoped highlighting; both go with today's engine (#174).

**Whatever changes the answer must reach the filler as a new value.** Each of these leaves wrong text on screen with no error when it is dropped:

- `linesVersion`: `getLine` keeps its identity when a page lands, so without it in the adapter's effect deps a blocked plan is never retried. Moving it into `WindowFillerInputs` was declined (review 2026-10-12, #4).
- Today's: `engineVersion`, passed as `dictionaryVersion`: it marks chunks stale and keeps showing them until each replacement lands. Planning asks `isFresh`, not `has`.
- `isEnabled`: false while the Reader is hidden. A disabled update still counts as a plan, or a running fill keeps going behind the other tab.

**Every Reader call of today's engine goes through `createReaderEngine`** (`ReaderEngine.ts`), never straight at `engineRef`: the engine serves one caller at a time (GLOSSARY.md "EngineAccess", ADR-085). The `EngineCall` brand and `EngineAccess.guard.test.js` enforce it.

**A chunk's states stay separate; merging any two loses work.**

- Stale (`isStale`) is checked only before starting a chunk or batch, abandoned (`isAbandoned`) after each `await`, in `useOutlineTranslations` too. Using the first for the second has shipped three times (`fillPlan`'s header).
- In flight: left out of new plans until it lands (#128). The set is replaced, not cleared, when results will be dropped.
- Failed: retried by the next plan, with no banner and no give-up count, on purpose.

**Today's: the gloss is a second engine pass, run after the translation is published.** Folding it into `translateChunk` doubles the latency of every fill. A `null` gloss is left out of the lines; `''` would blank the row.

**A decision about the engine queue is made at the call's turn, not when it is queued.** Calls checked before queueing all resume together (#129).

- The filler's calls pass `PACED` to hold the frame budget there (#132). It covers a call's start, not its end (#135).
- Outline titles wait for `isSettled`, not `!isTranslating` (GLOSSARY.md "Window Filler"), and read it again through `mayStart` (#82). The re-ask rides on `settles`.

**Today's: a chunk key is a pure function of the book's text**, so packing restarts at every paragraph and one with an unfetched neighbour is skipped whole. Both look wasteful and are not (`planChunks`' header in `TranslationWindow.ts`).

## Clickable highlighting is chunk-scoped, and a row's runs must equal its plain text

- **A highlight is a `{chunkKey, unitIndex}` pair** (`UnitHighlight`), never a bare index. Clear it on a change of book, engine or `engineVersion`, when the same key names other text (the native engine's is kept, below).
- **A row's runs concatenate to exactly its assembled line.** Both come from `chunkLineRanges`. Slice the chunk's text, never a segment's own string, and store `translatedText` in NFC, which the offsets were measured on.
- **Chinese offsets are the file line's own; Vietnamese ones accumulate** across the chunks of a split line. Only the Chinese panel needs `fillSegmentGaps`.

## The native engine's path (`config.reader.nativeEngine`, #165)

`NativeWindowFiller` and `NativeLines.ts` replace the chunk cache, `fillPlan`, `PanelRows`' projection and `LineSegments.ts`. The two paths meet only as `PanelRow` and `ReaderHighlight`.

- **A line reads the same whatever is sent with it.** A rule in `finish.rs` or `split.rs` that looks across a line break ends that: compare again on real books.
- **`shownRow` picks the engine once per line, for all three panels**, or rows side by side do not light together.
- **A result is dropped by its `indexVersion` and by the replaced `inFlight` set; both are needed**, since a call sent before an edit can be answered from either index.
- **The index version reaches `BookReader` only while the setting is on**, or every dictionary edit renders the Reader (`BookReader.memoization.test.tsx`).
- **A highlight is kept over an edit** and matched by overlap (`isSameHighlight`), so it grows to the entry that now holds its characters; only a change of engine clears it (#167). The anchor follows `translationVersion`, which an index rebuild changes, not `engineVersion`.
- **What won over an added entry is asked in a `betweenWrites` turn**, which comes after the rebuild from that save (`useDictionaryModals`). Asked sooner, the old index answers that the entry is not used.
- **Only `landWaiting` lands lines**, once per frame (#178, #180). A call that lands its own shares a frame with another's; calls that take turns leave old lines on screen after a scroll, which the open's gate does not show.
- **A cache version names its engine** (titles, finder readings, Add preview; #166): the two count apart, so a bare number can match across a change of setting. Titles take no queue turn here, so `mayStart` is checked at the call.

## The steps before the Reader mounts are timed

The steps in `BookOpening.ts` look reorderable and are not: each was timed in the real app, and `BookOpening.test.ts` pins the order.

- **Announce the book before the fetch**, so the binding's apply overlaps the wait (#103).
- **Fetch the opening pages into a new `BookLinesStore` every time**, even when they are held (#101). They stay pinned until a `requestRange` covers them, or the first range, at line 0, evicts the saved page.
- **A full open waits for the binding's apply, then yields a frame**, so the engine rebuild never shares one with the mount (#128). The rebuild yields inside too (`TranslationEngine.initializeYield.test.js`).
- **A reopen yields, warms (today's engine only), yields, then mounts** (#118). Keep the second yield, or the last warmed chunks run in the mount frame (#114).
- **`BookOpening` is the only caller of `open_book`** (ADR-118): a second one can show the wrong decode silently.
- **The last viewport height (`viewportLinesRef`) is kept across an Appearance change on purpose**, unlike the row sizes (`RowSizeSeeds.ts`): it is only a warm-up hint (declined, review 2026-12-10, #3; reopen when a third fact has to outlive the mount).

## A store a hook creates in `useState` must survive its cleanup running twice

StrictMode does that, in dev only. Pair `dispose()` with an `open()` in the effect's setup (`src/components/CLAUDE.md`, "Refs, effects and stores"), and pin it with a dispose, open, then act test.

## Timing or reproducing a Reader change

Time it, or reproduce a Reader bug, with `bun run profile:reader`, never a throwaway probe (docs/guides/performance.md, "Time the Reader in the real app").

**Run the open's gate before committing a change to what runs between the click and the text (#133):** `BookOpening`, `ReaderTab`, the Window Filler, `ReaderEngine`, `FramePacing`, `EngineAccess`, the warm-up, row measuring, `ReadingAnchor`'s restore, the binding's apply, or the engine's `initialize` or per-call path; also after upgrading React, react-virtual or Tauri. `bun run profile:reader open --gate --engine native` is the screen. Both engines have to pass until today's is deleted (#174), so a change to a step they share also runs with `--engine today`.
