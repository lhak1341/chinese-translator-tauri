import type { NativeTranslation } from '../types/NativeEngineTypes';
import { yieldFrame } from './frameYield';
import { readNativeLines, windowText } from './reader/NativeLines';
import type { NativeLine, SentLine } from './reader/NativeLines';

/** The first request of a run: about what the three panels show. Each later one is twice as long,
 * since every landing lays the whole text out again, up to a length that still stops soon. */
const FIRST_CHARS = 2_000;
const MOST_CHARS = 32_000;

export interface NativeDocumentInputs {
  text: string;
  /** The newest index the app knows of. A line made with an older one is translated again. */
  indexVersion: number;
  /** The tab is shown, on this engine, an index is built, and the text can be translated. */
  isEnabled: boolean;
}

export interface NativeDocumentSnapshot {
  /** The text's lines. The same array for as long as the text is the same. */
  lines: readonly string[];
  /** Each line's translation, by its place in `lines`; a hole where there is none yet. */
  translated: readonly (NativeLine | undefined)[];
  isTranslating: boolean;
}

export interface NativeDocumentDeps {
  translateWindow: (text: string) => Promise<NativeTranslation>;
  /** The topmost line on screen, asked before each request. */
  topLine: () => number;
  /** Every line is translated, this many ms after the run began. */
  onTranslated: (ms: number) => void;
  /** The run has ended. What was not translated is asked for by the next change of an input. */
  onFailed: (cause: unknown) => void;
}

/**
 * The Translator's text on the native engine: the whole of it, a request at a time, from the top of
 * the screen down and then the lines above.
 *
 * Lines are the unit, as in the Reader's `NativeWindowFiller`: a line reads the same whatever is
 * sent with it. One run goes at a time. A new text, a new index, `stop` and a hidden tab end it,
 * and what its request returns after that is dropped. A line keeps its old translation until the
 * new one lands.
 */
export class NativeDocument {
  private readonly listeners = new Set<() => void>();
  private snapshot: NativeDocumentSnapshot = { lines: [], translated: [], isTranslating: false };
  private inputs: NativeDocumentInputs = { text: '', indexVersion: 0, isEnabled: false };
  /** The run in progress. A run that is no longer this one lands nothing. */
  private run: object | null = null;
  /** The user stopped it: it goes on with a new text, a new index or `resume`. */
  private isStopped = false;

  constructor(private readonly deps: NativeDocumentDeps) {}

  getSnapshot = (): NativeDocumentSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  update(inputs: NativeDocumentInputs): void {
    const { text, indexVersion } = this.inputs;
    this.inputs = inputs;
    if (inputs.text !== text || inputs.indexVersion !== indexVersion) {
      this.end();
      this.isStopped = false;
    }
    if (inputs.text !== text) {
      const lines = inputs.text === '' ? [] : inputs.text.split(/\r\n|\r|\n/);
      this.set({ lines, translated: [] });
    }
    this.go();
  }

  stop = (): void => {
    this.isStopped = true;
    this.end();
  };

  /** Goes on after `stop` or a failure, when the same `text` is translated again. */
  resume = (text: string): void => {
    if (text !== this.inputs.text) return;
    this.isStopped = false;
    this.go();
  };

  /** What is still running lands nowhere. An `update` starts it again. */
  close(): void {
    this.end();
  }

  private go(): void {
    if (!this.inputs.isEnabled || this.isStopped) this.end();
    else if (this.run === null) void this.translate();
  }

  private end(): void {
    if (this.run === null) return;
    this.run = null;
    this.set({ isTranslating: false });
  }

  private async translate(): Promise<void> {
    let request = this.nextRequest(FIRST_CHARS);
    if (request.length === 0) return;
    const run = {};
    const isDropped = (): boolean => this.run !== run;
    const startedAt = performance.now();
    this.run = run;
    this.set({ isTranslating: true });
    try {
      for (let chars = FIRST_CHARS * 2; request.length > 0; chars *= 2) {
        const result = await this.deps.translateWindow(windowText(request));
        if (isDropped()) return;
        if (result.indexVersion < this.inputs.indexVersion) {
          throw new Error('The engine answered with an older index');
        }
        this.land(readNativeLines(request, result));
        request = this.nextRequest(Math.min(chars, MOST_CHARS));
        if (request.length === 0) break;
        // Lets the page draw, and a click or a new text in.
        await yieldFrame();
        if (isDropped()) return;
      }
      this.end();
      this.deps.onTranslated(performance.now() - startedAt);
    } catch (cause) {
      if (isDropped()) return;
      this.end();
      this.deps.onFailed(cause);
    }
  }

  /** The next lines to translate, up to `chars` characters but one line at least. */
  private nextRequest(chars: number): SentLine[] {
    const { lines, translated } = this.snapshot;
    const top = Math.min(Math.max(this.deps.topLine(), 0), lines.length);
    const request: SentLine[] = [];
    let left = chars;
    /** `false` once the request is full. */
    const add = (line: number): boolean => {
      const made = translated[line];
      if (made !== undefined && made.indexVersion >= this.inputs.indexVersion) return true;
      const text = lines[line];
      if (request.length > 0 && text.length > left) return false;
      request.push({ line, text });
      left -= text.length;
      return true;
    };
    for (let line = top; line < lines.length; line += 1) if (!add(line)) return request;
    for (let line = top - 1; line >= 0; line -= 1) if (!add(line)) return request;
    return request;
  }

  private land(landed: readonly NativeLine[]): void {
    const translated = [...this.snapshot.translated];
    for (const line of landed) translated[line.line] = line;
    this.set({ translated });
  }

  private set(next: Partial<NativeDocumentSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next };
    for (const listener of this.listeners) listener();
  }
}
