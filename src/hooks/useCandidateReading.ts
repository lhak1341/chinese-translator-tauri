import { useMemo, useState } from 'react';
import {
  clipAroundMatch,
  glossParts,
  type CandidateGloss,
  type ClippedLine,
  type LinePart,
} from '../utils/reader/CandidateHighlight';

const CONTEXT_LINES = 3;

/** `line` is the file's own 0-based number. */
export interface ClippedContextLine extends ClippedLine {
  line: number;
}

export interface ClippedContext {
  lines: ClippedContextLine[];
  /** How many lines in the book hold the name, those not in `lines` included. */
  total: number;
}

export interface CandidateReading {
  /** The first lines that hold the name, each clipped around it. */
  context: (text: string) => Promise<ClippedContext>;
  /** The character-only reading. */
  gloss: (text: string) => Promise<string>;
  /** The same gloss, split so the stretch that translates `needle` is marked. */
  glossParts: (text: string, needle: string) => Promise<LinePart[]>;
  /** Scrolls to the line and lights it; `line` is the file's own 0-based number. */
  jump: (line: number) => void;
}

interface UseCandidateReadingOptions {
  fingerprint: string;
  /** Must be stable: another function makes every row ask for its gloss again. */
  glossCandidate: (text: string) => Promise<CandidateGloss>;
  /** The Reader is visible and the engine is up; a gloss not yet cached is refused otherwise. */
  canTranslate: boolean;
  /** A new value means new dictionaries, so cached glosses are stale. */
  dictionaryVersion: number;
  scrollToLine: (line: number) => void;
  onLit: (line: number) => void;
}

/**
 * What the Candidate finder panel reads from the open book.
 *
 * Glosses are cached per string until the dictionaries change, since every unfold shows them
 * again. While `canTranslate` is false a new one is refused, not queued. The returned object
 * changes with `canTranslate`, which is what makes a mounted row ask again for a refused gloss.
 *
 * A name's context lines are a scan of the whole book, so they are kept for as long as the hook
 * is mounted, which is one book (`BookReader` is keyed by fingerprint, ADR-050). A dictionary
 * change leaves them alone: it changes no line of the book.
 */
export function useCandidateReading({
  fingerprint,
  glossCandidate,
  canTranslate,
  dictionaryVersion,
  scrollToLine,
  onLit,
}: UseCandidateReadingOptions): CandidateReading {
  const [cache, setCache] = useState(() => ({
    version: dictionaryVersion,
    glosses: new Map<string, Promise<CandidateGloss>>(),
  }));
  const [contexts] = useState(() => new Map<string, Promise<ClippedContext>>());
  let glosses = cache.glosses;
  if (cache.version !== dictionaryVersion) {
    glosses = new Map();
    setCache({ version: dictionaryVersion, glosses });
  }

  return useMemo((): CandidateReading => {
    const ask = (text: string): Promise<CandidateGloss> => {
      let gloss = glosses.get(text);
      if (gloss) return gloss;
      if (!canTranslate) return Promise.reject(new Error('The engine is not ready'));
      gloss = glossCandidate(text);
      // A failed gloss is not kept: the next ask tries again.
      gloss.catch(() => glosses.delete(text));
      glosses.set(text, gloss);
      return gloss;
    };
    return {
      context: (text) => {
        let found = contexts.get(text);
        if (found) return found;
        found = window.electronAPI
          .candidateContext(fingerprint, text, CONTEXT_LINES)
          .then(({ lines, total }) => ({
            lines: lines.map(({ line, text: content }) => ({
              line,
              ...clipAroundMatch(content, text),
            })),
            total,
          }));
        found.catch(() => contexts.delete(text));
        contexts.set(text, found);
        return found;
      },
      gloss: (text) => ask(text).then((result) => result.text),
      glossParts: (text, needle) => ask(text).then((result) => glossParts(result, needle)),
      jump: (line) => {
        scrollToLine(line);
        onLit(line);
      },
    };
  }, [fingerprint, glossCandidate, canTranslate, glosses, contexts, scrollToLine, onLit]);
}
