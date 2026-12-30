import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChapterHeader } from '../types/ReaderTypes';
import { OutlineBatchDeclinedError } from '../utils/reader/ReaderEngine';
import type { OutlineBatchCall } from '../utils/reader/ReaderEngine';
import { logger } from '../utils/logger';

/** Characters aimed at per batch; a longer header is a batch of its own. Each batch that lands
 * re-renders `BookReader`, so small ones cost renders; a large one keeps the current chapter's
 * title waiting. This many took the engine 11 ms at most (55 books, 2026-12-31). */
const BATCH_TARGET_CHARS = 2_000;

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
  /** The line of the chapter on screen, or `-1`. Titles nearest it translate first, so the
   * chapter-strip button does not wait for the rest of a long book's list. */
  priorityLine: number;
  /** Must be referentially stable. */
  translateBatch: OutlineBatchCall;
  /** A change has every title translated again; the old one shows until then. */
  dictionaryVersion: number;
  gate: OutlineGate;
}

export interface OutlineTranslations {
  /** Vietnamese for this chapter's title, or `undefined` while it is still Chinese. A new
   * function each time titles land, so what was computed from the old answers runs again. */
  getTranslatedTitle: (line: number) => string | undefined;
  isTranslating: boolean;
}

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

/** The engine keeps the newlines it is given, so there is one line per header. Lines left over
 * go to the last header, and a header with no line keeps its Chinese. */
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
 * Translates chapter titles in batches. Deliberately shares nothing with the Window Filler, which
 * looks alike (ADR-043).
 *
 * There are two staleness signals. **Stale** — any re-run of the effect: a new priority, new
 * headers, the gate shutting — stops the loop before its *next* batch, but a batch already sent
 * still lands. Only **abandoned** — a different dictionary version since the batch was sent —
 * discards a result, because only then is it wrong rather than merely unprioritized. Checking
 * for stale after the `await` would throw away a finished engine call on every re-plan.
 *
 * One book per instance (ADR-050), so the cache never holds another novel's titles.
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
  /** Line → its title and the dictionary version that made it. An older version's title is
   * translated again but shown meanwhile: clearing the map would turn every title back into
   * Chinese until the whole list was done. */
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

  // Unmounting on Back or a book switch stops a running loop.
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
          // Not a failure: the next opening asks again, nearest first.
          if (cause instanceof OutlineBatchDeclinedError) break;
          // One bad batch does not stop the rest (ADR-043). Its headers are asked for again
          // whenever this effect reruns, with no limit on tries.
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
    (line: number): string | undefined => shown.titles.get(line)?.title,
    [shown]
  );

  return { getTranslatedTitle, isTranslating };
}
