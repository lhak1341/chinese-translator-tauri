# src/utils/reader — Gotchas

The modules' doc comments hold the reasons and the measurements. This file holds the rules that cross modules or fail silently. Read the named module's header before changing it.

## A required field added to a shared type

A new `BookRecord` field needs the type, a default in `emptyBookRecord` and a repair in `validateBookRecord`; `tsc` fails until all three are there (one schema deriving them was declined, ADR-054). No tool decides whether it is one of the reader's answers: if so, add it to `READER_ANSWER_FIELDS`, to both `ANSWER_SAMPLES` (`BookRecordsBackend.test.ts`, `ReconcileLibrary.test.ts`) and to `BookRecord.test.ts`'s empty-record check. Tests build records with `makeBookRecord`, except `BookRecordValidation.test.ts`'s `rawRecord`, which is malformed on purpose. Mocked backend returns are partial literals `tsc` never sees: give them every field the code under test reads.

## Windowed translation: signals that fail silently

`TranslationWindow.ts` plans, `TranslationChunkCache.ts` holds, `fillPlan` calls the engine, `WindowFiller.ts` schedules, `PanelRows.ts` decides what a row shows; `useWindowedTranslation` only adapts them to React (GLOSSARY.md "Window Filler").

**Whatever changes the answer must reach the filler as a new value.** Each of these leaves wrong text on screen with no error when it is dropped:

- `linesVersion`: `getLine` keeps its identity when a page lands, so without it in the adapter's effect deps a blocked plan is never retried. Moving it into `WindowFillerInputs` was declined (review 2026-10-12, #4).
- `engineVersion`, passed as `dictionaryVersion`: it marks chunks stale and keeps showing them until each replacement lands. Planning asks `isFresh`, not `has`.
- `isEnabled`: false while the Reader is hidden. A disabled update still counts as a plan, or a running fill keeps going behind the other tab.

**Every Reader call of today's engine goes through `createReaderEngine`** (`ReaderEngine.ts`), never straight at `engineRef`: the engine serves one caller at a time (GLOSSARY.md "EngineAccess", ADR-085). The `EngineCall` brand and `EngineAccess.guard.test.js` enforce it.

**A chunk's states stay separate; merging any two loses work.**

- Stale (`isStale`, a newer plan exists) is checked only before starting a chunk or batch. Abandoned (`isAbandoned`: a dispose or a new dictionary version) is checked after each `await`. Using the first for the second has shipped three times and leaves a chunk without its gloss for good. `useOutlineTranslations` follows the same rule.
- In flight: left out of new plans until it lands (#128). The set is replaced, not cleared, when results will be dropped.
- Failed: logged and retried by the next plan, with no banner and no give-up count, on purpose.

**The gloss is a second engine pass, run after the translation is published.** Folding it into `translateChunk` doubles the latency of every fill. A `null` gloss is left out of the lines; `''` would blank the row.

**A decision about the engine queue is made at the call's turn, not when it is queued.** Calls checked before queueing all resume together (#129).

- The filler's calls pass `PACED` and hold `FRAME_BUDGET_MS` there (#132). It covers a call's start, not its end (#135).
- Outline titles wait for `isSettled`, not `!isTranslating`, which is also false between plans, and read it again through `mayStart` (#82). The re-ask rides on `settles`, since a decline and the next settle can fall between two renders.

**A chunk key is a pure function of the book's text.** So packing restarts at every paragraph's first line, and a paragraph with an unfetched line on either side is skipped whole. Both look wasteful; without them the same text gets new keys as the anchor moves, and is translated and rendered twice. Paragraph starts come from `startsParagraph`, never blank lines alone: some books have none.

**Two pairs of numbers are not duplicates.** `KEEP_VIEWPORTS` stays well above `FETCH_VIEWPORTS`, or crossing the edge evicts and translates again. `CHUNK_CEILING_CHARS` is where word highlighting starts dropping its tail silently, so check it before raising `CHUNK_TARGET_CHARS`.

## The reading anchor

- **The anchor is `computeAnchor`'s line, never the virtualizer's first row**, which is up to `OVERSCAN_ROWS` above the screen. `firstIndex`/`lastIndex` are only for the prefetch range.
- **A programmatic scroll's own `scroll` event is never the reader moving.** The rows it lands on are estimates, so saving what it measures walks the position back on every open (#72). Go through `scrollToLine` or the restore in `ReadingAnchor`; a bare `scrollToIndex` skips their guards.
- **No `wheel` listener on `window` or `document`** (`src/components/CLAUDE.md`, WebKit; #87). It is a React `onWheel` on the reading surface, so a wheel elsewhere does not end a re-anchor (accepted, #89). Pinned by `useReadingAnchor.test.ts` and `BookReader.wheel.test.tsx`.

## Clickable highlighting is chunk-scoped, and a row's runs must equal its plain text

- **A highlight is a `{chunkKey, unitIndex}` pair** (`UnitHighlight`): every chunk's units start at zero, so a bare index lights a word per chunk. Clear it on a change of book, engine or `engineVersion`, when the same key names other text (the native engine's is kept, below).
- **A row's runs concatenate to exactly its assembled line**, or rows reflow as chunks land. Both come from `chunkLineRanges`. Slice the chunk's text, never a segment's own string, and store `translatedText` in NFC, which the offsets were measured on.
- **Chinese offsets are the file line's own; Vietnamese ones accumulate** across the chunks of a split line. Only the Chinese panel needs `fillSegmentGaps`; a partly landed Vietnamese row gets its dimmed Chinese in `PanelRows.ts`.
- **The gloss's unit numbers are its own.** `bridgeGlossSegments` relabels them by source characters, exactly. Do not use the Translator's `findCharacterOnlyMatch` here.

## The native engine's path (`config.reader.nativeEngine`, #165)

`NativeWindowFiller` and `NativeLines.ts` replace the chunk cache, `fillPlan`, `PanelRows`' projection and `LineSegments.ts`. The two paths meet only as `PanelRow` and `ReaderHighlight`.

- **A line reads the same whatever is sent with it.** A rule in `finish.rs` or `split.rs` that looks across a line break ends that: compare again on real books.
- **All three panels name an entry by the full reading's span**, and `shownRow` picks the engine once per line for all three, or rows side by side do not light together.
- **A result is dropped by its `indexVersion` and by the replaced `inFlight` set; both are needed**, since a call sent before an edit can be answered from either index.
- **The index version reaches `BookReader` only while the setting is on**, or every dictionary edit renders the Reader (`BookReader.memoization.test.tsx`).
- **A highlight is kept over an edit** and matched by overlap (`isSameHighlight`), so it grows to the entry that now holds its characters; only a change of engine clears it (#167). The anchor follows `translationVersion`, which an index rebuild changes, not `engineVersion`.
- **What won over an added entry is asked in a `betweenWrites` turn**, which comes after the rebuild from that save (`useDictionaryModals`). Asked sooner, the old index answers that the entry is not used.
- **A landing holds the frame budget** (`holdFrameBudget`), the second one after its `yieldFrame` too: that resolves behind the next frame's own row measuring, which can have spent the frame (#178). Any new landing asks again just before it draws, and checks after the wait that its result is still wanted.
- **A cache version names its engine** (titles, finder readings, Add preview; #166): the two count apart, so a bare number can match across a change of setting. Titles take no queue turn here, so `mayStart` is checked at the call.
- **A reopen warms nothing while the setting is on**: the warm-up fills today's engine's cache.

## Cross-panel sync is line-indexed and one-way

Checked on macOS WebKit only (Reader spec #21).

- **Positions cross panels as a line plus a fraction, never pixels**: nearly every row is an estimate, so pixel ratios drift with distance.
- **Only the master drives, and nothing writes it.** A follower's echo is recognized by offset, not timing; any other follower scroll is pulled back with `resync()`.
- **Follower offsets are written from the scroll handler, not from `ReadingAnchor`**, which may arrive late.

## Row heights

- **An estimate reads Appearance's numbers off the element** (`useColumnMetrics`) and scales with the line's length (`estimateRowSize`). A fixed height adds up its error down the book. Row spacing is `padding`: resize observations leave out margins.
- **Relayout through `remeasureRows`.** A bare `virtualizer.measure()` leaves mounted rows at their estimates, overlapping.
- **A row is measured only once its line is loaded** (#99, `ReaderPanel.measure.test.tsx`).
- **Never assign the virtualizer's `shouldAdjustScrollPositionOnItemSizeChange`**: it brings back one rebuild per resized row, about 2 s on a cold open (#79, `ResizeBatchRebuilds.test.ts`).
- **Test against a real `Virtualizer`, not a mock that records calls**; mocks passed while rows overlapped. Copy the setup in `RowRemeasure.test.ts`, but rebuild with `getVirtualItems()` and read `measurementsCache`: `getMeasurements()` is private and fails the ratchet in a new test. Rebuild before the first `measureElement` and again after. `getOffsetForIndex()` clamps, so it is wrong for a raw row top.

## The steps before the Reader mounts are timed

The steps in `BookOpening.ts` look reorderable and are not. Each was timed in the real app, and `BookOpening.test.ts` pins the order. Run the gate below before changing one.

- **Announce the book before the fetch**, so the binding's apply overlaps the wait (#103).
- **Fetch the opening pages into a new `BookLinesStore` every time**, even when they are held: the wait warms the CPU (#101). They stay pinned until a `requestRange` covers them, or the first range, at line 0, evicts the saved page.
- **A full open waits for the binding's apply, then yields a frame**, so the engine rebuild never shares one with the mount (#128). The rebuild yields inside too (`TranslationEngine.initializeYield.test.js`).
- **A reopen yields, warms, yields, then mounts** (#118). Keep the second yield, or the last warmed chunks run in the mount frame (#114).
- **`BookOpening` is the only caller of `open_book`** (ADR-118). Rust holds one decoded book, and its fingerprint is the same under every encoding, so a second caller can show the wrong decode silently.
- **A remount starts from the last mount's row sizes** (`RowSizeSeeds.ts`, #116), dropped when Appearance or the column differs. The last viewport height (`viewportLinesRef`) is kept across an Appearance change on purpose: it is only a warm-up hint (declined, review 2026-12-10, #3; reopen when a third fact has to outlive the mount).

## Records read after a write must be read settled

Writes to `books.json` are queued and all go through `transformRecords(fn)`. A read that must see one already queued uses `readSettledRecords()`; `loadBookRecords()` is a snapshot nothing is saved from. A view that stays current uses `useAppFile(bookRecordsFile, select)` and selects only what is on screen, since a position write lands about once a second. One read interface naming the freshness is parked until a second caller needs a settled read; it would go in `createAppFile`.

## The binding is the authority; the config keys it writes are a cache

Applying a binding may fail, and the book still opens. Config then names the previous book, and using it files names in that novel's dictionaries. With a book open:

- **The active fiction dictionary** is `boundFictionDictionary`, never config and never the recorded `binding`, whose dictionary may be gone.
- **What an Add targets**, in every tab, comes from `loadQuickAddView()`; a screen showing it uses `useActiveView` or `configurationBindingView`.
- **The non-fiction dictionaries** are the record's `dictionarySet`, or `DEFAULT_DICTIONARY_SET` for `null`. `BookBindingStore` saves them by a config subscription that lives only while the book's answers are applied, so a new writer of `activeProperNouns` needs no wiring. Tests creating several stores close each with `announceClosedBook`.

## A store a hook creates in `useState` must survive its cleanup running twice

StrictMode does that in dev, so a `dispose()` that cannot be undone breaks the feature only in `tauri:dev`. Pair it with an `open()` called from the effect's setup (`src/components/CLAUDE.md`, "Refs, effects and stores"), and pin it with a dispose, open, then act test.

## The book index's validity key is the record's `encodingLabel`

Fill it only from the `encoding.label` the open returned, which `index_open_book` also stores. Any other source makes every sidecar read stale and rebuild on every run, with no error.

## Timing or reproducing a Reader change

Time it, or reproduce a Reader bug, with `bun run profile:reader`, never a throwaway probe (docs/guides/performance.md, "Time the Reader in the real app").

**Run the open's gate before committing a change to what runs between the click and the text (#133):** `BookOpening`, `ReaderTab`, the Window Filler, `ReaderEngine`, `FramePacing`, `EngineAccess`, the warm-up, row measuring, `ReadingAnchor`'s restore, the binding's apply, or the engine's `initialize` or per-call path; also after upgrading React, react-virtual or Tauri. `bun run profile:reader open --gate --engine native` is the 12-run screen; exit 1 means it failed. Both engines have to pass until today's is deleted (#174), so a change to a step they share also runs with `--engine today`.
