import { describe, expect, test } from 'vitest';
import {
  buildSearchIndex,
  isFiltering,
  NO_BASKET_FILTERS,
  searchBasket,
  type BasketFilters,
} from '../BasketSearch';
import type { PatternTypeFilter } from '../EntryFilters';
import { buildFamilyIndex } from '../FamilyIndex';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const dictionaries = {
  characters: { 张: 'trương' },
  properNouns: {
    张三丰: entry('Trương Tam Phong'),
    张三: entry('Trương Tam'),
    李张三: entry('Lý Trương Tam'),
    三张: entry('Tam Trương'),
  },
  'properNouns-f_A': { 张三: entry('Trương Ba'), 王五: entry('Vương Ngũ thái') },
  phrases: { 天下: entry('thiên hạ zhang san') },
  patterns: { X张三: entry('X Trương Tam') },
};

const searchIndexOf = (...args: Parameters<typeof buildFamilyIndex>) =>
  buildSearchIndex(buildFamilyIndex(...args));

const index = (active: (id: string) => boolean = () => true) =>
  searchIndexOf(dictionaries, 'lexical', active);
const sources = (query: string, filters: Partial<BasketFilters> = {}) =>
  searchBasket(index(), query, { ...NO_BASKET_FILTERS, ...filters }).groups.map(
    (group) => group.source
  );

describe('ranking', () => {
  test('exact, then prefix, then contains, shorter sources first within a tier', () => {
    expect(sources('张三')).toEqual(['张三', '张三丰', '李张三']);
  });

  test('a translation-only match ranks after every source match', () => {
    expect(sources('trương tam')).toEqual(['张三', '张三丰', '李张三']);
    expect(sources('zhang')).toEqual(['天下']);
    expect(sources('三')).toEqual(['三张', '张三', '张三丰', '李张三']);
  });

  test('an empty query lists everything: shorter first, then display order', () => {
    // properNouns comes first in display order, then phrases, then the fiction dictionary.
    expect(sources('')).toEqual(['张三', '三张', '天下', '王五', '张三丰', '李张三']);
  });
});

describe('matching', () => {
  test('case-insensitive, diacritics significant', () => {
    expect(sources('TRƯƠNG BA')).toEqual(['张三']);
    expect(sources('thai')).toEqual([]);
    expect(sources('thái')).toEqual(['王五']);
  });

  test('a decomposed query still finds a composed translation', () => {
    const decomposed = 'tha' + String.fromCodePoint(0x301) + 'i';
    expect(sources(decomposed)).toEqual(['王五']);
  });

  test('a Han query matches sources only', () => {
    const withHanTranslation = searchIndexOf(
      { phrases: { 天下: entry('张三 in a translation') }, properNouns: { 张三: entry('x') } },
      'lexical',
      () => true
    );
    expect(
      searchBasket(withHanTranslation, '张三', NO_BASKET_FILTERS).groups.map((g) => g.source)
    ).toEqual(['张三']);
  });

  test('regex characters are plain text', () => {
    expect(sources('.*')).toEqual([]);
  });
});

describe('groups', () => {
  test('a translation matching on one copy brings the whole group', () => {
    const [group] = searchBasket(index(), 'trương ba', NO_BASKET_FILTERS).groups;
    expect(group.copies).toHaveLength(2);
  });
});

describe('filters', () => {
  const filtered = searchIndexOf(
    {
      properNouns: {
        张三: entry('Trương Tam', { semanticType: 'character' }),
        洛阳: entry('Lạc Dương', { semanticType: 'location' }),
      },
      phrases: {
        张三: entry('zhang san', { allowAsPatternVariable: true }),
        天下: entry('thiên hạ'),
      },
      'properNouns-f_A': { 洛阳: entry('Lạc Dương'), 李四: entry('Lý Tứ') },
    },
    'lexical',
    (id) => id !== 'properNouns-f_A'
  );
  const run = (filters: Partial<BasketFilters>, query = '') =>
    searchBasket(filtered, query, { ...NO_BASKET_FILTERS, ...filters });
  const names = (filters: Partial<BasketFilters>, query = '') =>
    run(filters, query).groups.map((group) => group.source);

  test('a dictionary chip keeps groups with a copy there, every copy still shown', () => {
    const result = run({ dictionaries: new Set(['properNouns-f_A']) });
    expect(result.groups.map((group) => group.source)).toEqual(['洛阳', '李四']);
    expect(result.groups[0].copies.map((copy) => copy.dictionaryId)).toEqual([
      'properNouns',
      'properNouns-f_A',
    ]);
  });

  test('each dictionary chip counts its matching copies, whatever chip is on', () => {
    const counts = run({ dictionaries: new Set(['phrases']) }, 'lạc').dictionaryCounts;
    expect(counts).toEqual(
      new Map([
        ['properNouns', 1],
        ['phrases', 0],
        ['properNouns-f_A', 1],
      ])
    );
  });

  test('the chip counts follow the other filters', () => {
    const counts = run({ activity: 'inactive' }).dictionaryCounts;
    expect(counts.get('properNouns-f_A')).toBe(2);
    expect(counts.get('properNouns')).toBe(0);
  });

  test('active and inactive', () => {
    expect(names({ activity: 'inactive' })).toEqual(['洛阳', '李四']);
    expect(names({ activity: 'active' })).toEqual(['张三', '洛阳', '天下']);
  });

  test('semantic types, with No Type', () => {
    expect(names({ semanticTypes: new Set(['location']) })).toEqual(['洛阳']);
    expect(names({ semanticTypes: new Set(['none']) })).toEqual(['张三', '洛阳', '天下', '李四']);
    expect(names({ semanticTypes: new Set(['none', 'character']) })).toEqual([
      '张三',
      '洛阳',
      '天下',
      '李四',
    ]);
  });

  test('VAR: a proper noun counts as on, its flag being never read', () => {
    expect(names({ variable: 'not-allowed' })).toEqual(['天下']);
    expect(names({ variable: 'allowed' })).toEqual(['张三', '洛阳', '李四']);
  });

  test('a translation match counts only on a copy the filters keep', () => {
    expect(names({}, 'zhang')).toEqual(['张三']);
    // Only the phrases copy reads "zhang san", and it has no type.
    expect(names({ semanticTypes: new Set(['character']) }, 'zhang')).toEqual([]);
    expect(names({ semanticTypes: new Set(['character']) }, '张三')).toEqual(['张三']);
  });

  test('pattern type, on patterns', () => {
    const patterns = searchIndexOf(
      {
        patterns: {
          X的Y: entry('Y của X'),
          X了: entry('X rồi'),
          好的: entry('được'),
          '第#章': entry('chương #'),
          Xích的: entry('của Xích'),
        },
      },
      'patterns',
      () => true
    );
    const of = (types: PatternTypeFilter[]) =>
      searchBasket(patterns, '', { ...NO_BASKET_FILTERS, patternTypes: new Set(types) }).groups.map(
        (group) => group.source
      );
    expect(of(['x-only'])).toEqual(['X了']);
    expect(of(['with-number'])).toEqual(['第#章']);
    // The X of Xích is part of a word, so that pattern has no variable.
    expect(of(['no-variable'])).toEqual(['好的', 'Xích的']);
    expect(of(['x-y', 'with-number'])).toEqual(['X的Y', '第#章']);
  });
});

describe('isFiltering', () => {
  /** Every filter on: one sample per field, so a field added to `BasketFilters` fails to
   * compile here until it has one. */
  const ON: BasketFilters = {
    dictionaries: new Set(['properNouns']),
    activity: 'inactive',
    semanticTypes: new Set(['character']),
    variable: 'allowed',
    patternTypes: new Set(['x-only']),
  };

  test('covers every field of NO_BASKET_FILTERS', () => {
    expect(Object.keys(ON).sort()).toEqual(Object.keys(NO_BASKET_FILTERS).sort());
  });

  test('is off with no filter on', () => {
    expect(isFiltering(NO_BASKET_FILTERS)).toBe(false);
    expect(isFiltering({ ...NO_BASKET_FILTERS, dictionaries: new Set() })).toBe(false);
  });

  test.each(Object.keys(ON) as (keyof BasketFilters)[])('is on with %s alone on', (key) => {
    expect(isFiltering({ ...NO_BASKET_FILTERS, [key]: ON[key] })).toBe(true);
  });
});
