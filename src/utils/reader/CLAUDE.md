# src/utils/reader — Gotchas

The modules' doc comments hold the reasons and the measurements. This file holds the rules that cross modules or fail silently. Read the named module's header before changing it. Two folders carry their own rules:

- [`records/`](records/CLAUDE.md): `books.json`, a new record field, the book's binding and what an Add targets
- [`panels/`](panels/CLAUDE.md): the reading anchor, scrolling the three panels together, row heights

## Windowed translation: signals that fail silently

The modules and their roles: GLOSSARY.md "Window Filler".

**Whatever changes the answer must reach the filler as a new value.** Each of these leaves wrong text on screen with no error when it is dropped:

- `linesVersion`: `getLine` keeps its identity when a page lands, so without it in the adapter's effect deps a blocked plan is never retried. Moving it into `NativeWindowInputs` was declined (review 2026-10-12, #4).
- `indexVersion`: marks lines stale and keeps showing them until each replacement lands. Planning asks `isFresh`, not whether a line is held.
- `isEnabled`: false while the Reader is hidden, or before the first index.

**A line's states stay separate; merging any two loses work.**

- In flight: left out of new plans until it lands (#128). The set is replaced, not cleared, when results will be dropped. **A result is dropped by its `indexVersion` and by the replaced set; both are needed**, since a call sent before an edit can be answered from either index.
- Failed: retried by the next plan, with no banner and no give-up count, on purpose.
- In `useOutlineTranslations`, stale (`isStale`) is checked only before starting a batch, abandoned (`isAbandoned`) after each `await`. Using the first for the second has shipped three times.

**Only `landWaiting` lands lines**, once per frame (#178, #180). A call that lands its own shares a frame with another's; calls that take turns leave old lines on screen after a scroll, which the open's gate does not show.

**Outline titles wait for `isSettled`, not `!isTranslating`** (GLOSSARY.md "Window Filler"), and `useOutlineTranslations` reads it again just before each batch (`OutlineGate.isOpen`, #82). The re-ask rides on `settles`.

## Lines and highlighting (`NativeLines.ts`, #165)

- **A line reads the same whatever is sent with it.** A rule in `finish.rs` or `split.rs` that looks across a line break ends that: compare again on real books.
- **A row's runs concatenate to exactly its text**, and every place comes from the engine's spans: search for nothing.
- **A highlight is kept over an edit** and matched by overlap (`isSameHighlight`), so it grows to the entry that now holds its characters (#167). The anchor follows `translationVersion`, which an index rebuild changes.
- **Whatever needs the engine to know the last save asks in a `betweenWrites` turn**, which comes after the rebuild from that save: what won over an added entry (`useDictionaryModals`), a Candidate finder run. Asked sooner, the old index answers that the entry is not used. Long work only starts there and hands its promise out inside an object: a promise returned bare holds the turn, and every save, until it settles. An unchanged Add starts no rebuild, so an index version that stayed the same means a failed one only when something was `written`.

## The steps before the Reader mounts are timed

The steps in `BookOpening.ts` look reorderable and are not: each was timed in the real app, and `BookOpening.test.ts` pins the order.

- **Announce the book before the fetch**, so the binding's apply overlaps the wait (#103).
- **Fetch the opening pages into a new `BookLinesStore` every time**, even when they are held (#101). They stay pinned until a `requestRange` covers them, or the first range, at line 0, evicts the saved page.
- **A full open waits for the binding's apply, then yields a frame** (#128).
- **A reopen yields twice, then mounts** (#118): it was timed with both.
- **`BookOpening` is the only caller of `open_book`** (ADR-118): a second one can show the wrong decode silently.

## A store a hook creates in `useState` must survive its cleanup running twice

StrictMode does that, in dev only. Pair `dispose()` with an `open()` in the effect's setup (`src/components/CLAUDE.md`, "Refs, effects and stores"), and pin it with a dispose, open, then act test.

## Timing or reproducing a Reader change

Time it, or reproduce a Reader bug, with `bun run profile:reader`, never a throwaway probe (docs/guides/performance.md, "Time the Reader in the real app").

**Run the open's gate before committing a change to what runs between the click and the text (#133):** `BookOpening`, `BookLinesStore`, `ReaderTab`, the Window Filler, `ReaderEngine`, `FramePacing`, row measuring, `ReadingAnchor`'s restore, the binding's apply, or the engine's index build or per-call path; also after upgrading React, react-virtual or Tauri. `bun run profile:reader open --gate` is the screen.
