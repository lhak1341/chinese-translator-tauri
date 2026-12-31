import { describe, expect, test } from 'vitest';
import { parseLineJump } from '../LineJump';

describe('parseLineJump', () => {
  test('a 1-based line becomes its 0-based index', () => {
    expect(parseLineJump('1', 43_359)).toBe(0);
    expect(parseLineJump(' 3202 ', 43_359)).toBe(3201);
  });

  test('is clamped into the book', () => {
    expect(parseLineJump('0', 100)).toBe(0);
    expect(parseLineJump('999999', 100)).toBe(99);
  });

  test('accepts thousands separators and full-width digits', () => {
    for (const typed of ['12,345', '12.345', '12 345']) {
      expect(parseLineJump(typed, 43_359), typed).toBe(12_344);
    }
    expect(parseLineJump('1.234.567', 2_000_000)).toBe(1_234_566);
    const fullWidth = [0xff11, 0xff12, 0xff13].map((c) => String.fromCodePoint(c)).join('');
    expect(parseLineJump(fullWidth, 43_359)).toBe(122);
  });

  test('anything that is not a whole number jumps nowhere', () => {
    expect(parseLineJump('', 100)).toBeNull();
    expect(parseLineJump('abc', 100)).toBeNull();
    expect(parseLineJump('-5', 100)).toBeNull();
    expect(parseLineJump('5', 0)).toBeNull();
    for (const typed of ['1.5', '1,5', '12.', '.123', '1234,567', '1,2345']) {
      expect(parseLineJump(typed, 43_359), typed).toBeNull();
    }
  });
});
