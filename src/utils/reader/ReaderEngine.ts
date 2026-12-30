import type { SavedEntry } from '../../types/DictionaryTypes';
import type { NativeReading, NativeTranslation } from '../../types/NativeEngineTypes';
import { reportEngineCall } from '../../profiling/ProfilingHooks';
import type { SelectedPlace } from '../highlighting/SelectionMapping';
import { unusedEntryMessage } from './AddedEntryUse';
import { glossOfReading, type CandidateGloss } from './CandidateHighlight';

/** An outline batch's say on whether it still runs. */
export interface OutlineBatchOptions {
  /** Read as the batch is sent: `false` declines it with `OutlineBatchDeclinedError`, so titles
   * never go ahead of a plan the Window Filler has started since. */
  mayStart: () => boolean;
}

/** The outline's title-batch call: titles joined by `\n`; only the text comes back. */
export type OutlineBatchCall = (text: string, options: OutlineBatchOptions) => Promise<string>;

/** A batch that was told it may not start. The engine was not asked. Not a failure: the caller
 * tries again later. */
export class OutlineBatchDeclinedError extends Error {
  constructor() {
    super('Outline batch declined: the window is busy');
    this.name = 'OutlineBatchDeclinedError';
  }
}

export type WhatWon = (saved: SavedEntry, place: SelectedPlace) => Promise<string | null>;

/** Every call the Reader and the Translator make of the engine. There is no queue: the engine
 * holds no state between calls and runs off the page's thread. */
export interface NativeCalls {
  /** Whole lines of the book or the Translator's text, both readings at once. */
  translateWindow: (text: string) => Promise<NativeTranslation>;
  translateOutlineBatch: OutlineBatchCall;
  /** Asks for the character-only reading by itself. */
  glossCandidate: (text: string) => Promise<CandidateGloss>;
  /** The Add form's "Full" line. A new function for each index, so that an open form, which asks
   * again when it is given another one, follows an edit as the Reader does. */
  previewAt: (indexVersion: number) => (text: string) => Promise<string>;
  /** What to tell the reader about an entry saved from selected text, once the index holds it:
   * what won there, or `null` when it is used. */
  whatWon: WhatWon;
}

async function readInFull(text: string): Promise<NativeReading> {
  const { full } = await window.electronAPI.translateWithIndex(text, 'both');
  if (full === null) throw new Error('The engine returned no full reading');
  return full;
}

/** One set for the app: the Reader's (`BookReader`) and the Translator's (`useNativeTranslation`). */
export const nativeCalls: NativeCalls = {
  translateWindow: async (text) => {
    const startedAt = performance.now();
    try {
      return await window.electronAPI.translateWithIndex(text, 'both');
    } finally {
      // A no-op outside `bun run profile:reader` (src/profiling/ProfilingHooks.ts).
      reportEngineCall({ chars: text.length, runMs: performance.now() - startedAt });
    }
  },
  translateOutlineBatch: async (text, { mayStart }) => {
    if (!mayStart()) throw new OutlineBatchDeclinedError();
    return (await readInFull(text)).text;
  },
  glossCandidate: async (text) => {
    const { characterOnly } = await window.electronAPI.translateWithIndex(text, 'characterOnly');
    return glossOfReading(text, characterOnly);
  },
  previewAt: () => async (text) => (await readInFull(text)).text,
  // The whole line, which reads the same alone as in its window (`NativeLines.ts`).
  whatWon: async (saved, place) =>
    unusedEntryMessage(saved, place, (await readInFull(place.text)).spans),
};
