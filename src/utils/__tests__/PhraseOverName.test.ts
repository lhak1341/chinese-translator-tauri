import { describe, expect, test } from 'vitest';
import type { TokenMatch } from '../dictionary/TokenMatch';
import type { ClaimableToken } from '../TokenClaim';
import { phraseHoldingName, type MatchesAt } from '../PhraseOverName';

const toks = (text: string): ClaimableToken[] =>
  [...text].map((value) => ({ value, translated: null, translationSource: null }));

/** A lookup over `words`, one token per character, longest first as the real one returns. */
const lookup =
  (...words: string[]): MatchesAt =>
  (tokens, pos) => {
    const text = tokens
      .slice(pos)
      .map((t) => t.value)
      .join('');
    return words
      .filter((word) => text.startsWith(word))
      .sort((a, b) => b.length - a.length)
      .map((word) => ({ word, tokenLength: word.length }) as TokenMatch);
  };

/** Runs the rule for `name` where it first appears in `text`. */
function holding(text: string, name: string, phrases: string[], otherNames: string[] = []) {
  const tokens = toks(text);
  const match = { word: name, tokenLength: name.length } as TokenMatch;
  const names = lookup(name, ...otherNames);
  const found = phraseHoldingName(tokens, text.indexOf(name), match, lookup(...phrases), names);
  return found && [found.startIndex, found.match.word];
}

describe('phraseHoldingName (ADR-119)', () => {
  test('a longer phrase around the name takes its place', () => {
    expect(holding('知树大招风', '大招', ['树大招风'])).toEqual([1, '树大招风']);
  });

  test('a phrase starting or ending with the name counts as holding it', () => {
    expect(holding('天涯海角', '天涯', ['天涯海角'])).toEqual([0, '天涯海角']);
    expect(holding('电影院', '影院', ['电影院'])).toEqual([0, '电影院']);
  });

  test('the same text as the name keeps the name', () => {
    expect(holding('大招', '大招', ['大招'])).toBeNull();
  });

  test('a longer phrase that only overlaps the name keeps the name', () => {
    expect(holding('穆家人马', '穆家', ['家人马'])).toBeNull();
    expect(holding('一个人仙', '人仙', ['一个人'])).toBeNull();
  });

  test('a longer phrase that ends before the name keeps the name', () => {
    expect(holding('不知道大招', '大招', ['不知道'])).toBeNull();
  });

  test('a phrase over a token already claimed keeps the name', () => {
    const tokens = toks('树大招风');
    tokens[3].translated = 'gió';
    tokens[3].translationSource = 'patterns';
    const match = { word: '大招', tokenLength: 2 } as TokenMatch;
    expect(phraseHoldingName(tokens, 1, match, lookup('树大招风'), lookup('大招'))).toBeNull();
  });

  test('a phrase that would cut another name at its end keeps the name', () => {
    expect(holding('树大招风云', '大招', ['树大招风'], ['风云'])).toBeNull();
  });

  test('the longest holding phrase wins, and a refused one gives way to the next', () => {
    expect(holding('日月星辰', '辰', ['星辰', '日月星辰'])).toEqual([0, '日月星辰']);
    expect(holding('甲乙丙丁', '乙', ['甲乙', '甲乙丙'], ['丙丁'])).toEqual([0, '甲乙']);
  });
});
