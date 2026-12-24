import { describe, expect, test } from 'vitest';
import { describeImpact, dictionaryReach, moveImpact } from '../DictionaryReach';
import { makeBookRecord } from '../../reader/records/__tests__/bookRecordFixture';
import type { BookRecords } from '../../../types/ReaderTypes';

const set = (...ids: string[]) => ({ activeProperNouns: ids, defaultQuickAddDictionary: null });

/** Five books: one never opened (no set, no binding), one bound to novel A reading a theme, one
 * bound to novel B without the root dictionary, one answered "none" reading a custom one. */
const RECORDS: BookRecords = {
  fresh: makeBookRecord({ fingerprint: 'fresh', title: 'Fresh' }),
  a: makeBookRecord({
    fingerprint: 'a',
    title: 'A',
    binding: { fictionDictionary: 'properNouns-f_A' },
    dictionarySet: set('properNouns', 'properNouns-_Theme'),
  }),
  b: makeBookRecord({
    fingerprint: 'b',
    title: 'B',
    binding: { fictionDictionary: 'properNouns-f_B' },
    dictionarySet: set('properNouns-_Theme'),
  }),
  none: makeBookRecord({
    fingerprint: 'none',
    title: 'None',
    binding: { fictionDictionary: null },
    dictionarySet: set('properNouns', 'properNouns-Custom'),
  }),
};

const reach = (id: string) => [...dictionaryReach(id, RECORDS)].sort();

describe('dictionaryReach', () => {
  test('phrases and root patterns reach every book, never-opened ones included', () => {
    expect(reach('phrases')).toEqual(['a', 'b', 'fresh', 'none']);
    expect(reach('patterns')).toEqual(['a', 'b', 'fresh', 'none']);
  });

  test('root properNouns reaches the books whose set holds it and the books with none saved', () => {
    expect(reach('properNouns')).toEqual(['a', 'fresh', 'none']);
  });

  test('a fiction dictionary reaches the one book bound to it', () => {
    expect(reach('properNouns-f_A')).toEqual(['a']);
    expect(reach('properNouns-f_Unbound')).toEqual([]);
  });

  test('a generic or custom dictionary reaches the books whose set names it', () => {
    expect(reach('properNouns-_Theme')).toEqual(['a', 'b']);
    expect(reach('properNouns-Custom')).toEqual(['none']);
  });

  test("a pair's patterns half reaches what its proper-nouns half does", () => {
    expect(reach('patterns-f_B')).toEqual(['b']);
    expect(reach('patterns-_Theme')).toEqual(['a', 'b']);
  });

  test('no books, no reach', () => {
    expect([...dictionaryReach('phrases', {})]).toEqual([]);
  });
});

describe('moveImpact', () => {
  const titles = (books: readonly { title: string; entries: number }[]) =>
    books.map((book) => `${book.title}:${book.entries}`);

  test("the source's reach minus the target's loses the entries; the reverse gains them", () => {
    // Novel A's names into the theme both A and B read: B gains, nobody loses.
    const intoTheme = moveImpact(
      [
        { key: '张三', before: ['properNouns-f_A'], after: ['properNouns-_Theme'] },
        { key: '李四', before: ['properNouns-f_A'], after: ['properNouns-_Theme'] },
      ],
      RECORDS
    );
    expect(titles(intoTheme.losing)).toEqual([]);
    expect(titles(intoTheme.gaining)).toEqual(['B:2']);
    expect(intoTheme.lostEntries).toBe(0);
    expect(intoTheme.gainedEntries).toBe(2);

    // The theme's names into the custom dictionary only None reads.
    const intoCustom = moveImpact(
      [{ key: '王五', before: ['properNouns-_Theme'], after: ['properNouns-Custom'] }],
      RECORDS
    );
    expect(titles(intoCustom.losing)).toEqual(['A:1', 'B:1']);
    expect(titles(intoCustom.gaining)).toEqual(['None:1']);
  });

  test('a book reading both the source and the target is not changed (a proper noun into phrases)', () => {
    const impact = moveImpact(
      [{ key: '张三', before: ['properNouns'], after: ['phrases'] }],
      RECORDS
    );
    // Only B, which does not read the root dictionary, reads it now.
    expect(titles(impact.losing)).toEqual([]);
    expect(titles(impact.gaining)).toEqual(['B:1']);
  });

  test('a book still reading a copy left behind loses nothing', () => {
    const impact = moveImpact(
      [
        {
          key: '张三',
          before: ['properNouns-f_A', 'properNouns-f_B'],
          after: ['properNouns-Custom', 'properNouns-f_B'],
        },
      ],
      RECORDS
    );
    expect(titles(impact.losing)).toEqual(['A:1']);
  });

  test('a book that already read the entry in the target gains nothing', () => {
    const impact = moveImpact(
      [
        {
          key: '张三',
          before: ['properNouns-f_A', 'properNouns-Custom'],
          after: ['properNouns-Custom'],
        },
      ],
      RECORDS
    );
    expect(titles(impact.losing)).toEqual(['A:1']);
    expect(titles(impact.gaining)).toEqual([]);
  });

  test('books are listed most entries first, then by title', () => {
    const impact = moveImpact(
      [
        { key: '一', before: ['properNouns-_Theme'], after: ['properNouns-Custom'] },
        { key: '二', before: ['properNouns-f_B'], after: ['properNouns-Custom'] },
      ],
      RECORDS
    );
    expect(titles(impact.losing)).toEqual(['B:2', 'A:1']);
    expect(impact.lostEntries).toBe(2);
  });
});

describe('describeImpact', () => {
  const book = (title: string, entries: number) => ({ fingerprint: title, title, entries });

  test('names how many books lose and gain how many entries', () => {
    expect(
      describeImpact({
        losing: [book('A', 14), book('B', 3), book('C', 1)],
        gaining: [book('D', 2)],
        lostEntries: 14,
        gainedEntries: 2,
      })
    ).toBe('3 books lose 14 entries · 1 gains 2');
    expect(
      describeImpact({ losing: [book('A', 1)], gaining: [], lostEntries: 1, gainedEntries: 0 })
    ).toBe('1 book loses 1 entry');
    expect(
      describeImpact({
        losing: [],
        gaining: [book('A', 3), book('B', 3)],
        lostEntries: 0,
        gainedEntries: 3,
      })
    ).toBe('2 books gain 3 entries');
  });

  test('says nothing when no book changes', () => {
    expect(
      describeImpact({ losing: [], gaining: [], lostEntries: 0, gainedEntries: 0 })
    ).toBeNull();
  });
});
