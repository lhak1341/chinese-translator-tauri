# ADR-118: One Module Opens a Book, and It Tracks What Rust Holds

**Status:** Decided (narrows ADR-044 and ADR-057)
**Date:** 2026-12-10

## Context

The architecture review of 2026-12-10 (round 49, candidate #1) found that `ReaderTab` wrote the steps from a click to a mounted book three times (open, reopen, Omissions reload), each with its own staleness checks, and that Back took part in none of them. Reproduced with throwaway tests: Back during a palette switch showed the shelf and then mounted the new book over it, and Back from the encoding prompt during its decode did the same. Retiring the claim on Back alone left the double-click guard holding the file name, so the next click on that book did nothing.

Grilling it found a second problem, read from the code: Rust keeps one decoded book (`BookCache` in `src-tauri/src/book_commands.rs`), replaced by whichever decode finishes last. A dropped switch still decodes, so the book the frontend took for decoded was gone and every page read would fail with "A different book is open". A dropped encoding choice is worse: the fingerprint is the file's, the same under every encoding, so the reads succeed and show the wrong text. Two quick shelf clicks whose decodes finish out of order could already reach the first case.

## Decision

1. `src/utils/reader/BookOpening.ts` (`createBookOpening`) owns the way from choosing a book to its text being ready to mount. Every action takes one claim: `open`, `reload` (after an Omissions save), `cancel` (the encoding prompt) and `leave` (Back). The latest wins. `resume` (the launch) gives way to anything already done.
2. It returns an outcome (`opened`, `needsEncoding`, `failed`, `superseded`) and `ReaderTab` sets the screen from it. The screen state stays in `ReaderTab`, as ADR-057 decided.
3. **What Rust holds is tracked in this module, not in Rust.** Decodes run one at a time, and a flag says whether the slot is still the shown book's. When it is not, the next open is a full one, with the encoding the book was first asked for.
4. A cancelled switch that had already announced its book gives the binding back to the book still shown.
5. An opening dropped during its decode writes no book record: recording an encoding the reader backed out of would drop the saved chapter outline.

## Alternatives Considered

**Let Rust answer.** `open_book` would be called on every open and reopen, return at once when it holds the book, and refuse a store from an older request. Rust owns the slot, so this is the better place in principle. Not chosen: the mount, the announce and the warm-up need the claim in the frontend regardless, so the ordering rule would live on both sides; requests would need a number (which restarts when the page reloads while Rust's does not) and the encoding first asked for; and `open_book` has one caller, so one serialized writer tracks the slot exactly. `DictionaryCache::set_if_current` is not a precedent: there both the load and the invalidation happen in Rust.

**Fix the two refs in place.** Three paths would each have to get the claim, the guard, the slot and the binding right.

## Consequence

- A click during an abandoned decode waits for that decode to finish.
- **Revisit point 3 when a second caller of `open_book` appears** (a second window, preloading the next book): the flag is exact only with one.
- Pinned in `src/utils/reader/__tests__/BookOpening.test.ts`, over a fake Rust that holds one book, and for the screen in `src/components/reader/__tests__/ReaderTab.openBook.test.tsx`.

## Addendum (2026-12-30): what Rust holds is a file, not a name

The architecture review of 2026-12-30 (candidate #2) found that point 3 compared the shown book with the clicked one by file name alone. A file replaced on disk, or one of the same name in a newly chosen folder, reopened as the old text and saved its position in the old record, even after a Rescan.

- A reopen needs the same library folder setting, file name, size and modified time (`isSameFile`). The check that ignores a second click uses the same rule. Anything else is a full open.
- The fingerprint is not the test: it covers the size and the first 64 KB, so an edit further in that keeps the size would pass.
- An encoding the reader chose belongs to the file it was chosen for. A changed file has its own detected.
- **Declined: asking the disk on every reopen.** It would notice a replaced file without a Rescan, but it adds a Rust command and a wait to a timed path, and the shelf would still list the old file. Rescan stays the one way the Reader learns of a change. Until then the old text is shown and its position goes to the old record, so nothing is mixed.
