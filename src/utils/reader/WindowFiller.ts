import { planWindow } from './TranslationWindow';
import { EMPTY_PANEL_ROWS, projectPanelRows } from './PanelRows';
import type { PanelRowsSnapshot } from './PanelRows';
import { TranslationChunkCache } from './TranslationChunkCache';
import { fillPlan } from './WindowedTranslationFill';
import type { FillEngineCalls } from './WindowedTranslationFill';
import { logger } from '../logger';

/** Everything a plan depends on. Any change re-plans. */
export interface WindowFillerInputs {
  lineCount: number;
  /** Topmost line touching the viewport — the same anchor the reading position uses. */
  anchorLine: number;
  viewportLines: number;
  overscanLines: number;
  /** Must be stable; it reads through a ref, so new lines arrive as a new `update`, not a new function. */
  getLine: (index: number) => string | undefined;
  /** Bumped on every engine reinitialization; a change marks every cached chunk stale. */
  dictionaryVersion: number;
  /** Translation only runs while the engine is ready and the Reader is the visible tab. */
  isEnabled: boolean;
}

export interface WindowFillerSnapshot {
  /** The panel rows as of the last chunk landing or leaving (`projectPanelRows`). */
  rows: PanelRowsSnapshot;
  /** Increments whenever `rows` is re-projected. */
  version: number;
  /** True while a fill is in progress, for a quiet indicator rather than a blocking state. */
  isTranslating: boolean;
  /**
   * True once the lines on screen are fetched and translated and no chunk is queued or
   * running, from any plan. Unlike `!isTranslating`, it stays false before the first plan,
   * while disabled, while the lines on screen are still unfetched (a plan with nothing it
   * can plan), and while an older plan's chunk is still on the engine — the gaps between
   * plans that `isTranslating` reads as idle. Background work (outline titles) waits for it.
   */
  isSettled: boolean;
  /** How many times `isSettled` has turned true, so each settle is a new value. */
  settles: number;
}

/**
 * The Reader's Window Filler (GLOSSARY.md "Window Filler"): translates the region the reader
 * is in, on demand, as the anchor moves — the fill's whole lifecycle in one plain object.
 *
 * Each `update` re-plans: it prunes the cache to the keep band, plans the fetch band into
 * chunks nearest the anchor first (`TranslationWindow.ts`), and hands the missing ones to
 * `fillPlan` (`WindowedTranslationFill.ts`), which translates them one engine call at a time.
 * Rows are re-projected whenever a chunk lands or leaves.
 *
 * It owns the two staleness signals `fillPlan` takes, and they must stay two counters:
 * `generation` bumps on every plan ("is there a newer plan?", checked before starting a
 * chunk), `lifetime` bumps only on `dispose` ("has the cache stopped being trustworthy?",
 * checked after each await). Collapsing them orphaned a chunk's gloss on an ordinary anchor
 * move — see `fillPlan`'s doc comment and `src/utils/reader/CLAUDE.md`.
 *
 * `isTranslating` is cleared in exactly three places, all here: when an update cannot plan
 * (disabled, or no geometry yet), when a plan finds nothing missing (a fill abandoned by a
 * newer plan never reaches its own end, so the newer plan must clear it), and when the fill
 * of the newest plan ends. `isSettled` is the stricter signal background work waits for
 * (GLOSSARY.md "Window Filler"): it also needs the lines on screen fetched and every fill,
 * older ones included, ended.
 *
 * One book per instance: `BookReader` is keyed by fingerprint (ADR-050), so the cache never
 * holds another book's chunks. Nothing is written to disk.
 */
export class WindowFiller {
  private readonly engine: FillEngineCalls;
  private readonly cache: TranslationChunkCache;
  private readonly listeners = new Set<() => void>();
  private snapshot: WindowFillerSnapshot = {
    rows: EMPTY_PANEL_ROWS,
    version: 0,
    isTranslating: false,
    isSettled: false,
    settles: 0,
  };
  private generation = 0;
  private lifetime = 0;
  private disposed = false;
  /** The newest plan's own work is done and the lines on screen were all fetched for it. */
  private planDone = false;
  /** Fills that have not reached their end, the newest plan's or older ones' (a stale fill
   * still finishes the chunk it is on). */
  private activeFills = 0;
  /**
   * Keys of the chunks whose translation is on the engine and will land in this cache. A new
   * plan leaves them out: an anchor move during a chunk's call used to queue the same chunk
   * again behind it. Replaced, never cleared, when a dictionary version change or a dispose
   * means the calls in flight will land nowhere: those chunks are then planned again, and the
   * calls still running delete their keys from the set they were given.
   */
  private inFlight = new Set<string>();

  /**
   * `cache` is a starting cache to take over, the reopen's warm-up
   * (`ReaderWarmUp.ts`): its rows show from the first render, and the first `update` plans
   * none of its fresh chunks again. Its entries from an older dictionary version go stale at
   * that update, under the cache's own rule: still shown, translated again.
   */
  constructor(engine: FillEngineCalls, cache?: TranslationChunkCache) {
    this.engine = engine;
    this.cache = cache ?? new TranslationChunkCache();
    // Version 1, not 0: the rows already differ from the empty start, so a reader of
    // `version` (`contentVersion`) sees content from the first render.
    if (this.cache.size > 0) {
      this.snapshot = { ...this.snapshot, rows: projectPanelRows(this.cache.values()), version: 1 };
    }
  }

  getSnapshot = (): WindowFillerSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Re-plans against `inputs`, starting a fill for whatever the fetch band is missing. */
  update(inputs: WindowFillerInputs): void {
    if (this.disposed) return;
    const { lineCount, anchorLine, viewportLines, overscanLines, getLine, dictionaryVersion } =
      inputs;
    const cache = this.cache;
    if (cache.version !== dictionaryVersion) this.inFlight = new Set();
    // Invalidates without discarding: the page keeps the text it has until each chunk's
    // replacement arrives, rather than reverting to Chinese for the length of the refill.
    // Before the enabled check, so a reload that lands while the Reader is hidden still counts.
    cache.setVersion(dictionaryVersion);

    const generation = ++this.generation;
    if (!inputs.isEnabled || lineCount === 0 || viewportLines <= 0) {
      // Counts as a plan with nothing in it: a fill already running starts no further chunk
      // (the one in flight finishes, gloss included), so a hidden Reader stops calling the
      // engine the Translator tab now has. Until 2026-09-30 this returned before the bump, and
      // a fill kept going through its whole plan behind the other tab.
      this.planDone = false;
      this.setTranslating(false);
      return;
    }
    const lifetime = this.lifetime;
    const isStale = (): boolean => this.generation !== generation;
    // `dictionaryVersion` belongs here too: a reload must not let a chunk's result land
    // against dictionaries no longer in force.
    const isAbandoned = (): boolean =>
      this.lifetime !== lifetime || cache.version !== dictionaryVersion;

    const { keep, chunks, screen } = planWindow(
      { anchorLine, viewportLines, overscanLines, lineCount },
      getLine
    );
    if (cache.prune(keep).length > 0) this.rebuild();

    const inFlight = this.inFlight;
    const missing = chunks.filter((chunk) => !cache.isFresh(chunk.key) && !inFlight.has(chunk.key));
    // A paragraph with an unfetched line in it or on either side is skipped, not planned
    // (`planChunks`), so "nothing missing" on such a screen means "not yet", not "done": the
    // screen's paragraphs and the line beyond each end must all be fetched.
    const screenFetched = isRangeFetched(getLine, screen.start - 1, screen.end + 1, lineCount);
    if (missing.length === 0) {
      this.planDone = screenFetched;
      this.setTranslating(false);
      return;
    }

    this.planDone = false;
    this.activeFills += 1;
    this.setTranslating(true);
    void (async () => {
      try {
        for await (const event of fillPlan(
          cache,
          missing,
          getLine,
          this.engine,
          isStale,
          isAbandoned,
          inFlight
        )) {
          if (event.type === 'skipped') {
            // Isolated, not fatal: the chunk stays un-translated and retries the next time
            // planning re-runs, without a banner and without blocking the rest of the window.
            logger.error('Failed to translate a reader chunk:', event.cause);
            continue;
          }
          this.rebuild();
        }
      } finally {
        this.activeFills -= 1;
        if (this.generation === generation) {
          this.planDone = screenFetched;
          this.setTranslating(false);
        } else {
          this.publishStatus();
        }
      }
    })();
  }

  /**
   * Lifts a `dispose()`. StrictMode runs the hook's cleanup and then its setup again on this
   * same instance in dev, so without it every later `update` is ignored and the Reader stays
   * Chinese in `tauri:dev` only. A fill the dispose abandoned stays abandoned: `lifetime` moved.
   */
  open(): void {
    this.disposed = false;
  }

  /** Abandons any fill still running: the chunk in flight still resolves, and lands nowhere. */
  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.lifetime += 1;
    this.inFlight = new Set();
    this.planDone = false;
    this.publishStatus();
  }

  private rebuild(): void {
    if (this.disposed) return;
    this.set({
      rows: projectPanelRows(this.cache.values()),
      version: this.snapshot.version + 1,
    });
  }

  private setTranslating(isTranslating: boolean): void {
    this.publishStatus(isTranslating);
  }

  /** Publishes `isTranslating` and `isSettled` together, notifying only on a change. */
  private publishStatus(isTranslating = this.snapshot.isTranslating): void {
    const isSettled = !this.disposed && this.planDone && this.activeFills === 0;
    const { snapshot } = this;
    if (snapshot.isTranslating === isTranslating && snapshot.isSettled === isSettled) return;
    const settles = isSettled && !snapshot.isSettled ? snapshot.settles + 1 : snapshot.settles;
    this.set({ isTranslating, isSettled, settles });
  }

  private set(next: Partial<WindowFillerSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }
}

/** Whether every line in `[start, end)`, clamped to the book, has been fetched. */
function isRangeFetched(
  getLine: (index: number) => string | undefined,
  start: number,
  end: number,
  lineCount: number
): boolean {
  for (let line = Math.max(0, start); line < Math.min(end, lineCount); line++) {
    if (getLine(line) === undefined) return false;
  }
  return true;
}
