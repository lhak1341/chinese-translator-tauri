# src/utils/reader/panels — Gotchas

Where the reader is, and how the three panels scroll and size their rows. The hooks over these modules are in `src/hooks/`. After changing row measuring or the anchor's restore, run the open's gate ([`../CLAUDE.md`](../CLAUDE.md), "Timing or reproducing a Reader change").

## The reading anchor

- **A blank line is a row of zero height, so several rows can start at one offset.** Anything that turns an offset into a row takes the last one (`computeAnchor`, `anchorAtOffset`), and anything that asks whether a row is in place compares pixels, not line numbers: taking the first lost the place in a paragraph and sent `]` back to the same chapter.
- **The anchor is `computeAnchor`'s line, never the virtualizer's first row**, which is up to `OVERSCAN_ROWS` above the screen. `firstIndex`/`lastIndex` only say that the rendered range moved, and what to prefetch.
- **A programmatic scroll's own `scroll` event is never the reader moving.** Saving what it measures walks the position back on every open (#72). Go through `scrollToLine` or the restore in `ReadingAnchor`; a bare `scrollToIndex` skips their guards.
- **Hold a place inside a line; never restore it once.** After `scrollToIndex` the virtualizer re-aims at the line's top as rows measure, which drops the fraction (#84). Anything that changes row heights goes through `#startReanchor`.
- **Do not add a save on exit; shorten the waits in `ReadingAnchor` instead.** Cmd-Q reaches no window event, and a listener on the window's close request stops the close until the page destroys the window itself, which our capabilities do not allow.
- **No `wheel` listener on `window` or `document`** (`src/components/CLAUDE.md`, WebKit; #87). It is a React `onWheel` on the reading surface, so a wheel elsewhere does not end a re-anchor (accepted, #89).

## Cross-panel sync is line-indexed and one-way

- **Only the master drives, and nothing writes it.** A follower's echo is recognized by offset, not timing; any other follower scroll is pulled back with `resync()`.
- **Follower offsets are written from the scroll handler, not from `ReadingAnchor`**, which may arrive late.

## Row heights

- **An estimate reads Appearance's numbers off the element** (`useColumnMetrics`) and scales with the line's length (`estimateRowSize`), never a fixed height. Row spacing is `padding`: resize observations leave out margins.
- **Relayout through `remeasureRows`.** A bare `virtualizer.measure()` leaves mounted rows at their estimates, overlapping.
- **A row is measured only once its line is loaded** (#99, `ReaderPanel.measure.test.tsx`).
- **Never assign the virtualizer's `shouldAdjustScrollPositionOnItemSizeChange`**: it brings back one rebuild per resized row, about 2 s on a cold open (#79, `ResizeBatchRebuilds.test.ts`).
- **Test against a real `Virtualizer`, not a mock that records calls**; mocks passed while rows overlapped. Put blank (zero-height) rows in a fixture about positions: evenly sized rows hid the anchor bug above. Copy the setup in `RowRemeasure.test.ts`, whose header lists the traps, or `ReadingAnchor.relayout.test.ts` when scroll events and frames matter.
