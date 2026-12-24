/**
 * What a pattern's `#` takes for a Chinese numeral. The Candidate finder's pattern check reads both
 * (`reader/CandidatePatternCoverage.ts`), so they live apart from today's engine and stay when it is
 * deleted. This module imports nothing for that reason.
 */

/** The longest numeral converted without a 百分之 or 点 in it. */
export const MAX_NUMERAL_SPAN = 8;

export const NUMERAL_CHARS: ReadonlySet<string> = new Set('零一二两三四五六七八九十百千万');
