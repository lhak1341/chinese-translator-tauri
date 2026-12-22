/**
 * A **commit point** (GLOSSARY.md "Commit point"): where a consolidation or a gather is shown
 * before it commits, and then committed. Two operations, and nothing remembered between them:
 *
 * - `preview` says what the move would do ("Move preview"): the plan, why there is none, the
 *   books it changes. Plan, holders and counts all read the one family index it is given, so
 *   they cannot disagree about what the dictionaries hold.
 * - `commit` takes that preview back and commits it as it was shown, then runs what waits for a
 *   landed commit, in order: the caller's cleanup, the recent move target, "keep them".
 *
 * The caller owns what the user chose (ticks, survivors, target, conflicts) and its busy flags.
 */

import type { BookRecords } from '../../types/ReaderTypes';
import {
  entryRefKey,
  isInvalidPlan,
  planGather,
  sameEntryValue,
  type Dictionaries,
  type EntryRef,
  type GatherResolution,
  type PlanResult,
} from '../../utils/dictionary/DictionaryEdit';
import {
  hasPairedPatterns,
  tierOf,
  toPatternsId,
} from '../../utils/dictionary/DictionaryIdClassifier';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  bookSetIdOf,
  describeImpact,
  keepingBooks,
  moveImpact,
  NO_IMPACT,
  type MovedSource,
  type MoveImpact,
} from '../../utils/dictionary/DictionaryReach';
import type { FamilyIndex } from '../../utils/dictionary/FamilyIndex';
import { rememberMoveTarget } from '../../utils/dictionary/RecentMoveTargets';
import { extractErrorMessage } from '../../utils/errorHelpers';
import { logger } from '../../utils/logger';
import type { CommitResult } from './EditCommitter';
import type { HistoryEffects } from './useDictionaryHistory';

export interface CommitPointDeps {
  /**
   * The Dictionary Store's commit, recording the edit in the dictionary history on success
   * (one Cmd+Z undoes a move), with `effects` beside it: what undoing and redoing the entry
   * also does. Optional: without it no move can commit.
   */
  commit?: (
    plan: (dicts: Dictionaries) => PlanResult,
    effects?: HistoryEffects
  ) => Promise<CommitResult>;
  /**
   * "Keep them": the books named read the proper-nouns dictionary from now on (the Book
   * Binding Store's `keepReading`: the open book through config, the others through their
   * records). Rejects when a write failed. Optional: without it no tick is offered.
   */
  keepReading?: (dictionaryId: string, fingerprints: readonly string[]) => Promise<void>;
  /** Tells the user something that happened outside a direct action (an undo's note). */
  notify?: (message: string) => void;
  /** The book records as they are now, or `null` while unread: no move then has an impact. */
  records: () => BookRecords | null;
}

/**
 * The "keep them" tick: the losing books get `dictionaryId` (the target, or a patterns
 * target's proper-nouns half) in their dictionary sets. Offered only for a non-fiction target
 * that some book loses entries to from outside a root dictionary.
 */
export interface KeepOffer {
  /** The proper-nouns id the books' sets get. */
  dictionaryId: string;
  /** Ticked (the default). */
  on: boolean;
  /** The books the tick gives the target: the losing ones that read a moved entry outside a
   * root dictionary (`keepingBooks`). Never empty: with none, no tick is offered. */
  fingerprints: readonly string[];
  /** The target's entries the move does not bring, which those books also start reading. */
  otherEntries: number;
}

/** A commit point's impact line: the books the move changes (GLOSSARY.md "Reach"). */
export interface CommitImpact extends MoveImpact {
  /** "3 books lose 14 entries · 1 gains 2", or `null` when no book changes. */
  line: string | null;
  /** The target is one novel's dictionary: no tick, the losing books lose the entries. */
  fictionTarget: boolean;
  keep: KeepOffer | null;
}

/** What applying the tick after a commit came to. */
export interface KeepOutcome {
  dictionaryId: string;
  /** How many books were to keep reading it. */
  books: number;
  /** Why it could not be written, or `null`. */
  error: string | null;
}

/** Whether a partial consolidation's mark over what it left was written: `error` says why not. */
export interface MarkOutcome {
  error: string | null;
}

/** What `commit` came to. A result other than `ok` carries no tick. */
export interface CommitOutcome {
  result: CommitResult;
  /** What the "keep them" tick did, or `null` when it was not applied. */
  keep: KeepOutcome | null;
}

/**
 * What a consolidation or a gather came to (GLOSSARY.md "Move outcome"; `describeMove` words
 * it): its commit, and what a consolidation adds. A result other than `ok` carries no mark.
 */
export interface MoveOutcome extends CommitOutcome {
  /** Unticked copies a consolidation left where they are; 0 for a gather. */
  left: number;
  /** The mark a partial consolidation wrote over what it left, or `null` when none was due. */
  mark: MarkOutcome | null;
}

/** The move a preview is asked for. */
export interface MoveRequest {
  /** The family index the view shows. Planning from it, never from the commit turn's `dicts`,
   * makes a commit queued behind an edit to one of the copies refused instead of overwriting it. */
  index: FamilyIndex;
  moved: readonly EntryRef[];
  targetId: string;
  /** The target does not exist yet: planned as the empty dictionary it will be created as. */
  pending?: boolean;
  /** How each colliding source lands, or `null` while one is undecided: the impact shows and
   * nothing is planned. */
  resolutions: Readonly<Record<string, GatherResolution>> | null;
  /** The "keep them" tick, if one is offered. */
  keepOn: boolean;
}

/** What a move would do (GLOSSARY.md "Move preview"), and what `commit` then commits. */
export interface MovePreview {
  moved: readonly EntryRef[];
  targetId: string;
  plan: PlanResult | null;
  /** Why the move cannot be planned (an invalid survivor), or `null`. */
  problem: string | null;
  /** A valid plan that changes something, and a commit to commit through. */
  canCommit: boolean;
  impact: CommitImpact;
}

export interface CommitOptions {
  /** The undo note's word: "Consolidation undone: 1 book still reads …". */
  verb: 'Consolidation' | 'Gather';
  /** Sync cleanup once the commit lands, before the tick. */
  onLanded?: () => void;
  /** What undoing and redoing the entry also does, beside the undo note. */
  effects?: HistoryEffects;
  /** What the undo note opens with, read at the undo. With one, an undo always says it. */
  undoneLead?: () => string;
}

export interface CommitPoint {
  preview: (request: MoveRequest) => MovePreview;
  /** Rethrows what the commit throws: the caller's `finally` clears its busy flag. */
  commit: (preview: MovePreview, options: CommitOptions) => Promise<CommitOutcome>;
}

/** The moves of `moved` into `targetId`, per source: every dictionary of the family holding it
 * before, and after, the ones not moved from plus the target. */
function movesOf(index: FamilyIndex, moved: readonly EntryRef[], targetId: string): MovedSource[] {
  const movedFrom = new Map<string, Set<string>>();
  for (const ref of moved) {
    const from = movedFrom.get(ref.key);
    if (from) from.add(ref.dictionaryId);
    else movedFrom.set(ref.key, new Set([ref.dictionaryId]));
  }
  return [...movedFrom].map(([key, from]) => {
    const holders = (index.bySource.get(key) ?? []).map((copy) => copy.dictionaryId);
    return {
      key,
      before: holders,
      after: [...holders.filter((id) => !from.has(id) && id !== targetId), targetId],
    };
  });
}

/** The entries a book given `setId` starts reading besides the moved ones: both halves of a
 * pair, less the moved sources the target already holds. */
function otherEntries(
  dictionaries: FamilyIndex['dictionaries'],
  setId: string,
  targetId: string,
  movedKeys: ReadonlySet<string>
): number {
  let count = 0;
  for (const id of hasPairedPatterns(setId) ? [setId, toPatternsId(setId)] : [setId]) {
    for (const key of Object.keys(dictionaries[id] ?? {})) {
      if (id !== targetId || !movedKeys.has(key)) count += 1;
    }
  }
  return count;
}

/** What undoing a move leaves of its "keep them": the books still read the target. */
function keptNote(kept: KeepOutcome | null): string | null {
  if (!kept || kept.error !== null || kept.books === 0) return null;
  const label = getDictionaryLabel(kept.dictionaryId);
  return kept.books === 1
    ? `1 book still reads ${label}`
    : `${kept.books} books still read ${label}`;
}

/**
 * Whether two previews make the same edit: every entry they change goes from the same value to
 * the same value, in any order. For the caller that awaits something between showing a move
 * and committing it. "Keep them" is left out: its tick stays live, and the latest one counts.
 */
export function sameMove(a: MovePreview, b: MovePreview): boolean {
  if (a.targetId !== b.targetId) return false;
  if (!a.plan || !b.plan || isInvalidPlan(a.plan) || isInvalidPlan(b.plan)) return false;
  if (a.plan.changes.length !== b.plan.changes.length) return false;
  const changes = new Map(b.plan.changes.map((change) => [entryRefKey(change), change]));
  return a.plan.changes.every((change) => {
    const other = changes.get(entryRefKey(change));
    return (
      other !== undefined &&
      sameEntryValue(change.before, other.before) &&
      sameEntryValue(change.after, other.after)
    );
  });
}

export function createCommitPoint(deps: CommitPointDeps): CommitPoint {
  function impactOf({ index, moved, targetId, keepOn }: MoveRequest): CommitImpact {
    const moves = movesOf(index, moved, targetId);
    const records = deps.records();
    const impact = records ? moveImpact(moves, records) : NO_IMPACT;
    const fictionTarget = tierOf(targetId) === 'fiction';
    const setId = bookSetIdOf(targetId);
    const fingerprints =
      records && !fictionTarget && setId !== null && impact.losing.length > 0
        ? keepingBooks(moves, records)
        : [];
    const keep =
      setId !== null && fingerprints.length > 0 && deps.keepReading
        ? {
            dictionaryId: setId,
            on: keepOn,
            fingerprints,
            otherEntries: otherEntries(
              index.dictionaries,
              setId,
              targetId,
              new Set(moves.map((move) => move.key))
            ),
          }
        : null;
    return { ...impact, line: describeImpact(impact), fictionTarget, keep };
  }

  /** The "keep them" tick of `impact`, applied once its commit has landed. */
  async function applyKeep({ keep }: CommitImpact): Promise<KeepOutcome | null> {
    if (!keep?.on || !deps.keepReading) return null;
    const { dictionaryId, fingerprints } = keep;
    const books = fingerprints.length;
    try {
      await deps.keepReading(dictionaryId, fingerprints);
      return { dictionaryId, books, error: null };
    } catch (error) {
      logger.error('Could not keep books reading a dictionary:', error);
      return { dictionaryId, books, error: extractErrorMessage(error) };
    }
  }

  return {
    preview(request) {
      const { index, moved, targetId, pending, resolutions } = request;
      const held = index.dictionaries as Dictionaries;
      const dictionaries = pending ? { ...held, [targetId]: {} } : held;
      const plan =
        resolutions && moved.length > 0
          ? planGather(dictionaries, moved, targetId, resolutions)
          : null;
      return {
        moved,
        targetId,
        plan,
        problem: plan && isInvalidPlan(plan) ? plan.invalid : null,
        canCommit:
          plan !== null &&
          !isInvalidPlan(plan) &&
          plan.changes.length > 0 &&
          deps.commit !== undefined,
        impact: impactOf(request),
      };
    },

    async commit({ plan, targetId, impact, canCommit }, { verb, onLanded, effects, undoneLead }) {
      if (!deps.commit || !plan || !canCommit) {
        return { result: { status: 'invalid', reason: 'There is nothing to move' }, keep: null };
      }
      // Set once the tick is applied, read by the undo note: undo takes back the entries only.
      let kept: KeepOutcome | null = null;
      const history: HistoryEffects | undefined =
        !effects && !undoneLead && !impact.keep?.on
          ? undefined
          : {
              undone: () => {
                effects?.undone();
                const lead = undoneLead?.();
                const note = keptNote(kept);
                if (lead) deps.notify?.(note ? `${lead}. ${note}` : lead);
                else if (note) deps.notify?.(`${verb} undone: ${note}`);
              },
              redone: () => effects?.redone(),
            };
      const result = await deps.commit(() => plan, history);
      if (result.status !== 'ok') return { result, keep: null };
      onLanded?.();
      rememberMoveTarget(targetId);
      kept = await applyKeep(impact);
      return { result, keep: kept };
    },
  };
}
