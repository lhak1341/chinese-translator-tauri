/**
 * Dictionary pairs — creating proper-nouns dictionaries, on disk and in memory.
 *
 * A fiction (`properNouns-f_X`) or generic (`properNouns-_X`) dictionary is a **pair** with
 * its patterns half (`patterns-f_X` / `patterns-_X`), coupled by name (ADR-027, ADR-048); a
 * custom one (`properNouns-Foo`) is a single file. Rust creates a pair as one operation. What
 * Rust cannot do is update the app's in-memory `dictionaries`: this module is the command plus
 * the loading of each half. Renaming is the Dictionary Store's own operation (`rename`), since
 * it moves files an edit may be waiting to save; creating stays outside its queue on purpose
 * (ADR-055 addendum 2026-12-26).
 *
 * `ops` is `DictionaryContext`'s own `loadDictionary` — an operation on the Dictionary Store's
 * queue (ADR-055) — injected so the module is testable with fakes.
 */

import { logger } from '../logger';
import { listFictionPatternDictionaryIds } from './DictionaryBackend';
import { hasPairedPatterns, isValidDictionaryId, toPatternsId } from './DictionaryIdClassifier';
import type { DictionaryCreateResult } from '../../types/ElectronTypes';

export interface DictionaryPairOps {
  loadDictionary: (dictionaryId: string) => Promise<void>;
}

/** Every file a proper-nouns dictionary consists of: itself, then its patterns half if paired. */
function halvesOf(properNounsId: string): string[] {
  return hasPairedPatterns(properNounsId)
    ? [properNounsId, toPatternsId(properNounsId)]
    : [properNounsId];
}

/**
 * Create a proper-nouns dictionary — the pair, or the single file for a custom one — and
 * load every half it created. Returns Rust's result unchanged. Creates files only: Rust
 * writes no config here, so there is no `callRustConfigWrite`, and activating the new
 * dictionary is the caller's (`BookBindingStore.createDictionary`). A failed create loads
 * nothing.
 */
export async function createDictionary(
  properNounsId: string,
  ops: DictionaryPairOps
): Promise<DictionaryCreateResult> {
  const result = await (hasPairedPatterns(properNounsId)
    ? window.electronAPI.createFictionDictionaryPair(properNounsId)
    : window.electronAPI.createProperNounsDictionary(properNounsId));
  if (!result.success) return result;
  for (const id of halvesOf(properNounsId)) await ops.loadDictionary(id);
  return result;
}

/**
 * Create the patterns half of any paired dictionary that lacks one — dictionaries made before
 * their tier was paired (generic ones before ADR-048). Non-fatal: a failure only logs, since
 * the proper-nouns half works without it. A name the app refuses ("properNouns-f_X copy") is
 * skipped: its half cannot be created, and loading it would list a file that does not exist.
 */
export async function createMissingPatternHalves(
  properNounsIds: readonly string[],
  ops: DictionaryPairOps
): Promise<void> {
  try {
    const existing = new Set(await listFictionPatternDictionaryIds());
    for (const id of properNounsIds.filter(hasPairedPatterns).filter(isValidDictionaryId)) {
      const patternsId = toPatternsId(id);
      if (existing.has(patternsId)) continue;
      await window.electronAPI.createStructuralPatternsDictionary(patternsId);
      await ops.loadDictionary(patternsId);
    }
  } catch (cause) {
    logger.warn('Paired pattern dictionary migration failed (non-fatal):', cause);
  }
}
