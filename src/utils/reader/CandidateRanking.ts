import type { Candidate } from '../../types/ReaderTypes';
import type { TransformRule } from '../../types/TransformRuleTypes';
import type { SemanticType } from '../../constants/SemanticTypes';
import { candidateType } from './CandidateAdd';

/** What an enabled Transform Rule match multiplies a candidate's count by (ADR-111). */
export const RULE_BOOST = 3;

/** The size the held-out recall was measured at (ADR-111). */
export const MAX_RANKED = 1000;

export interface RankedCandidate {
  candidate: Candidate;
  /** The row's pre-selected type. */
  semanticType: SemanticType | '';
  /** The type is a matching rule's, not the default. */
  ruled: boolean;
}

export type RuleFilter = 'all' | 'rule' | 'none';

const textLength = (text: string): number => [...text].length;

/** `candidates` are a run's survivors, so a rule edit re-ranks them without a re-run. The ones a
 * pattern covers are already gone (`CandidateFinderStore`). */
export function rankCandidates(
  candidates: readonly Candidate[],
  rules: TransformRule[],
  target: string
): RankedCandidate[] {
  return candidates
    .map((candidate) => {
      const { semanticType, ruled } = candidateType(rules, candidate.text, target);
      return { candidate, semanticType, ruled, score: candidate.count * (ruled ? RULE_BOOST : 1) };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.candidate.count - a.candidate.count ||
        textLength(b.candidate.text) - textLength(a.candidate.text) ||
        (a.candidate.text < b.candidate.text ? -1 : a.candidate.text > b.candidate.text ? 1 : 0)
    )
    .slice(0, MAX_RANKED)
    .map(({ candidate, semanticType, ruled }) => ({ candidate, semanticType, ruled }));
}

export type RankLimit = 'all' | 100 | 250 | 500;

function limitToTop(ranked: RankedCandidate[], limit: RankLimit): RankedCandidate[] {
  return limit === 'all' ? ranked : ranked.slice(0, limit);
}

export type CandidateSort = 'likely' | 'length';

/** The sort is stable, so equal lengths keep their likelihood order. */
function sortRanked(ranked: RankedCandidate[], sort: CandidateSort): RankedCandidate[] {
  if (sort === 'likely') return ranked;
  return [...ranked].sort((a, b) => textLength(b.candidate.text) - textLength(a.candidate.text));
}

export type LengthFilter = 'all' | 2 | 3 | 4 | '5+';

function filterByLength(ranked: RankedCandidate[], filter: LengthFilter): RankedCandidate[] {
  if (filter === 'all') return ranked;
  return ranked.filter((row) => {
    const length = textLength(row.candidate.text);
    return filter === '5+' ? length >= 5 : length === filter;
  });
}

function filterByRule(ranked: RankedCandidate[], filter: RuleFilter): RankedCandidate[] {
  if (filter === 'all') return ranked;
  return ranked.filter((row) => row.ruled === (filter === 'rule'));
}

export interface CandidateListChips {
  filter: RuleFilter;
  length: LengthFilter;
  limit: RankLimit;
  sort: CandidateSort;
}

export interface CandidateListView {
  rows: RankedCandidate[];
  /** Rows the dictionaries came to hold since the run, dismissed ones aside, whatever the chips. */
  added: number;
}

/**
 * GLOSSARY.md "Candidate list view". The order is ADR-111's (addendum 2026-11-08): dismissed and
 * added rows leave first, then the rule and length chips filter, then the Top N cut, then the sort.
 * So Top N refills as the reader adds or dismisses, "Top 100" of "4 chars" is the 100 likeliest
 * four-character rows, and the sort only reorders the rows the cut kept.
 */
export function candidateListView(
  ranked: RankedCandidate[],
  dismissed: readonly string[],
  isAdded: (text: string) => boolean,
  chips: CandidateListChips
): CandidateListView {
  const dismissedSet = new Set(dismissed);
  const notDismissed = ranked.filter((row) => !dismissedSet.has(row.candidate.text));
  const unadded = notDismissed.filter((row) => !isAdded(row.candidate.text));
  const filtered = filterByLength(filterByRule(unadded, chips.filter), chips.length);
  return {
    rows: sortRanked(limitToTop(filtered, chips.limit), chips.sort),
    added: notDismissed.length - unadded.length,
  };
}
