import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChapterHeader } from '../types/ReaderTypes';
import { OutlineBatchDeclinedError } from '../utils/reader/ReaderEngine';
import type { OutlineBatchCall } from '../utils/reader/ReaderEngine';
import { logger } from '../utils/logger';

/** Characters aimed at per batch — titles are short, so this still covers a dozen or more of
 * them per engine call, while a warm batch stays inside one 50 ms frame (500 took 57–116 ms
 * on 大唐双龙传, #82). A single header longer than this is its own batch and is not split:
 * that book's one 199-character header runs 47–52 ms at any target. */
const BATCH_TARGET_CHARS = 200;

/**
 * When title translation may run. The caller composes it (`BookReader`: an index built,
 * the Reader on screen, the Window Filler settled); this hook does not know the filler exists.
 */
export interface OutlineGate {
  /** `null` while titles must wait. Otherwise a value that changes each time the gate opens
   * again, so a declined batch is asked for again at the next opening even when
   * no render saw the gate shut in between. */
  opening: number | null;
  /** Read as a batch is sent: while this is false it does not run
   * (`OutlineBatchOptions.mayStart`). */
  isOpen: () => boolean;
}

export interface UseOutlineTranslationsOptions {
  headers: ChapterHeader[];
  /** The line of the chapter currently on screen, or `-1`. Missing titles nearest this
   * line translate first, so the one place a title is visible outside the panel — the
   * chapter-strip button — doesn't sit behind the rest of a long book's list. */
  priorityLine: number;
  /** One engine call, resolving to Vietnamese for a batch of chapter titles joined by
   * `\n`. Must be referentially stable. */
  translateBatch: OutlineBatchCall;
  /** Changes with the dictionaries; a change makes every cached title stale,
   * since each was translated against dictionaries that no longer apply. Stale titles keep
   * showing until their replacement lands — see the cache note in the hook body. */
  dictionaryVersion: number;
  /** Only translate while this is open, checked when a pass starts and again at each
   * batch's turn — so the outline never delays the text actually on screen. */
  gate: OutlineGate;
}

export interface OutlineTranslations {
  /** Vietnamese for this chapter's title, or `undefined` while it is still Chinese. A new
   * function each time titles land, so what was computed from the old answers runs again. */
  getTranslatedTitle: (line: number) => string | undefined;
  /** True while a fill is in progress, for a quiet indicator rather than a blocking state. */
  isTranslating: boolean;
}

/** Pack headers into batches of roughly `BATCH_TARGET_CHARS`, in the order given. */
function packBatches(headers: ChapterHeader[]): ChapterHeader[][] {
  const batches: ChapterHeader[][] = [];
  let current: ChapterHeader[] = [];
  let currentChars = 0;

  for (const header of headers) {
    const cost = header.title.length + 1; // the '\n' joiner counts too
    if (current.length > 0 && currentChars + cost > BATCH_TARGET_CHARS) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(header);
    currentChars += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * Splits one batch's translated text back into a title per header.
 *
 * The engine preserves the newlines it's given, so the common case is one line per header, but a
 * collapsed or inserted newline is folded into the last header rather than misattributing
 * every title after it.
 */
function assembleBatch(batch: ChapterHeader[], translatedText: string): Map<number, string> {
  const parts = translatedText.split('\n');
  const result = new Map<number, string>();
  const overflow = parts.length > batch.length;
  batch.forEach((header, index) => {
    if (overflow && index === batch.length - 1) {
      result.set(header.line, parts.slice(index).join(' '));
      return;
    }
    result.set(header.line, parts[index] ?? header.title);
  });
  return result;
}

/**
 * Translates chapter titles for the outline panel (and the chapter-strip button), on
 * demand, batched.
 *
 * Resembles the Window Filler's cache, with the same invalidation rule: a dictionary change
 * must not leave stale titles behind. A shared primitive was deliberately rejected, see
 * ADR-043.
 *
 * There are two staleness signals. **Stale** — any
 * re-run of the effect: a new priority, a page of headers, the gate shutting —
 * stops the loop before its *next* batch, but a batch already sent still lands. Only
 * **abandoned** — a different dictionary version since the batch was sent — discards a
 * result, because only then is it wrong rather than merely unprioritized.
 * Checking one generation counter after the `await` (what this did until 2026-09-26)
 * threw away a finished engine call on every re-plan; a single effect is no protection.
 *
 * One book per instance: `BookReader` is keyed by fingerprint, so the cache never holds
 * another novel's titles, and the book never needs to be an input here.
 */
export function useOutlineTranslations({
  headers,
  priorityLine,
  translateBatch,
  dictionaryVersion,
  gate,
}: UseOutlineTranslationsOptions): OutlineTranslations {
  const { opening } = gate;
  /** Read at a batch's turn, so the latest render's check, not the effect's. */
  const isGateOpenRef = useRef(gate.isOpen);
  isGateOpenRef.current = gate.isOpen;
  /**
   * Line → its translated title, stamped with the dictionary version that produced it.
   *
   * Any version but the current one is stale: re-translated at the next opportunity, and
   * shown meanwhile. Clearing the map on a reload instead — which is what this did — turned
   * every chapter title, and the chapter-strip button the reader is looking at, back into
   * Chinese until the whole list had been re-translated.
   */
  const cacheRef = useRef<Map<number, { title: string; version: number }>>(new Map());
  /** Line → the dictionary version a sent-but-unanswered batch is translating it against.
   * A re-plan skips these rather than asking the engine for the same titles twice. */
  const inFlightRef = useRef<Map<number, number>>(new Map());
  /** Read after an `await`, so it must reflect the latest render, not the latest effect. */
  const latestDictionaryVersionRef = useRef(dictionaryVersion);
  latestDictionaryVersionRef.current = dictionaryVersion;
  /** Bumped on every effect run: a loop whose generation is behind is stale. */
  const generationRef = useRef(0);
  /** The generation of the loop that owns `isTranslating`, or `null` when none is running. */
  const runningRef = useRef<number | null>(null);
  /** The cache, in a new wrapper each time titles land. */
  const [shown, setShown] = useState({ titles: cacheRef.current });
  const [isTranslating, setIsTranslating] = useState(false);

  // Stop a running loop when the reader goes away — on Back, and on every book switch,
  // since each book is its own instance.
  useEffect(() => {
    return () => {
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    // Before the early returns: the gate shutting must stop a running loop too.
    const generation = (generationRef.current += 1);
    if (opening === null || headers.length === 0) return;
    const inFlight = inFlightRef.current;
    const missing = headers.filter(
      (header) =>
        cacheRef.current.get(header.line)?.version !== dictionaryVersion &&
        inFlight.get(header.line) !== dictionaryVersion
    );
    if (missing.length === 0) return;

    const ordered = [...missing].sort(
      (a, b) => Math.abs(a.line - priorityLine) - Math.abs(b.line - priorityLine)
    );
    const batches = packBatches(ordered);
    const isStale = () => generationRef.current !== generation;
    const isAbandoned = () => latestDictionaryVersionRef.current !== dictionaryVersion;

    runningRef.current = generation;
    setIsTranslating(true);
    void (async () => {
      for (const batch of batches) {
        if (isStale()) break;
        const text = batch.map((header) => header.title).join('\n');
        if (text.trim().length === 0) {
          batch.forEach((header) =>
            cacheRef.current.set(header.line, {
              title: header.title,
              version: dictionaryVersion,
            })
          );
          setShown({ titles: cacheRef.current });
          continue;
        }
        batch.forEach((header) => inFlight.set(header.line, dictionaryVersion));
        try {
          const translated = await translateBatch(text, {
            mayStart: () => isGateOpenRef.current(),
          });
          if (isAbandoned()) break;
          for (const [line, title] of assembleBatch(batch, translated)) {
            cacheRef.current.set(line, { title, version: dictionaryVersion });
          }
          setShown({ titles: cacheRef.current });
        } catch (cause) {
          // The Window Filler went busy before this batch's turn. Not a failure: stop, and
          // the next opening asks again, nearest first.
          if (cause instanceof OutlineBatchDeclinedError) break;
          // Isolated, not fatal: one bad batch does not block translating the rest of the
          // outline. Its headers stay un-translated and retry the next time this effect
          // reruns for any reason — no separate give-up-after-N tracking (see ADR-043).
          logger.error('Failed to translate a batch of chapter titles:', cause);
        } finally {
          batch.forEach((header) => {
            if (inFlight.get(header.line) === dictionaryVersion) inFlight.delete(header.line);
          });
        }
      }
      // A stale loop still owns the flag until a newer loop actually starts; otherwise a
      // re-plan that found nothing to do would leave it stuck on.
      if (runningRef.current === generation) {
        runningRef.current = null;
        setIsTranslating(false);
      }
    })();
  }, [dictionaryVersion, headers, priorityLine, opening, translateBatch]);

  const getTranslatedTitle = useCallback(
    // Stale or current, a title is shown: the alternative on a reload is Chinese.
    (line: number): string | undefined => shown.titles.get(line)?.title,
    [shown]
  );

  return { getTranslatedTitle, isTranslating };
}
