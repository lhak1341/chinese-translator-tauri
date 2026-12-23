/**
 * What the native engine sends (GLOSSARY.md "Native engine", ADR-121). Written by hand from
 * `src-tauri/src/engine/mod.rs` and `src-tauri/src/engine_index.rs`: change both sides together.
 */

/** UTF-16 code units, as JavaScript strings count. */
export interface NativeRange {
  start: number;
  end: number;
}

export interface NativeOrigin {
  dictionary: string;
  key: string;
}

export interface NativeVariable {
  letter: string;
  source: NativeRange;
  output: NativeRange | null;
  translation: string;
  origin: NativeOrigin | null;
  /** The entries inside a pattern that fills this variable; left out when there are none. */
  within?: NativeOrigin[];
}

export interface NativeSpan {
  /** Where it is in the text exactly as sent. */
  source: NativeRange;
  /** Where it is in the finished text; `null` when it is dropped. */
  output: NativeRange | null;
  kind:
    | 'pattern'
    | 'name'
    | 'phrase'
    | 'number'
    | 'character'
    | 'punctuation'
    | 'untranslated'
    | 'plain';
  /** As written in the dictionary (`lượng` for 两 after a number aside); `null` when the source text stands unchanged. */
  translation: string | null;
  /** `null` when no dictionary entry made it. */
  origin: NativeOrigin | null;
  /** Patterns only. */
  variables: NativeVariable[];
}

/** Which readings a request asks for. */
export type NativeReadings = 'both' | 'characterOnly';

/** Finished text, and spans that cover every source character exactly once, in order. */
export interface NativeReading {
  text: string;
  spans: NativeSpan[];
}

export interface NativeTranslation {
  /** The index it was made with: a result older than the last rebuild's version is stale. */
  indexVersion: number;
  /** `null` when only the character-only reading was asked for. */
  full: NativeReading | null;
  characterOnly: NativeReading;
}

export interface EngineIndexRebuilt {
  indexVersion: number;
  /** Dictionaries whose file cannot be read; the index does without them. */
  unread: string[];
  /** Why the new entries have no word counts, when they could not be counted. */
  countError: string | null;
}
