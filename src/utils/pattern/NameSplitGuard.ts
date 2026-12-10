/**
 * Phase 1 never splits a longer name (ADR-116).
 *
 * Patterns run before proper nouns (ADR-004), so a pattern could claim part of a longer active
 * proper noun and Phase 2 never saw it whole: `X的Y` took 牙医的秘密 out of the title
 * 牙医的秘密生活. A pattern result is dropped when an active proper noun overlaps it and covers
 * more characters; its tokens fall through to Phase 2. Such a name always reaches past the
 * result, so a result that holds a whole name (as a variable, say) is never dropped for it, and
 * at equal length the pattern keeps its claim, as an earlier start does in Phase 2's lookahead.
 *
 * One equal-length case gives way too: a name covering exactly the result's tokens, against a
 * pattern with variables. The name is the user's word for that very text, the pattern a generic
 * composition (`X的Y` read 吸血鬼的祭品 as "vật tế của ma cà rồng" over the title
 * "Vladimir's Offering"). A literal pattern (no variables) over the same span keeps its claim:
 * the user wrote both for that text, and the pattern runs first (ADR-116 addendum 2026-12-05).
 *
 * Lengths count the characters of semantic tokens only, the text a pattern variable reads.
 * Runs after Rust chose its results, so a pattern the dropped one beat in Rust's overlap
 * selection is not reconsidered (ADR-116 explains why that stays out of the WASM interface).
 */
import { isSemanticTokenType } from '../TokenHelpers';

export interface GuardToken {
  type: string;
  value: string;
  originalValue?: string;
}

/** A Phase 1 result's span: original token indices, both inclusive. */
export interface PatternSpan {
  startIndex: number;
  endIndex: number;
  /** The variables the pattern bound; absent or empty for a literal pattern. */
  variables?: Record<string, string> | null;
}

const hasVariables = (result: PatternSpan): boolean =>
  result.variables != null && Object.keys(result.variables).length > 0;

/** An active proper noun's span: original token indices, both inclusive. */
export interface NameSpan {
  start: number;
  end: number;
}

/** A result given up, and the name it gave way to: the first in text order when several qualify.
 * A name on exactly the result's span won by the equal-length rule, any other by being longer. */
export interface DroppedResult<R extends PatternSpan> {
  result: R;
  name: NameSpan;
}

/** Every result, in order, on one side or the other. Phase 1 uses `kept`; `dropped` is what
 * `bun run explain` prints. */
export interface NameSplitDecision<R extends PatternSpan> {
  kept: R[];
  dropped: DroppedResult<R>[];
}

/** The tokens the longest active proper noun starting at `pos` covers; 0 when none starts there. */
export type NameSpanAt = (pos: number) => number;

export function dropNameSplittingResults<R extends PatternSpan>(
  results: readonly R[],
  tokens: readonly GuardToken[],
  nameSpanAt: NameSpanAt
): NameSplitDecision<R> {
  if (results.length === 0) return { kept: [], dropped: [] };

  const charsIn = (start: number, end: number): number => {
    let count = 0;
    for (let i = start; i <= end && i < tokens.length; i++) {
      const token = tokens[i];
      if (isSemanticTokenType(token.type)) count += (token.originalValue ?? token.value).length;
    }
    return count;
  };

  const names: (NameSpan & { chars: number })[] = [];
  for (let pos = 0; pos < tokens.length; pos++) {
    if (!isSemanticTokenType(tokens[pos].type)) continue;
    const span = nameSpanAt(pos);
    if (span > 0)
      names.push({ start: pos, end: pos + span - 1, chars: charsIn(pos, pos + span - 1) });
  }

  const kept: R[] = [];
  const dropped: DroppedResult<R>[] = [];
  for (const result of results) {
    const chars = charsIn(result.startIndex, result.endIndex);
    const winner = names.find(
      (name) =>
        name.start <= result.endIndex &&
        name.end >= result.startIndex &&
        (name.chars > chars ||
          (name.start === result.startIndex &&
            name.end === result.endIndex &&
            hasVariables(result)))
    );
    if (winner) dropped.push({ result, name: { start: winner.start, end: winner.end } });
    else kept.push(result);
  }
  return { kept, dropped };
}
