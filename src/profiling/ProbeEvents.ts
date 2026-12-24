/**
 * The probe events that `scripts/profile-summary.mjs` turns into the rows `profile:reader`
 * prints and `--gate` judges. An event or field the summary does not recognise reads as "no
 * long frame", a pass, or as a wrong figure, so a rename on one side alone has to fail: in the
 * probe it is a type error (`type-check`); in the summary it fails `profileGate.test.ts` or
 * `profileSummary.test.ts`, whose events are built from these types (the type ratchet does not
 * count errors in `scripts/`).
 */

interface EngineCallFields {
  chars: number;
  waitMs: number;
  runMs: number;
}

/** The fields of every kind `profile:reader` reads, and those logged beside them. */
export interface EventFields {
  /** A step's text showed, or (`ms: null`) never did. */
  shown: { label: string; ms: number | null; timedOut: boolean };
  scrolled: { px: number; frames: number; pendingFrames: number };
  mounted: { ms: number | null };
  longFrame: { ms: number };
  commit: { id: string; phase: string; ms: number };
  chunk: EngineCallFields;
  gloss: EngineCallFields;
  outline: EngineCallFields;
  /** The native engine's call for a Reader window, logged when its answer arrives. Its other
   * calls (titles, previews) are not logged. */
  window: EngineCallFields;
  click: { label: string; book: string };
  /** One walk of a panel's row positions, `rows` long: from row `from` to the last. */
  rebuild: {
    panel: string;
    rows: number;
    from: number;
    count: number;
    ms: number;
    inResize: boolean;
  };
  /** One ResizeObserver delivery, with the rebuilds that ran inside it. */
  resize: {
    /** `other` outside the Reader's panels. */
    panel: string;
    target?: string;
    entries: number;
    ms: number;
    rebuilds: number;
    rebuildRows: number;
    rebuildMs: number;
  };
  forcedRead: {
    api: string;
    ms: number;
    styleMs: number;
    layoutMs: number;
    nodes: number;
    /** JavaScriptCore frames, `name@url:line:column`, the read itself first. */
    stack: string[];
    target?: string;
    panel?: string | null;
    /** The rest describe what dirtied the style (`--watch`); no table reads them. */
    previous?: string;
    staged?: unknown;
    side?: unknown;
    rootAfterMs?: number;
    writes?: unknown;
  };
  error: { message: string };
  bootSkipped: { reason: string; open: string | null };
}

/**
 * Every other kind the probe logs. A closed list, so a renamed kind above cannot pass as one
 * of these.
 */
export type OtherKind = 'config' | 'done' | 'forcedReadTotal' | 'pageError' | 'rowInsert' | 'warm';

interface Logged<K extends string> {
  /** Whole ms since page load, when the event was logged. */
  t: number;
  /** The step it was logged in: a label, or `<label>-back` or `<label>-after`. */
  step: string;
  kind: K;
}

/** One line of a run's `.ndjson`. */
export type LoggedEvent =
  { [K in keyof EventFields]: Logged<K> & EventFields[K] }[keyof EventFields] | Logged<OtherKind>;
