import { describe, expect, test } from 'vitest';
import type { TokenMatch } from '../dictionary/TokenMatch';
import type { ClaimableToken } from '../TokenClaim';
import { phrasesHoldingNumbers, type NumberAt } from '../PhraseOverNumber';

const toks = (text: string): ClaimableToken[] =>
  [...text].map((value) => ({ value, translated: null, translationSource: null }));

/** Runs the rule over `text`, one token per character, with fixed numbers and phrases. */
function holding(text: string, numbers: string[], phrases: string[], tokens = toks(text)) {
  const longest = (words: string[], pos: number) =>
    words.filter((w) => text.startsWith(w, pos)).sort((a, b) => b.length - a.length);
  const numberAt: NumberAt = (pos) => {
    const [word] = longest(numbers, pos);
    return word ? { originalText: word, endIndex: pos + word.length - 1 } : null;
  };
  return phrasesHoldingNumbers(tokens, numberAt, (_tokens, pos) =>
    longest(phrases, pos).map((word) => ({ word, tokenLength: word.length }) as TokenMatch)
  ).map((p) => [p.startIndex, p.match.word]);
}

describe('phrasesHoldingNumbers (ADR-120)', () => {
  test('a longer phrase takes the place of a number at its start, middle or end', () => {
    expect(holding('是十二生肖', ['十二'], ['十二生肖'])).toEqual([[1, '十二生肖']]);
    expect(holding('过二十日', ['二十'], ['过二十日'])).toEqual([[0, '过二十日']]);
    expect(holding('一五一十', ['一十'], ['一五一十'])).toEqual([[0, '一五一十']]);
  });

  test('the same text as the number keeps the number', () => {
    expect(holding('十二', ['十二'], ['十二'])).toEqual([]);
  });

  test('a phrase that only overlaps the number keeps the number', () => {
    expect(holding('三十分钟', ['三十'], ['十分钟'])).toEqual([]);
  });

  test('a phrase that would cut another number at its end keeps the number', () => {
    expect(holding('十二比三十', ['十二', '三十'], ['十二比三'])).toEqual([]);
  });

  test('a phrase that would cut the number before it keeps both numbers', () => {
    // 二十 is not a number of its own here, so only the walk knows 三百二 reaches into the phrase
    expect(holding('三百二十五元', ['三百二', '十五'], ['二十五元'])).toEqual([]);
  });

  test('a phrase over a claimed token keeps the number', () => {
    const tokens = toks('十二生肖');
    tokens[3].translated = 'tiêu';
    tokens[3].translationSource = 'properNouns';
    expect(holding('十二生肖', ['十二'], ['十二生肖'], tokens)).toEqual([]);
  });

  test('one phrase per place: a phrase holding two numbers is returned once', () => {
    expect(holding('十二比十三胜', ['十二', '十三'], ['十二比十三'])).toEqual([[0, '十二比十三']]);
  });

  test('a phrase never overlaps one already placed', () => {
    const numbers = ['十二', '十三', '十五'];
    const phrases = ['十二比十三胜', '胜十五'];
    expect(holding('十二比十三胜十五', numbers, phrases)).toEqual([[0, '十二比十三胜']]);
  });
});
