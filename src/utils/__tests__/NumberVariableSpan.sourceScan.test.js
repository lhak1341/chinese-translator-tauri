/**
 * The longest numeral a pattern's `#` takes, written in two languages: the engine's own bound and
 * the one the Candidate finder's pattern check reads. If they differ, the check judges a pattern by
 * numerals the engine never gives it, or misses some it does. Scan-style: the Rust constant is read
 * as text.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_NUMERAL_SPAN } from '../pattern/Numerals';

const numbersRs = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src-tauri/src/engine/numbers.rs'
);

describe('number variable span, TypeScript and Rust', () => {
  const match = readFileSync(numbersRs, 'utf8').match(
    /pub const LONGEST_IN_PATTERN: usize = (\d+);/
  );

  it('finds the Rust constant (liveness)', () => {
    expect(match).not.toBeNull();
  });

  it('is the longest numeral the pattern check reads', () => {
    expect(Number(match?.[1])).toBe(MAX_NUMERAL_SPAN);
  });
});
