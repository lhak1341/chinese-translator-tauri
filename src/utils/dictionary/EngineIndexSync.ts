/**
 * Keeps the native engine's index in step with the saved dictionaries and the active list
 * (GLOSSARY.md "Native engine", spec #153 section 5). Rust builds the index whole from the files;
 * this decides when, always in a turn of the Dictionary Store's queue, so the files it reads hold
 * no half of an edit. A plain module; `useEngineIndex` feeds it.
 */

import type { DictionaryStore } from '../../components/dictionary/DictionaryStore';
import type { EngineIndexRebuilt } from '../../types/NativeEngineTypes';
import { logger } from '../logger';
import { renamedId } from './DictionaryIdClassifier';

export interface EngineIndexSyncDeps {
  onSaved: DictionaryStore['onSaved'];
  onRename: DictionaryStore['onRename'];
  betweenWrites: DictionaryStore['betweenWrites'];
  rebuild: (active: string[]) => Promise<EngineIndexRebuilt>;
}

export interface EngineIndexSync {
  /** Rebuilds after every saved change from now on. Returns what stops it. */
  open: () => () => void;
  /** The active name dictionaries, in order. A different list rebuilds; the first one builds. */
  setActive: (active: readonly string[]) => void;
}

const sameList = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  a === b ||
  (a !== null && b !== null && a.length === b.length && a.every((id, index) => id === b[index]));

export function createEngineIndexSync(deps: EngineIndexSyncDeps): EngineIndexSync {
  /** `null` until config is read. A save before that builds nothing: the first list will. */
  let wanted: readonly string[] | null = null;
  /** The list the index holds; `null` when there is none, or its last rebuild failed. */
  let built: readonly string[] | null = null;

  async function rebuild(): Promise<void> {
    if (wanted === null) return;
    const active = wanted;
    built = null;
    try {
      const { unread } = await deps.rebuild([...active]);
      built = active;
      if (unread.length > 0) {
        logger.warn(`The native engine's index is without ${unread.join(', ')}`);
      }
    } catch (error) {
      logger.error("Could not rebuild the native engine's index:", error);
    }
  }

  return {
    open() {
      const stopSaves = deps.onSaved(rebuild);
      // A rename is told in the same turn, after this and before the new list comes from React:
      // under the old id its file is missing, and the index would lack its names without a word.
      const stopRenames = deps.onRename((renames) => {
        wanted = wanted && wanted.map((id) => renamedId(id, renames));
      });
      return () => {
        stopSaves();
        stopRenames();
      };
    },
    setActive(active) {
      wanted = [...active];
      // By its turn a save may have built with this list, or the list may have changed back.
      void deps.betweenWrites(async () => {
        if (!sameList(built, wanted)) await rebuild();
      });
    },
  };
}
