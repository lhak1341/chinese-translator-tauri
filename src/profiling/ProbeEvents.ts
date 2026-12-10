/**
 * The probe events that `summarize` (`scripts/profile-gate.mjs`) turns into the rows
 * `--gate` judges. A frame event the gate does not recognise would read as "no long frame",
 * which is a pass, so a rename on one side alone has to fail: in the probe it is a type error
 * (`type-check`); in the gate it fails `profileGate.test.ts`, whose events are built from
 * these types (the type ratchet does not count errors in `scripts/`).
 */

interface EngineCallFields {
  chars: number;
  waitMs: number;
  runMs: number;
}

/** The fields `summarize` reads, and those logged beside them, by event kind. */
export interface SummarizedFields {
  /** A step's text showed, or (`ms: null`) never did. */
  shown: { label: string; ms: number | null; timedOut: boolean };
  scrolled: { px: number; frames: number; pendingFrames: number };
  mounted: { ms: number | null };
  longFrame: { ms: number };
  commit: { id: string; phase: string; ms: number };
  chunk: EngineCallFields;
  gloss: EngineCallFields;
  outline: EngineCallFields;
}

/**
 * Every other kind the probe logs. A closed list, so a renamed kind above cannot pass as one
 * of these.
 */
export type OtherKind =
  | 'bootSkipped'
  | 'click'
  | 'config'
  | 'done'
  | 'error'
  | 'forcedRead'
  | 'forcedReadTotal'
  | 'pageError'
  | 'rebuild'
  | 'resize'
  | 'rowInsert'
  | 'warm';

interface Logged<K extends string> {
  /** Whole ms since page load, when the event was logged. */
  t: number;
  /** The step it was logged in: a label, or `<label>-back` or `<label>-after`. */
  step: string;
  kind: K;
}

/** One line of a run's `.ndjson`. */
export type LoggedEvent =
  | { [K in keyof SummarizedFields]: Logged<K> & SummarizedFields[K] }[keyof SummarizedFields]
  | Logged<OtherKind>;
