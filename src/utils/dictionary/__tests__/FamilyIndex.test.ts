import { describe, expect, test } from 'vitest';
import { buildFamilyIndex, groupKey } from '../FamilyIndex';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const allActive = () => true;

const holders = (index: ReturnType<typeof buildFamilyIndex>, source: string) =>
  index.bySource.get(source)?.map((copy) => copy.dictionaryId);

describe('which dictionaries are read', () => {
  test('dictionaries in display order, never disk order', () => {
    const index = buildFamilyIndex(
      {
        'properNouns-f_A': { 张三: entry('Trương Ba') },
        phrases: { 张三: entry('trương tam') },
        properNouns: { 张三: entry('Trương Tam') },
      },
      'lexical',
      allActive
    );
    expect(index.dictionaryIds).toEqual(['properNouns', 'phrases', 'properNouns-f_A']);
    expect(holders(index, '张三')).toEqual(['properNouns', 'phrases', 'properNouns-f_A']);
  });

  test('lookup tables are never read', () => {
    const index = buildFamilyIndex(
      { characters: { 天: 'thiên' }, conversion: { 天: '天' }, phrases: { 天: entry('trời') } },
      'lexical',
      allActive
    );
    expect(index.dictionaryIds).toEqual(['phrases']);
    expect(holders(index, '天')).toEqual(['phrases']);
  });

  test('only the family asked for: a pattern and a phrase of one source are in separate indexes', () => {
    const dictionaries = {
      patterns: { X的Y: entry('Y của X') },
      'patterns-f_Novel': { X的Y: entry('Y của X') },
      phrases: { X的Y: entry('?') },
    };
    expect(holders(buildFamilyIndex(dictionaries, 'patterns', allActive), 'X的Y')).toEqual([
      'patterns',
      'patterns-f_Novel',
    ]);
    expect(holders(buildFamilyIndex(dictionaries, 'lexical', allActive), 'X的Y')).toEqual([
      'phrases',
    ]);
  });

  test('an unread dictionary, absent from the snapshot, is left out', () => {
    const index = buildFamilyIndex({ phrases: { 天: entry('trời') } }, 'lexical', allActive);
    expect(index.dictionaryIds).toEqual(['phrases']);
  });
});

describe('what each copy carries', () => {
  test('sources in the order of their first copy, copies with their fields and activity', () => {
    const dictionaries = {
      'properNouns-A': { 乙: entry('b'), 丙: 'c' },
      properNouns: { 甲: entry('a', { semanticType: 'character' }), 乙: entry('bb') },
    };
    const index = buildFamilyIndex(dictionaries, 'lexical', (id) => id === 'properNouns');
    expect([...index.bySource.keys()]).toEqual(['甲', '乙', '丙']);
    expect(index.bySource.get('乙')).toEqual([
      expect.objectContaining({ dictionaryId: 'properNouns', active: true }),
      expect.objectContaining({ dictionaryId: 'properNouns-A', active: false }),
    ]);
    expect(index.bySource.get('甲')?.[0].fields.semanticType).toBe('character');
    expect(index.bySource.get('丙')?.[0].fields.translation).toBe('c');
    expect(index.dictionaries).toBe(dictionaries);
  });

  test('a group key tells the two families apart', () => {
    expect(groupKey('lexical', '天')).not.toBe(groupKey('patterns', '天'));
  });
});
