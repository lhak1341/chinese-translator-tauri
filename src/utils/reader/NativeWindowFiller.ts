import type { NativeTranslation } from '../../types/NativeEngineTypes';
import { logger } from '../logger';
import { holdFrameBudget, rafFramePacing, type FramePacing } from './FramePacing';
import { readNativeLines, windowText } from './NativeLines';
import type { NativeLine, SentLine } from './NativeLines';
import { computeBands, isBlankLine } from './TranslationWindow';
import type { BandGeometry, LineRange } from './TranslationWindow';

/** Everything a plan depends on. Any change re-plans. */
export interface NativeWindowInputs extends BandGeometry {
  /** Must be stable; it reads through a ref, so new lines arrive as a new `update`. */
  getLine: (index: number) => string | undefined;
  /** The newest index the app knows of. A line made with an older one is translated again. */
  indexVersion: number;
  /** The Reader is on screen, on this engine, and an index is built. */
  isEnabled: boolean;
}

export interface NativeWindowSnapshot {
  /** The translated lines, by file line. Replaced whole whenever one lands or leaves. */
  lines: ReadonlyMap<number, NativeLine>;
  /** Increments with `lines`. */
  version: number;
  isTranslating: boolean;
  /** The lines on screen are fetched and no call is running (GLOSSARY.md "Window Filler"). */
  isSettled: boolean;
  /** How many times `isSettled` has turned true. */
  settles: number;
}

/** Translated lines kept outside the keep band before the oldest are dropped. */
const LINE_CAPACITY = 1000;

/**
 * The Window Filler over the native engine: fills the region the reader is in, all three panels at
 * once, with one engine call per plan.
 *
 * It keeps lines, not chunks: a line reads the same whatever is sent with it (`NativeLines.ts`), and
 * a whole window takes about 12 ms (#140), so nothing is gained by cutting it. The lines on screen
 * lead the request and land a frame ahead of the rest, so the first frame draws only them.
 *
 * Each landing holds the frame budget (`FramePacing.ts`): it draws rows in three panels, about
 * 30 ms with their layout, and an answer arrives at any point of a frame that may already be
 * measuring rows. Landing at once made frames of up to 86 ms on 8 of 12 opens (#178).
 *
 * A line already sent is not sent again until its call ends. An ordinary re-plan never drops a
 * result; a new index version and a dispose do, by replacing `inFlight`. A line with an old
 * translation keeps it until the new one lands.
 */
export class NativeWindowFiller {
  private readonly listeners = new Set<() => void>();
  private snapshot: NativeWindowSnapshot = {
    lines: new Map(),
    version: 0,
    isTranslating: false,
    isSettled: false,
    settles: 0,
  };
  private indexVersion = 0;
  private disposed = false;
  /** The lines a running call will land. Replaced when what it returns will be dropped. */
  private inFlight = new Set<number>();
  private calls = 0;
  /** The newest plan's inputs, and how many there have been. */
  private inputs: NativeWindowInputs | null = null;
  private plans = 0;
  private isEnabled = false;
  private screen: LineRange = { start: 0, end: 0 };
  private isScreenFetched = false;

  constructor(
    private readonly translateWindow: (text: string) => Promise<NativeTranslation>,
    private readonly pacing: FramePacing = rafFramePacing()
  ) {}

  getSnapshot = (): NativeWindowSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(inputs: NativeWindowInputs): void {
    if (this.disposed) return;
    this.inputs = inputs;
    this.plans += 1;
    const { getLine, lineCount, anchorLine, viewportLines, indexVersion } = inputs;
    if (indexVersion !== this.indexVersion) this.inFlight = new Set();
    this.indexVersion = indexVersion;
    this.isEnabled = inputs.isEnabled && lineCount > 0 && viewportLines > 0;
    if (!this.isEnabled) {
      this.publishStatus();
      return;
    }

    const { fetch, keep } = computeBands(inputs);
    this.prune(keep);
    const start = Math.max(anchorLine, fetch.start);
    this.screen = { start, end: Math.min(start + viewportLines, fetch.end) };

    this.isScreenFetched = true;
    const missing: SentLine[] = [];
    const want = (line: number): void => {
      const text = getLine(line);
      if (text === undefined) {
        if (this.isOnScreen(line)) this.isScreenFetched = false;
      } else if (!isBlankLine(text) && !this.isFresh(line) && !this.inFlight.has(line)) {
        missing.push({ line, text });
      }
    };
    // On screen, then below, then above from the nearest up.
    for (let line = start; line < fetch.end; line += 1) want(line);
    for (let line = start - 1; line >= fetch.start; line -= 1) want(line);

    if (missing.length > 0) void this.fill(missing);
    else this.publishStatus();
  }

  /** Lifts a `dispose()`: StrictMode runs a cleanup and then the setup again on one instance. */
  open(): void {
    this.disposed = false;
  }

  /** What is still running lands nowhere. */
  dispose(): void {
    this.disposed = true;
    this.isEnabled = false;
    this.inFlight = new Set();
    this.publishStatus();
  }

  private async fill(request: readonly SentLine[]): Promise<void> {
    const { inFlight, plans } = this;
    let hasFailed = false;
    const isDropped = (): boolean => this.inFlight !== inFlight;
    for (const { line } of request) inFlight.add(line);
    this.calls += 1;
    this.publishStatus();
    try {
      const result = await this.translateWindow(windowText(request));
      if (isDropped() || result.indexVersion < this.indexVersion) return;
      const landed = readNativeLines(request, result);
      await holdFrameBudget(this.pacing);
      if (isDropped()) return;
      const onScreen = landed.filter(({ line }) => this.isOnScreen(line));
      this.land(onScreen);
      if (onScreen.length === landed.length) return;
      if (onScreen.length > 0) {
        await this.pacing.yieldFrame();
        await holdFrameBudget(this.pacing);
      }
      if (isDropped()) return;
      const first = new Set(onScreen);
      this.land(landed.filter((line) => !first.has(line)));
    } catch (cause) {
      // The lines stay missing, so the next plan asks for them again.
      hasFailed = true;
      logger.error('Failed to translate a reader window:', cause);
    } finally {
      for (const { line } of request) inFlight.delete(line);
      this.calls -= 1;
      // A plan made meanwhile left these lines to this call, and may be the last for a while.
      if (hasFailed && !isDropped() && this.plans !== plans && this.inputs)
        this.update(this.inputs);
      else this.publishStatus();
    }
  }

  private isOnScreen(line: number): boolean {
    return line >= this.screen.start && line < this.screen.end;
  }

  private isFresh(line: number): boolean {
    const translated = this.snapshot.lines.get(line);
    return translated !== undefined && translated.indexVersion >= this.indexVersion;
  }

  private land(landed: readonly NativeLine[]): void {
    if (landed.length === 0) return;
    const lines = new Map(this.snapshot.lines);
    for (const translated of landed) {
      // Last in the map is the newest, which `prune` drops last.
      lines.delete(translated.line);
      lines.set(translated.line, translated);
    }
    this.set({ lines, version: this.snapshot.version + 1 });
  }

  private prune(keep: LineRange): void {
    let excess = this.snapshot.lines.size - LINE_CAPACITY;
    if (excess <= 0) return;
    const lines = new Map(this.snapshot.lines);
    for (const line of this.snapshot.lines.keys()) {
      if (excess === 0) break;
      if (line >= keep.start && line < keep.end) continue;
      lines.delete(line);
      excess -= 1;
    }
    if (lines.size === this.snapshot.lines.size) return;
    this.set({ lines, version: this.snapshot.version + 1 });
  }

  /** Notifies only on a change. */
  private publishStatus(): void {
    const { snapshot } = this;
    const isTranslating = this.isEnabled && this.inFlight.size > 0;
    const isSettled = this.isEnabled && this.isScreenFetched && this.calls === 0;
    if (snapshot.isTranslating === isTranslating && snapshot.isSettled === isSettled) return;
    const settles = isSettled && !snapshot.isSettled ? snapshot.settles + 1 : snapshot.settles;
    this.set({ isTranslating, isSettled, settles });
  }

  private set(next: Partial<NativeWindowSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }
}
