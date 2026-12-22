/**
 * A number never wins inside a longer phrase (ADR-120).
 *
 * Numbers run before phrases (ADR-004), so Phase 3 could claim part of a longer `phrases` entry
 * and Phase 4 never saw the entry whole: 十二 cut 十二生肖 ("12 con giáp"), which read
 * "12 sinh tiêu". Phase 3 places the phrases found here before it converts any number.
 *
 * The rule is ADR-119's, with the number in the name's place: the phrase must cover the whole number
 * and be longer, over tokens nothing has claimed, and must not cut a number at either end.
 */
import { phraseHoldingName, type MatchesAt, type PlacedPhrase } from './PhraseOverName';
import type { ClaimableToken } from './TokenClaim';

/** The number Phase 3 would convert at token `pos`: its text and its last token; null when none. */
export type NumberAt = (pos: number) => { originalText: string; endIndex: number } | null;

/** The phrases that take a number's place, in text order, never overlapping. Claims nothing. */
export function phrasesHoldingNumbers(
  tokens: ClaimableToken[],
  numberAt: NumberAt,
  phrasesAt: MatchesAt
): PlacedPhrase[] {
  const numbersAt: MatchesAt = (_tokens, pos) => {
    const number = numberAt(pos);
    if (!number) return [];
    const tokenLength = number.endIndex - pos + 1;
    return [{ word: number.originalText, translation: '', dictionary: '', tokenLength }];
  };

  const placed: PlacedPhrase[] = [];
  // First token past the last number or phrase: a phrase starting before it would cut that one
  let free = 0;
  for (let i = 0; i < tokens.length; i++) {
    const [number] = numbersAt(tokens, i);
    if (!number) continue;
    const floor = free;
    const phrase = phraseHoldingName(
      tokens,
      i,
      number,
      (tokenList, pos) => (pos < floor ? [] : phrasesAt(tokenList, pos)),
      numbersAt
    );
    if (phrase) placed.push(phrase);
    free = phrase ? phrase.startIndex + phrase.match.tokenLength : i + number.tokenLength;
    i = free - 1;
  }
  return placed;
}
