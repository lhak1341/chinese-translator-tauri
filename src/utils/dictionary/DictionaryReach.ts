import type { BookRecord, BookRecords } from '../../types/ReaderTypes';
import { DEFAULT_DICTIONARY_SET } from '../reader/BindingActivation';
import {
  isFictionProperNounsId,
  isPairedPatternsId,
  isProperNounsDict,
  tierOf,
  toProperNounsId,
} from './DictionaryIdClassifier';

/**
 * **Reach** and a move's **impact** (GLOSSARY.md "Reach"): which books read a dictionary, and
 * which books lose or gain entries when entries move between dictionaries. Pure, over the book
 * records (`books.json`): every record counts, a never-opened one included. The no-book active
 * list in config does not, since the next book opened replaces it.
 */

/** Whether `record` reads the proper-nouns dictionary `id`. */
function readsProperNouns(record: BookRecord, id: string): boolean {
  if (isFictionProperNounsId(id)) return record.binding?.fictionDictionary === id;
  // A book with no set saved reads with the default one (`properNouns` only).
  return (record.dictionarySet ?? DEFAULT_DICTIONARY_SET).activeProperNouns.includes(id);
}

/**
 * The proper-nouns id a book's binding or dictionary set names when it reads `dictionaryId`:
 * itself, or a pair's patterns half's proper-nouns half. `null` for a dictionary every book
 * reads (`phrases`, root `patterns`, the lookup tables).
 */
export function bookSetIdOf(dictionaryId: string): string | null {
  if (isPairedPatternsId(dictionaryId)) return toProperNounsId(dictionaryId);
  if (isProperNounsDict(dictionaryId)) return dictionaryId;
  return null;
}

/** Whether `record` reads `dictionaryId`. */
function reads(record: BookRecord, dictionaryId: string): boolean {
  const setId = bookSetIdOf(dictionaryId);
  return setId === null ? tierOf(dictionaryId) === 'root' : readsProperNouns(record, setId);
}

/** The fingerprints of the books that read `dictionaryId`. */
export function dictionaryReach(dictionaryId: string, records: BookRecords): Set<string> {
  const reach = new Set<string>();
  for (const [fingerprint, record] of Object.entries(records)) {
    if (reads(record, dictionaryId)) reach.add(fingerprint);
  }
  return reach;
}

/** One moved source: the dictionaries holding it before the move and after it. A copy left
 * where it is appears in both. */
export interface MovedSource {
  key: string;
  before: readonly string[];
  after: readonly string[];
}

/** One book a move changes, with how many of the moved entries it loses (or gains). */
export interface BookChange {
  fingerprint: string;
  title: string;
  entries: number;
}

/** A move's impact: the books that lose entries and the books that gain them, most entries
 * first, and how many distinct entries any book loses (or gains). */
export interface MoveImpact {
  losing: readonly BookChange[];
  gaining: readonly BookChange[];
  lostEntries: number;
  gainedEntries: number;
}

export const NO_IMPACT: MoveImpact = Object.freeze({
  losing: Object.freeze([]) as readonly BookChange[],
  gaining: Object.freeze([]) as readonly BookChange[],
  lostEntries: 0,
  gainedEntries: 0,
});

/**
 * What `moves` does to each book. A book loses an entry it read in some dictionary before and in
 * none after, and gains one it read nowhere before and somewhere after: the source's reach
 * minus the target's, and the reverse, per entry. So a book reading both the source and the
 * target is not changed (a proper noun moved into `phrases` only changes its processing
 * order), a copy left behind still counts as read, and a target that already held the entry
 * gives its readers nothing new.
 */
export function moveImpact(moves: readonly MovedSource[], records: BookRecords): MoveImpact {
  if (moves.length === 0) return NO_IMPACT;
  const reaches = new Map<string, Set<string>>();
  const reachOf = (id: string): Set<string> => {
    let reach = reaches.get(id);
    if (!reach) {
      reach = dictionaryReach(id, records);
      reaches.set(id, reach);
    }
    return reach;
  };
  const readers = (ids: readonly string[]): Set<string> => {
    const all = new Set<string>();
    for (const id of ids) for (const fingerprint of reachOf(id)) all.add(fingerprint);
    return all;
  };

  const lost = new Map<string, number>();
  const gained = new Map<string, number>();
  let lostEntries = 0;
  let gainedEntries = 0;
  for (const move of moves) {
    const before = readers(move.before);
    const after = readers(move.after);
    let lostHere = false;
    let gainedHere = false;
    for (const fingerprint of before) {
      if (after.has(fingerprint)) continue;
      lost.set(fingerprint, (lost.get(fingerprint) ?? 0) + 1);
      lostHere = true;
    }
    for (const fingerprint of after) {
      if (before.has(fingerprint)) continue;
      gained.set(fingerprint, (gained.get(fingerprint) ?? 0) + 1);
      gainedHere = true;
    }
    if (lostHere) lostEntries += 1;
    if (gainedHere) gainedEntries += 1;
  }
  if (lost.size === 0 && gained.size === 0) return NO_IMPACT;
  const listed = (counts: Map<string, number>): BookChange[] =>
    [...counts]
      .map(([fingerprint, entries]) => ({
        fingerprint,
        title: records[fingerprint]?.title ?? fingerprint,
        entries,
      }))
      .sort((a, b) => b.entries - a.entries || a.title.localeCompare(b.title));
  return { losing: listed(lost), gaining: listed(gained), lostEntries, gainedEntries };
}

/**
 * The books "keep them" may give the target: those that lose an entry they read in a
 * non-root dictionary. A root dictionary (`properNouns`, `patterns`, `phrases`) is read by
 * nearly every book, so an entry moved out of one would hand the target to the whole library;
 * a book that read the entry only there loses it, and the impact line still says so.
 */
export function keepingBooks(moves: readonly MovedSource[], records: BookRecords): string[] {
  const outsideRoot = moves.map((move) => ({
    ...move,
    before: move.before.filter((id) => tierOf(id) !== 'root'),
  }));
  return moveImpact(outsideRoot, records).losing.map((book) => book.fingerprint);
}

const books = (n: number): string => `${n} ${n === 1 ? 'book' : 'books'}`;
const entries = (n: number): string => `${n} ${n === 1 ? 'entry' : 'entries'}`;

/** The impact line ("3 books lose 14 entries · 1 gains 2"), or `null` when no book changes. */
export function describeImpact(impact: MoveImpact): string | null {
  const lose = impact.losing.length;
  const gain = impact.gaining.length;
  const parts: string[] = [];
  if (lose > 0)
    parts.push(`${books(lose)} ${lose === 1 ? 'loses' : 'lose'} ${entries(impact.lostEntries)}`);
  if (gain > 0) {
    const verb = gain === 1 ? 'gains' : 'gain';
    parts.push(
      lose > 0
        ? `${gain} ${verb} ${impact.gainedEntries}`
        : `${books(gain)} ${verb} ${entries(impact.gainedEntries)}`
    );
  }
  return parts.length === 0 ? null : parts.join(' · ');
}
