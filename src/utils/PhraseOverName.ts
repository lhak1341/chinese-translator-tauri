/**
 * A name never wins inside a longer phrase (ADR-119).
 *
 * Proper nouns run before phrases (ADR-004), so a name could claim part of a longer `phrases`
 * entry and Phase 4 never saw the entry whole: 大招 ("ultimate") cut the idiom 树大招风. Before
 * Phase 2 claims a name it asks here for the phrase that holds it, and places that instead.
 *
 * The phrase must cover the whole name and be longer. One that only overlaps the name loses, as
 * before: which of the two is right there depends on the sentence (顾|老太太, but 穆家|人马). It
 * also loses when a token an earlier claim took is inside it, or when a name starting inside it
 * runs past its end, since it would then cut that name.
 */
import type { TokenMatch } from './dictionary/TokenMatch';
import { isClaimed, type ClaimableToken } from './TokenClaim';

/** The matches starting at token `pos`, longest first (`DictionaryManager.findMatchesAtToken`). */
export type MatchesAt = (tokens: ClaimableToken[], pos: number) => TokenMatch[];

export interface PlacedPhrase {
  startIndex: number;
  match: TokenMatch;
}

/**
 * The longest phrase that holds the name at `nameStart` and may take its place, the one starting
 * nearest the name on a tie; null when the name keeps its claim.
 */
export function phraseHoldingName(
  tokens: ClaimableToken[],
  nameStart: number,
  name: TokenMatch,
  phrasesAt: MatchesAt,
  namesAt: MatchesAt
): PlacedPhrase | null {
  const nameEnd = nameStart + name.tokenLength;

  const mayPlace = (start: number, end: number): boolean => {
    for (let i = start; i < end; i++) {
      if (isClaimed(tokens[i])) return false;
      const longestName = namesAt(tokens, i)[0];
      if (longestName && i + longestName.tokenLength > end) return false;
    }
    return true;
  };

  let best: PlacedPhrase | null = null;
  for (let start = nameStart; start >= 0 && !isClaimed(tokens[start]); start--) {
    for (const match of phrasesAt(tokens, start)) {
      const end = start + match.tokenLength;
      if (end < nameEnd || match.word.length <= name.word.length) continue;
      if (best && match.word.length <= best.match.word.length) continue;
      if (mayPlace(start, end)) best = { startIndex: start, match };
    }
  }
  return best;
}
