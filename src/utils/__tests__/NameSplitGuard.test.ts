import { describe, test, expect } from 'vitest';
import { dropNameSplittingResults, type GuardToken } from '../pattern/NameSplitGuard';

const chars = (text: string): GuardToken[] =>
  [...text].map((value) => ({ type: /\s/.test(value) ? 'whitespace' : 'chinese_char', value }));

/** A name lookup over fixed spans: `{ startToken: tokenCount }`. */
const namesAt = (spans: Record<number, number>) => (pos: number) => spans[pos] ?? 0;

const allKept = <R>(results: R[]) => ({ kept: results, dropped: [] });

describe('dropNameSplittingResults', () => {
  // 牙医的秘密生活: the pattern X的Y took 牙医的秘密 (tokens 0-4) out of the 7-character title.
  test('drops a result inside a longer name', () => {
    const results = [{ startIndex: 0, endIndex: 4 }];
    expect(dropNameSplittingResults(results, chars('牙医的秘密生活'), namesAt({ 0: 7 }))).toEqual({
      kept: [],
      dropped: [{ result: results[0], name: { start: 0, end: 6 } }],
    });
  });

  test('drops a result a longer name reaches into from the left', () => {
    const results = [{ startIndex: 2, endIndex: 4 }];
    expect(dropNameSplittingResults(results, chars('甲乙丙丁戊'), namesAt({ 0: 4 }))).toEqual({
      kept: [],
      dropped: [{ result: results[0], name: { start: 0, end: 3 } }],
    });
  });

  test('names the first of several longer names in text order', () => {
    const results = [{ startIndex: 2, endIndex: 3 }];
    const { dropped } = dropNameSplittingResults(
      results,
      chars('甲乙丙丁戊己庚'),
      namesAt({ 0: 3, 3: 4 })
    );
    expect(dropped).toEqual([{ result: results[0], name: { start: 0, end: 2 } }]);
  });

  test('keeps a result that holds the whole name', () => {
    const results = [{ startIndex: 0, endIndex: 9 }];
    const tokens = chars('牙医的秘密生活的秘密');
    expect(dropNameSplittingResults(results, tokens, namesAt({ 0: 7 }))).toEqual(allKept(results));
  });

  // ADR-116 addendum: X的Y read the title 吸血鬼的祭品 as "vật tế của ma cà rồng".
  test('drops a pattern with variables that a name covers exactly', () => {
    const results = [{ startIndex: 0, endIndex: 5, variables: { X: '吸血鬼', Y: '祭品' } }];
    expect(dropNameSplittingResults(results, chars('吸血鬼的祭品'), namesAt({ 0: 6 }))).toEqual({
      kept: [],
      dropped: [{ result: results[0], name: { start: 0, end: 5 } }],
    });
  });

  test('keeps a literal pattern that a name covers exactly', () => {
    const tokens = chars('吸血鬼的祭品');
    const literal = [{ startIndex: 0, endIndex: 5 }];
    expect(dropNameSplittingResults(literal, tokens, namesAt({ 0: 6 }))).toEqual(allKept(literal));
    const empty = [{ startIndex: 0, endIndex: 5, variables: {} }];
    expect(dropNameSplittingResults(empty, tokens, namesAt({ 0: 6 }))).toEqual(allKept(empty));
  });

  test('keeps a result an equally long name overlaps', () => {
    const results = [{ startIndex: 0, endIndex: 2 }];
    expect(dropNameSplittingResults(results, chars('甲乙丙丁'), namesAt({ 1: 3 }))).toEqual(
      allKept(results)
    );
  });

  test('keeps a result no name touches, and drops only the one that splits a name', () => {
    const kept = { startIndex: 0, endIndex: 1 };
    const split = { startIndex: 3, endIndex: 4 };
    const tokens = chars('甲乙丙丁戊己庚');
    expect(dropNameSplittingResults([kept, split], tokens, namesAt({ 3: 4 }))).toEqual({
      kept: [kept],
      dropped: [{ result: split, name: { start: 3, end: 6 } }],
    });
  });

  test('keeps a result that starts after a longer name ends', () => {
    const results = [{ startIndex: 4, endIndex: 5 }];
    expect(dropNameSplittingResults(results, chars('甲乙丙丁戊己'), namesAt({ 0: 4 }))).toEqual(
      allKept(results)
    );
  });

  // A space inside a name's span (墨 子) is not a character the name has over the pattern.
  test('counts only semantic characters', () => {
    const results = [{ startIndex: 0, endIndex: 1 }];
    expect(dropNameSplittingResults(results, chars('甲乙 丙'), namesAt({ 0: 3 }))).toEqual(
      allKept(results)
    );
    expect(dropNameSplittingResults(results, chars('甲乙 丙丁'), namesAt({ 0: 4 }))).toEqual({
      kept: [],
      dropped: [{ result: results[0], name: { start: 0, end: 3 } }],
    });
  });
});
