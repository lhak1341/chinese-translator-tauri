import { describe, expect, test } from 'vitest';
import {
  buildDuplicateGroups,
  matchesWorklistQuery,
  passesWorklistFilter,
  type DuplicateGroup,
  type WorklistFilter,
} from '../DuplicateGroups';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const allActive = () => true;

function only(groups: DuplicateGroup[], source: string): DuplicateGroup {
  const found = groups.filter((group) => group.source === source);
  expect(found).toHaveLength(1);
  return found[0];
}

function filtersOf(group: DuplicateGroup): WorklistFilter[] {
  return (['differs', 'same', 'inactive', 'perNovel', 'all'] as const).filter((f) =>
    passesWorklistFilter(group, f, false)
  );
}

describe('which copies form a group', () => {
  test('a source held by two dictionaries of one family is a group, its copies in display order', () => {
    const groups = buildDuplicateGroups(
      {
        'properNouns-_Theme': { 张三: entry('Trương Tam') },
        phrases: { 张三: entry('trương tam') },
        properNouns: { 张三: entry('Trương Tam') },
      },
      'lexical',
      allActive
    );
    expect(only(groups, '张三').copies.map((copy) => copy.dictionaryId)).toEqual([
      'properNouns',
      'phrases',
      'properNouns-_Theme',
    ]);
  });

  test('a source held as a pattern and as a phrase forms no group in either family', () => {
    const dictionaries = {
      phrases: { 天上: entry('trên trời') },
      patterns: { 天上: entry('trên trời') },
    };
    expect(buildDuplicateGroups(dictionaries, 'lexical', allActive)).toEqual([]);
    expect(buildDuplicateGroups(dictionaries, 'patterns', allActive)).toEqual([]);
  });

  test('lookup tables are never read', () => {
    const groups = buildDuplicateGroups(
      { characters: { 天: 'thiên' }, conversion: { 天: '天' }, phrases: { 天: entry('trời') } },
      'lexical',
      allActive
    );
    expect(groups).toEqual([]);
  });

  test('the patterns family groups pattern dictionaries only', () => {
    const groups = buildDuplicateGroups(
      {
        patterns: { X的Y: entry('Y của X') },
        'patterns-f_Novel': { X的Y: entry('Y của X') },
        phrases: { X的Y: entry('?') },
      },
      'patterns',
      allActive
    );
    expect(only(groups, 'X的Y').copies.map((copy) => copy.dictionaryId)).toEqual([
      'patterns',
      'patterns-f_Novel',
    ]);
  });

  test('more copies first, then by source', () => {
    const groups = buildDuplicateGroups(
      {
        properNouns: { 乙: entry('b'), 甲: entry('a'), 丙: entry('c') },
        'properNouns-A': { 乙: entry('b'), 甲: entry('a'), 丙: entry('c') },
        'properNouns-B': { 丙: entry('c') },
      },
      'lexical',
      allActive
    );
    expect(groups.map((group) => group.source)).toEqual(['丙', '乙', '甲']);
  });
});

describe('how a group is classified', () => {
  test('a different translation differs', () => {
    const group = only(
      buildDuplicateGroups(
        {
          properNouns: { 张三: entry('Trương Tam') },
          'properNouns-_A': { 张三: entry('Trương Ba') },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['differs', 'all']);
  });

  test('the same translation with a different semantic type differs', () => {
    const group = only(
      buildDuplicateGroups(
        {
          properNouns: { 张三: entry('Trương Tam', { semanticType: 'character' }) },
          'properNouns-_A': { 张三: entry('Trương Tam', { semanticType: 'location' }) },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(group.differs).toBe(true);
  });

  test('different X/Y variable types differ; the same types in another order do not', () => {
    const build = (a: Record<string, string[]>, b: Record<string, string[]>) =>
      only(
        buildDuplicateGroups(
          {
            patterns: { X的Y: entry('Y của X', { allowedVariableTypes: a }) },
            'patterns-_A': { X的Y: entry('Y của X', { allowedVariableTypes: b }) },
          },
          'patterns',
          allActive
        ),
        'X的Y'
      );
    expect(build({ X: ['character'] }, { X: ['location'] }).differs).toBe(true);
    expect(
      build(
        { X: ['character', 'location'], Y: ['object'] },
        { Y: ['object'], X: ['location', 'character'] }
      ).differs
    ).toBe(false);
  });

  test("a proper noun's stored VAR flag is not compared: it is never read", () => {
    const group = only(
      buildDuplicateGroups(
        {
          properNouns: { 张三: entry('Trương Tam', { allowAsPatternVariable: false }) },
          phrases: { 张三: entry('Trương Tam', { allowAsPatternVariable: true }) },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['same', 'all']);
  });

  test('where VAR is read, a copy with VAR off and one with it on differ', () => {
    const group = only(
      buildDuplicateGroups(
        {
          patterns: { 天上: entry('trên trời', { allowAsPatternVariable: false }) },
          'patterns-_A': { 天上: entry('trên trời', { allowAsPatternVariable: true }) },
        },
        'patterns',
        allActive
      ),
      '天上'
    );
    expect(group.differs).toBe(true);
  });

  test('copies that differ only in fiction dictionaries are per novel, not Differs', () => {
    const group = only(
      buildDuplicateGroups(
        {
          'properNouns-f_A': { 张三: entry('Trương Tam') },
          'properNouns-f_B': { 张三: entry('Trương Ba') },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['perNovel', 'all']);
  });

  test('fiction copies that agree stay under Same translation', () => {
    const group = only(
      buildDuplicateGroups(
        {
          'properNouns-f_A': { 张三: entry('Trương Tam') },
          'properNouns-f_B': { 张三: entry('Trương Tam') },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['same', 'all']);
  });

  test('a fiction copy against a generic one is a real disagreement', () => {
    const group = only(
      buildDuplicateGroups(
        {
          'properNouns-f_A': { 张三: entry('Trương Tam') },
          'properNouns-_Theme': { 张三: entry('Trương Ba') },
        },
        'lexical',
        allActive
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['differs', 'all']);
  });

  test('a copy in an inactive dictionary puts the group under Involves inactive', () => {
    const group = only(
      buildDuplicateGroups(
        {
          properNouns: { 张三: entry('Trương Tam') },
          'properNouns-_A': { 张三: entry('Trương Tam') },
        },
        'lexical',
        (id) => id !== 'properNouns-_A'
      ),
      '张三'
    );
    expect(filtersOf(group)).toEqual(['same', 'inactive', 'all']);
    expect(group.copies.map((copy) => copy.active)).toEqual([true, false]);
  });
});

describe('the text box', () => {
  const group = only(
    buildDuplicateGroups(
      {
        properNouns: { 张三: entry('Trương Tam') },
        'properNouns-_A': { 张三: entry('Trương Ba') },
      },
      'lexical',
      allActive
    ),
    '张三'
  );

  test.each([
    ['', true],
    ['张', true],
    ['trương ba', true],
    ['TAM', true],
    ['李', false],
    ['truong', false],
  ])('%j matches: %s', (query, expected) => {
    expect(matchesWorklistQuery(group, query)).toBe(expected);
  });
});
