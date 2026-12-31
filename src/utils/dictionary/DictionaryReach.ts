import type { BookRecord, BookRecords } from '../../types/ReaderTypes';
import { activeProperNounsOfBook } from '../reader/records/BindingActivation';
import {
  isPairedPatternsId,
  isProperNounsDict,
  tierOf,
  toProperNounsId,
} from './DictionaryIdClassifier';

/** Which books read a dictionary, and what a move changes for them (GLOSSARY.md "Reach"). */

/** The id by which a book's binding or dictionary set names `dictionaryId`: a patterns half goes by
 * its proper-nouns half. `null` for one no book names because every book reads it (`phrases`, root
 * `patterns`, the lookup tables). */
export function bookSetIdOf(dictionaryId: string): string | null {
  if (isPairedPatternsId(dictionaryId)) return toProperNounsId(dictionaryId);
  if (isProperNounsDict(dictionaryId)) return dictionaryId;
  return null;
}

function reads(record: BookRecord, dictionaryId: string): boolean {
  const setId = bookSetIdOf(dictionaryId);
  return setId === null
    ? tierOf(dictionaryId) === 'root'
    : activeProperNounsOfBook(record).includes(setId);
}

/** Book fingerprints. */
export function dictionaryReach(dictionaryId: string, records: BookRecords): Set<string> {
  const reach = new Set<string>();
  for (const [fingerprint, record] of Object.entries(records)) {
    if (reads(record, dictionaryId)) reach.add(fingerprint);
  }
  return reach;
}

/** The dictionaries holding one source before the move and after it. A copy left where it is
 * appears in both. */
export interface MovedSource {
  key: string;
  before: readonly string[];
  after: readonly string[];
}

export interface BookChange {
  fingerprint: string;
  title: string;
  entries: number;
}

/** Each list has the most entries first. `lostEntries` and `gainedEntries` count an entry once,
 * however many books it changes. */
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
 * Counted per entry, over every dictionary holding it: a book loses one it read before and reads
 * nowhere after, and gains the reverse. So a copy left behind still counts as read, and a target
 * that already held the entry gives its readers nothing new.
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
 * The books "keep them" may give the target: those that lose an entry they read in a non-root
 * dictionary. Nearly every book reads a root one, so an entry moved out of it would hand the target
 * to the whole library.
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

/** "3 books lose 14 entries · 1 gains 2", or `null` when no book changes. */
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
