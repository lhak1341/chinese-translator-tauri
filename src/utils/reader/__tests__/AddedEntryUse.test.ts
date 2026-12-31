import { describe, expect, it } from 'vitest';
import type { NativeSpan, NativeVariable } from '../../../types/NativeEngineTypes';
import { unusedEntryMessage } from '../AddedEntryUse';

const TEXT = '看宗主的石室。';
const at = (word: string) => ({
  start: TEXT.indexOf(word),
  end: TEXT.indexOf(word) + word.length,
});
const place = (word: string) => ({ text: TEXT, ...at(word) });
const span = (
  word: string,
  kind: NativeSpan['kind'],
  origin: NativeSpan['origin'],
  variables: NativeVariable[] = []
): NativeSpan => ({ source: at(word), output: null, kind, translation: null, origin, variables });
const from = (dictionary: string, key: string) => ({ dictionary, key });
const variable = (
  letter: string,
  word: string,
  origin: NativeVariable['origin'],
  within?: NativeVariable['within']
): NativeVariable => ({ letter, source: at(word), output: null, translation: '', origin, within });

const LOOK = span('看', 'character', from('characters', '看'));
const STOP = span('。', 'punctuation', from('punctuation', '。'));
const PATTERN = span('宗主的石室', 'pattern', from('patterns', 'X的Y'), [
  variable('X', '宗主', from('phrases', '宗主')),
  variable('Y', '石室', from('patterns', '石X'), [from('characters', '室')]),
]);
const SPANS = [LOOK, PATTERN, STOP];
const phrase = (source: string) => ({ dictionaryId: 'phrases', source });

describe('unusedEntryMessage', () => {
  it('names the entry that won, and the pattern it is by its key', () => {
    expect(unusedEntryMessage(phrase('主的'), place('主的'), SPANS)).toBe(
      'Saved, but “宗主的石室” (pattern X的Y in patterns) was used here'
    );
  });

  it('says nothing for an entry that is used: by itself, in a pattern, or in one inside it', () => {
    const used = (dictionaryId: string, source: string, word: string) =>
      unusedEntryMessage({ dictionaryId, source }, place(word), SPANS);
    expect(used('characters', '看', '看')).toBeNull();
    expect(used('patterns', 'X的Y', '宗主的石室')).toBeNull();
    expect(used('phrases', '宗主', '宗主')).toBeNull();
    expect(used('characters', '室', '室')).toBeNull();
  });

  it('finds the place of a key saved in NFC in a text that is not', () => {
    // An e and its accent, two characters that NFC makes one, before the selected 金.
    const text = 'e\u0301\uF90A。';
    const spans: NativeSpan[] = [
      { ...LOOK, source: { start: 2, end: 3 }, origin: from('characters', '\u91D1') },
    ];
    expect(unusedEntryMessage(phrase('\u91D1'), { text, start: 2, end: 3 }, spans)).toBe(
      'Saved, but “\uF90A” (character in characters) was used here'
    );
  });

  it('the same key in another dictionary is another entry', () => {
    expect(
      unusedEntryMessage({ dictionaryId: 'properNouns', source: '看' }, place('看'), SPANS)
    ).toBe('Saved, but “看” (character in characters) was used here');
  });

  it('an entry used only elsewhere in the line is not used here', () => {
    const twice = '看宗主看';
    const spans: NativeSpan[] = [
      { ...LOOK, source: { start: 0, end: 1 } },
      {
        ...LOOK,
        kind: 'name',
        origin: from('properNouns', '宗主看'),
        source: { start: 1, end: 4 },
      },
    ];
    const saved = { dictionaryId: 'characters', source: '看' };
    expect(unusedEntryMessage(saved, { text: twice, start: 3, end: 4 }, spans)).toBe(
      'Saved, but “宗主看” (name in properNouns) was used here'
    );
  });

  it('names three winners at most, no punctuation among them', () => {
    const characters = ['看', '宗', '主', '的', '石'].map((c) =>
      span(c, 'character', from('characters', c))
    );
    const whole = { text: TEXT, start: 0, end: TEXT.length };
    expect(unusedEntryMessage(phrase(TEXT), whole, [...characters, STOP])).toBe(
      'Saved, but “看” (character in characters) + “宗” (character in characters) + “主” (character in characters) + 2 more were used here'
    );
  });

  it('says so when no entry is used, as for a dictionary that is off', () => {
    const spans = ['宗', '主'].map((c) => span(c, 'untranslated', null));
    expect(unusedEntryMessage(phrase('宗主'), place('宗主'), spans)).toBe(
      'Saved, but no entry is used here. Is its dictionary turned on?'
    );
  });

  it('says nothing when the form was changed to text that is not here; a pattern is always asked', () => {
    expect(unusedEntryMessage(phrase('石室'), place('看'), SPANS)).toBeNull();
    expect(unusedEntryMessage(phrase('别处'), place('看'), SPANS)).toBeNull();
    expect(
      unusedEntryMessage({ dictionaryId: 'patterns-f_A', source: '看X' }, place('看'), SPANS)
    ).toBe('Saved, but “看” (character in characters) was used here');
  });

  it('a key changed to a longer one over the place is still judged', () => {
    expect(unusedEntryMessage(phrase('看宗主'), place('宗主'), SPANS)).toContain('was used here');
  });
});
