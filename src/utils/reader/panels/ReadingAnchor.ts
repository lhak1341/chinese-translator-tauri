import type { ReadingPosition } from '../../../types/ReaderTypes';
import { logger } from '../../logger';
import { countVisibleLines, nextViewportLines } from '../TranslationWindow';

/**
 * The Reader's one answer to "where is the reader": see GLOSSARY.md, "Reading Anchor".
 *
 * No React: `useReadingAnchor` adapts it. Time, frames and storage are injected, so every timing
 * rule here is testable with a hand-driven clock.
 */

/**
 * How long after the last movement the position is written to disk. Not per scroll tick, which
 * would be dozens of writes a second.
 *
 * This and the longest wait below are all that protects the position when the app ends: Cmd-Q,
 * Dock > Quit, a logout and a crash send the page no event to save on.
 */
const POSITION_IDLE_MS = 300;

/** The longest a moved position stays unwritten while the reader keeps scrolling, which
 * restarts the idle wait each time. */
const POSITION_MAX_WAIT_MS = 1500;

/** Frames a restore on open retries for, after its first, while the panel has no layout yet. */
const RESTORE_RETRY_FRAMES = 10;

/**
 * How long the refill must stay quiet before a re-anchor ends.
 *
 * The refill lands in pieces, and each one moves the rows below it, so one restore is not enough.
 * A bare `!isTranslating` would end the re-anchor too soon: it is also true in the gap between two
 * plans (#82).
 */
const REFILL_SETTLE_MS = 250;

/**
 * How long the refill is given to start before its quiet counts as finished. The anchor is captured
 * before the fill has planned anything, so at first the refill is idle only because nothing has
 * started.
 */
const REFILL_GRACE_MS = 1500;

/**
 * The hard ceiling on a re-anchor, for a fill that never settles, such as an engine erroring on
 * every call. Generous, because the reader's own first input ends a re-anchor at once.
 */
const REANCHOR_CEILING_MS = 15000;

/** Not zero, because the browser may round `scrollTop`. */
const IN_PLACE_TOLERANCE_PX = 1;

/** Pressing one of these alone is not navigation, so it must not end a re-anchor. */
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/** Assumed until the viewport has been measured once. */
export const DEFAULT_VIEWPORT_LINES = 30;

interface VirtualItem {
  index: number;
  start: number;
  size: number;
}

export interface RestoreTarget {
  scrollToIndex: (index: number, options?: { align?: 'start' }) => void;
  getVirtualItems: () => VirtualItem[];
}

export type AnchorVirtualizer = RestoreTarget;

export interface ReadingAnchorInputs {
  /** The scroll master: the panel the anchor is measured on and restored to. */
  master: {
    scrollRef: { readonly current: HTMLElement | null };
    virtualizer: AnchorVirtualizer;
  };
  /**
   * Throw away every panel's row heights and read the rows on screen again. The anchor touches the
   * followers only here: otherwise they follow the master through the panel sync.
   */
  relayout: () => void;
  lineCount: number;
  /**
   * Whether the refill, which is what moves rows, is running. A function because the re-anchor loop
   * reads it each frame.
   */
  isRefilling: () => boolean;
}

export interface ReadingAnchorSnapshot {
  /** The anchor's line: what the chapter strip shows and the translation window centres on. */
  anchorLine: number;
  /** Lines the master's viewport holds. Small changes are not adopted (`nextViewportLines`). */
  viewportLines: number;
}

export interface ReadingAnchorDeps {
  persist: (fingerprint: string, position: ReadingPosition) => Promise<void>;
  now?: () => number;
  timers?: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  };
  frames?: {
    request: (fn: () => void) => number;
    cancel: (id: number) => void;
  };
}

/**
 * The topmost line touching the viewport, plus how far scrolled into it (0..1). Not a pixel
 * `scrollTop`: total document height is an estimate that shifts as rows are measured, so a pixel
 * offset from one session means nothing in the next.
 *
 * A blank line has no height, so it shares its start with the row below it: the last row at a start
 * is the one on screen.
 */
export function computeAnchor(
  scrollTop: number,
  virtualItems: VirtualItem[]
): ReadingPosition | null {
  let anchor: VirtualItem | null = null;
  for (const item of virtualItems) {
    if (item.start <= scrollTop && (!anchor || item.start >= anchor.start)) {
      anchor = item;
    }
  }
  if (!anchor) {
    return virtualItems.length > 0 ? { line: virtualItems[0].index, fraction: 0 } : null;
  }
  const fraction =
    anchor.size > 0 ? Math.max(0, Math.min(1, (scrollTop - anchor.start) / anchor.size)) : 0;
  return { line: anchor.index, fraction };
}

/**
 * One restore attempt: scroll to the line, then nudge by the fraction if its row is rendered. As
 * rows measure, the virtualizer re-aims at the line's top and drops the fraction (#84), so one
 * attempt does not hold the place. Returns `false` (retry) only while the scroll element has no
 * layout yet.
 */
export function tryRestorePosition(
  scrollEl: HTMLElement | null,
  virtualizer: RestoreTarget,
  lineCount: number,
  position: ReadingPosition
): boolean {
  if (!scrollEl || scrollEl.clientHeight === 0) return false;
  if (lineCount === 0) return true;

  const line = Math.max(0, Math.min(position.line, lineCount - 1));
  virtualizer.scrollToIndex(line, { align: 'start' });

  if (position.fraction > 0) {
    const item = virtualizer.getVirtualItems().find((candidate) => candidate.index === line);
    if (item) {
      scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop + position.fraction * item.size);
    }
  }
  return true;
}

/**
 * Whether the reader is already where the re-anchor wants them. The loop runs every frame for as
 * long as the refill does, and most frames change nothing. Restoring anyway is not free:
 * `scrollToIndex` writes `scrollTop`, and the `scroll` event that follows re-renders three
 * virtualized panels.
 */
function isAnchorInPlace(
  scrollEl: HTMLElement | null,
  virtualizer: RestoreTarget,
  captured: ReadingPosition
): boolean {
  if (!scrollEl) return false;
  // By pixels, not by line: a position saved on a blank line is in place although `computeAnchor`
  // answers the row below it.
  const row = virtualizer.getVirtualItems().find((item) => item.index === captured.line);
  if (!row) return false;
  const target = row.start + captured.fraction * row.size;
  return Math.abs(scrollEl.scrollTop - target) < IN_PLACE_TOLERANCE_PX;
}

const DETACHED_INPUTS: ReadingAnchorInputs = {
  master: {
    scrollRef: { current: null },
    virtualizer: { scrollToIndex: () => {}, getVirtualItems: () => [] },
  },
  relayout: () => {},
  lineCount: 0,
  isRefilling: () => false,
};

export class ReadingAnchor {
  readonly #persist: ReadingAnchorDeps['persist'];
  readonly #now: () => number;
  readonly #timers: NonNullable<ReadingAnchorDeps['timers']>;
  readonly #frames: NonNullable<ReadingAnchorDeps['frames']>;

  #inputs: ReadingAnchorInputs = DETACHED_INPUTS;
  #fingerprint: string | null = null;
  #isActive = false;

  /** `null` until the first measurement, jump or restore, and again after a close. */
  #anchor: ReadingPosition | null = null;
  #snapshot: ReadingAnchorSnapshot = { anchorLine: 0, viewportLines: DEFAULT_VIEWPORT_LINES };
  readonly #listeners = new Set<() => void>();

  /** Set by a jump or a restore, consumed by the very next measurement: see `scrollToLine`. */
  #skipNextMeasure = false;

  #pending: ReadingPosition | null = null;
  /** When the oldest unwritten movement happened, or `null` with nothing pending. */
  #pendingSince: number | null = null;
  #writeTimer: unknown = null;

  #restoreFrame: number | null = null;
  #reanchorFrame: number | null = null;

  /** Row heights changed while the Reader was hidden; fix them when it is shown. */
  #relayoutOnReturn = false;
  #reanchorOnReturn = false;

  constructor(deps: ReadingAnchorDeps) {
    this.#persist = deps.persist;
    this.#now = deps.now ?? Date.now;
    this.#timers = deps.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    this.#frames = deps.frames ?? {
      request: (fn) => requestAnimationFrame(fn),
      cancel: (id) => cancelAnimationFrame(id),
    };
  }

  /** Called on every render with whatever the Reader has now. */
  setInputs(inputs: ReadingAnchorInputs): void {
    this.#inputs = inputs;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): ReadingAnchorSnapshot => this.#snapshot;

  open(fingerprint: string, initialPosition: ReadingPosition | null): void {
    this.#fingerprint = fingerprint;
    if (initialPosition) this.#restoreOnOpen(initialPosition);
  }

  /** Write what is pending under this book's fingerprint and drop everything scheduled for it. */
  close(): void {
    void this.#flush();
    this.#cancelFrame(this.#restoreFrame);
    this.#restoreFrame = null;
    this.#stopReanchor();
    this.#relayoutOnReturn = false;
    this.#reanchorOnReturn = false;
    this.#anchor = null;
    this.#skipNextMeasure = false;
    this.#fingerprint = null;
  }

  /**
   * Whether the Reader is the visible tab. Every tab stays mounted across a switch, so this is the
   * only signal that reading stopped or resumed.
   */
  setActive(isActive: boolean): void {
    if (isActive === this.#isActive) return;
    this.#isActive = isActive;
    if (!isActive) {
      void this.#flush();
      return;
    }
    const relayout = this.#relayoutOnReturn;
    const reanchor = this.#reanchorOnReturn;
    this.#relayoutOnReturn = false;
    this.#reanchorOnReturn = false;
    if (relayout) this.#inputs.relayout();
    if (relayout || reanchor) this.#startReanchor();
    // Nothing to put back, so the anchor follows the view: rows may have resized while hidden
    // (a window resize), and those measurements were not taken. Not on the mount, whose first
    // measurement belongs to the open.
    else if (this.#anchor) this.#measure(!this.#isHeld());
  }

  /** Never rejects: a failed write is logged. */
  #flush(): Promise<void> {
    if (this.#writeTimer !== null) {
      this.#timers.clear(this.#writeTimer);
      this.#writeTimer = null;
    }
    this.#pendingSince = null;
    const pending = this.#pending;
    const fingerprint = this.#fingerprint;
    this.#pending = null;
    if (!pending || fingerprint === null) return Promise.resolve();
    return this.#persist(fingerprint, pending).catch((cause: unknown) => {
      logger.error('Failed to save reading position:', cause);
    });
  }

  onScroll(): void {
    // Until the restore on open has landed, the reader is wherever the first layout left them
    // (the top), not where they were: measuring that would queue it over the saved position.
    // While a re-anchor holds the reader on the captured anchor, every scroll is either its own
    // correction or the rows settling under it, so the anchor is the captured one, not what a
    // half-measured layout reads; the reader's own input ends the re-anchor first.
    const anchor = this.#measure(!this.#isHeld());
    if (anchor) this.#queueWrite(anchor);
  }

  /**
   * The rendered range changed, by the reader's scroll or by the first paint, a window resize or
   * a row growing as its translation lands. Measured and published, not written: `onScroll` writes
   * the reader's own movement. Held as in `onScroll`: rows landing during a re-anchor would
   * otherwise become the anchor, and the next edit would put the reader there.
   */
  onRangeChange(): void {
    this.#measure(!this.#isHeld());
  }

  /**
   * Every programmatic jump goes through here, never a bare `scrollToIndex`.
   *
   * The anchor is set here, not left to the next measurement: the scroll event this fires can be
   * measured against the *pre*-jump range, which leaves the anchor one jump behind, and a
   * key-repeated `]` then recomputes the chapter it just jumped to.
   *
   * The next measurement's anchor is thrown away. The line jumped to has only been estimated, and
   * once it and the rows above it measure (translated Vietnamese often wraps taller), the same
   * `scrollTop` falls on an earlier line, even before the chapter header just jumped to. One skip
   * is enough: by the measurement after that one the settling has already happened.
   *
   * `align: 'start'` makes fraction 0 right without measuring, and it is what gets written even if
   * the reader then stays put.
   */
  scrollToLine(line: number): void {
    this.#inputs.master.virtualizer.scrollToIndex(line, { align: 'start' });
    const anchor = { line, fraction: 0 };
    this.#anchor = anchor;
    this.#publish({ anchorLine: line });
    this.#skipNextMeasure = true;
    this.#queueWrite(anchor);
  }

  /** The anchor's line as of right now, not as of the last render — for a key-repeated
   * `]` that fires before React has re-rendered from the previous press. */
  readLine(): number {
    return this.#anchor?.line ?? this.#snapshot.anchorLine;
  }

  /** A dictionary reload or edit landed: every row is about to be re-translated at a new height. */
  engineReloaded(): void {
    if (!this.#isActive) {
      this.#reanchorOnReturn = true;
      return;
    }
    this.#startReanchor();
  }

  appearanceChanged(): void {
    if (!this.#isActive) {
      // Deferred to the return, where the restore can act on a visible panel. (A hidden tab
      // is `visibility: hidden`: its rows keep their layout, and their ResizeObservers report
      // the new heights meanwhile.)
      this.#relayoutOnReturn = true;
      return;
    }
    this.#inputs.relayout();
    // Held, not restored once (#84): the virtualizer re-aims at the line's top as the rows
    // around it measure, which drops the fraction, and the scroll that makes would be saved.
    this.#startReanchor();
  }

  /** The reader touched the controls: a re-anchor in progress hands the view back. */
  userInput(event: { type: string; key?: string }): void {
    if (event.type === 'keydown' && event.key !== undefined && MODIFIER_KEYS.has(event.key)) {
      return;
    }
    this.#stopReanchor();
  }

  /**
   * Whether no measurement may set the anchor: a restore or a re-anchor owns it, or the Reader
   * is hidden. Nobody scrolls a hidden Reader, but its rows still resize, and measuring that
   * walks the anchor off the line it is about to be put back on (#84).
   */
  #isHeld(): boolean {
    return !this.#isActive || this.#restoreFrame !== null || this.#reanchorFrame !== null;
  }

  /**
   * One geometry read of the master, two outputs: the viewport line count, and the anchor unless it
   * is held or skipped.
   */
  #measure(trackAnchor = true): ReadingPosition | null {
    const scrollEl = this.#inputs.master.scrollRef.current;
    if (!scrollEl) return null;
    const rows = this.#inputs.master.virtualizer.getVirtualItems();
    const visible = countVisibleLines(rows, scrollEl.scrollTop, scrollEl.clientHeight);
    const viewportLines = nextViewportLines(this.#snapshot.viewportLines, visible);

    const skip = this.#skipNextMeasure;
    this.#skipNextMeasure = false;
    const anchor = skip || !trackAnchor ? null : computeAnchor(scrollEl.scrollTop, rows);
    if (anchor) this.#anchor = anchor;
    this.#publish(anchor ? { viewportLines, anchorLine: anchor.line } : { viewportLines });
    return anchor;
  }

  #publish(change: Partial<ReadingAnchorSnapshot>): void {
    const next = { ...this.#snapshot, ...change };
    if (
      next.anchorLine === this.#snapshot.anchorLine &&
      next.viewportLines === this.#snapshot.viewportLines
    ) {
      return;
    }
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }

  #queueWrite(position: ReadingPosition): void {
    const now = this.#now();
    this.#pending = position;
    this.#pendingSince ??= now;
    const untilLongestWait = this.#pendingSince + POSITION_MAX_WAIT_MS - now;
    if (this.#writeTimer !== null) this.#timers.clear(this.#writeTimer);
    this.#writeTimer = this.#timers.set(
      () => {
        this.#writeTimer = null;
        void this.#flush();
      },
      Math.max(0, Math.min(POSITION_IDLE_MS, untilLongestWait))
    );
  }

  #restoreOnOpen(position: ReadingPosition): void {
    this.#cancelFrame(this.#restoreFrame);
    const attempt = (attemptsLeft: number): void => {
      this.#restoreFrame = this.#frames.request(() => {
        this.#restoreFrame = null;
        const { master, lineCount } = this.#inputs;
        const done = tryRestorePosition(
          master.scrollRef.current,
          master.virtualizer,
          lineCount,
          position
        );
        if (!done && attemptsLeft > 0) attempt(attemptsLeft - 1);
        if (done && lineCount > 0) {
          this.#adoptRestored(position, lineCount);
          this.#startReanchor();
        }
      });
    };
    attempt(RESTORE_RETRY_FRAMES);
  }

  /**
   * Take the saved position as the anchor without measuring it, because the restore's own scroll
   * event has the flaw described at `scrollToLine`, and without writing it, because it is already
   * on disk.
   *
   * One skip is not enough on open (#72): the rows above the restored line measure over the next
   * frames, usually taller than estimated, so the same `scrollTop` falls lines earlier. The caller
   * therefore re-anchors on the restored position until the first fill settles.
   */
  #adoptRestored(position: ReadingPosition, lineCount: number): void {
    const line = Math.max(0, Math.min(position.line, lineCount - 1));
    this.#anchor = { line, fraction: position.fraction };
    this.#publish({ anchorLine: line });
    this.#skipNextMeasure = true;
  }

  /**
   * Each frame until the refill has stopped moving rows, put the captured anchor back if it moved.
   * `scrollToIndex` reads the virtualizer's current geometry, so rows that grew above the anchor
   * cost nothing.
   */
  #startReanchor(): void {
    this.#stopReanchor();
    const captured = this.#anchor;
    if (!captured) return;

    const armedAt = this.#now();
    const ceiling = armedAt + REANCHOR_CEILING_MS;
    /** When the refill last went quiet, or `null` while it is working. */
    let quietSince: number | null = null;
    /** Whether a refill was ever seen — until then, quiet only means "not started". */
    let sawRefill = false;

    const step = (): void => {
      this.#reanchorFrame = null;
      const now = this.#now();
      if (now > ceiling) return;

      const { master, lineCount, isRefilling } = this.#inputs;
      if (isRefilling()) {
        sawRefill = true;
        quietSince = null;
      } else {
        quietSince ??= now;
      }
      const quietLongEnough = quietSince !== null && now - quietSince >= REFILL_SETTLE_MS;
      const believable = sawRefill || now - armedAt >= REFILL_GRACE_MS;
      if (quietLongEnough && believable) return;

      const scrollEl = master.scrollRef.current;
      if (!isAnchorInPlace(scrollEl, master.virtualizer, captured)) {
        tryRestorePosition(scrollEl, master.virtualizer, lineCount, captured);
      }
      this.#reanchorFrame = this.#frames.request(step);
    };
    step();
  }

  #stopReanchor(): void {
    this.#cancelFrame(this.#reanchorFrame);
    this.#reanchorFrame = null;
  }

  #cancelFrame(id: number | null): void {
    if (id !== null) this.#frames.cancel(id);
  }
}
