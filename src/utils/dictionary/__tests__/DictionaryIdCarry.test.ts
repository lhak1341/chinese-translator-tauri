/**
 * Carrying a dictionary's new id into every saved file that names it (GLOSSARY.md "Dictionary id
 * holder"), over the real book records, marks and config on fake files: each holder, for a
 * rename, a promotion and a demotion, written and failing to write.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  bindingAfterRename,
  carryDictionaryId,
  renameKind,
  type CarryResult,
} from '../DictionaryIdCarry';
import type { DictionaryRename } from '../DictionaryIdClassifier';
import type { BookBinding } from '../../../types/ReaderTypes';
import { invalidateIntentionalMarks } from '../IntentionalMarksBackend';
import { invalidateBookRecords } from '../../reader/records/BookRecordsBackend';
import { makeBookRecord } from '../../reader/records/__tests__/bookRecordFixture';
import { installFakeAppFile } from '../../../test/fakeAppFile';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';
import type { BookRecords } from '../../../types/ReaderTypes';

vi.mock(import('../../logger'), () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() } as never,
}));

const ROOT = 'properNouns';
const FICTION = 'properNouns-f_X';
const GENERIC = 'properNouns-_X';

let books: ReturnType<typeof installFakeAppFile<BookRecords>>;
let marks: ReturnType<typeof installFakeAppFile<unknown>>;
let config: ReturnType<typeof installFakeConfigDisk>;

const book = (fingerprint: string) => {
  const { binding, dictionarySet } = books.disk.data[fingerprint];
  return { bound: binding?.fictionDictionary, reads: dictionarySet?.activeProperNouns };
};
const marked = () =>
  (marks.disk.data as { marks: { dictionaryIds: string[] }[] }).marks.map((m) => m.dictionaryIds);
const preset = () =>
  (config.disk.raw.dictionaryPresets as { dictionaries: string[] }[])[0].dictionaries;

beforeEach(() => {
  invalidateBookRecords();
  invalidateIntentionalMarks();
  (window as unknown as { electronAPI: unknown }).electronAPI = {};
  const reads = (...ids: string[]) => ({
    activeProperNouns: [ROOT, ...ids],
    defaultQuickAddDictionary: null,
  });
  books = installFakeAppFile<BookRecords>(
    { load: 'loadBookRecords', save: 'saveBookRecords' },
    {
      bound: makeBookRecord({
        fingerprint: 'bound',
        binding: { fictionDictionary: FICTION },
        dictionarySet: reads(),
      }),
      themed: makeBookRecord({
        fingerprint: 'themed',
        binding: { fictionDictionary: null },
        dictionarySet: reads(GENERIC),
      }),
    }
  );
  marks = installFakeAppFile<unknown>(
    { load: 'loadIntentionalMarks', save: 'saveIntentionalMarks' },
    {
      marks: [
        { family: 'lexical', source: '张三', dictionaryIds: [ROOT, FICTION] },
        { family: 'lexical', source: '李四', dictionaryIds: [ROOT, GENERIC] },
        { family: 'patterns', source: 'X的Y', dictionaryIds: ['patterns', 'patterns-f_X'] },
        { family: 'patterns', source: 'X上', dictionaryIds: ['patterns', 'patterns-_X'] },
      ],
    }
  );
  config = installFakeConfigDisk({
    activeProperNouns: [ROOT],
    dictionaryPresets: [{ name: 'Chung', dictionaries: ['properNouns-_Other', GENERIC] }],
  });
});

/** What each change leaves in each file. `touchesPreset` is
 * false where a preset has nothing to write: it never holds fiction. */
const CHANGES = [
  {
    change: 'a fiction rename',
    from: FICTION,
    to: 'properNouns-f_Moi',
    book: 'bound',
    after: { bound: 'properNouns-f_Moi', reads: [ROOT] },
    marks: ['properNouns-f_Moi', 'patterns-f_Moi'],
    preset: ['properNouns-_Other', GENERIC],
    touchesPreset: false,
  },
  {
    change: 'a generic rename',
    from: GENERIC,
    to: 'properNouns-_Moi',
    book: 'themed',
    after: { bound: null, reads: [ROOT, 'properNouns-_Moi'] },
    marks: ['properNouns-_Moi', 'patterns-_Moi'],
    preset: ['properNouns-_Other', 'properNouns-_Moi'],
    touchesPreset: true,
  },
  {
    // The books bound to it keep its names, in their sets.
    change: 'a promotion',
    from: FICTION,
    to: 'properNouns-_Moi',
    book: 'bound',
    after: { bound: null, reads: [ROOT, 'properNouns-_Moi'] },
    marks: ['properNouns-_Moi', 'patterns-_Moi'],
    preset: ['properNouns-_Other', GENERIC],
    touchesPreset: false,
  },
  {
    // Only a binding may name fiction: no set and no preset keeps it.
    change: 'a demotion',
    from: GENERIC,
    to: 'properNouns-f_Moi',
    book: 'themed',
    after: { bound: null, reads: [ROOT] },
    marks: ['properNouns-f_Moi', 'patterns-f_Moi'],
    preset: ['properNouns-_Other'],
    touchesPreset: true,
  },
];

describe.each(CHANGES)('$change', (c) => {
  const HOLDERS = [
    { holder: 'bookRecords', says: 'books that use it still name the old dictionary' },
    { holder: 'marks', says: 'intentional duplicates still name the old dictionary' },
    { holder: 'presets', says: 'presets still name the old dictionary' },
  ] as const;

  function expectCarried(holder: keyof CarryResult): void {
    if (holder === 'bookRecords') expect(book(c.book)).toEqual(c.after);
    else if (holder === 'marks') {
      const ids = marked().flat();
      for (const id of c.marks) expect(ids).toContain(id);
      expect(ids).not.toContain(c.from);
    } else expect(preset()).toEqual(c.preset);
  }

  test('reaches every holder', async () => {
    expect(await carryDictionaryId(c.from, c.to)).toEqual({
      bookRecords: null,
      marks: null,
      presets: null,
    });
    for (const { holder } of HOLDERS) expectCarried(holder);
  });

  test.each(HOLDERS.filter(({ holder }) => holder !== 'presets' || c.touchesPreset))(
    'a failed $holder write is reported, and the others are still carried',
    async ({ holder, says }) => {
      const save = {
        bookRecords: books.save,
        marks: marks.save,
        presets: config.saveConfiguration,
      }[holder];
      save.mockRejectedValueOnce(new Error('disk full'));

      const result = await carryDictionaryId(c.from, c.to);

      expect(result[holder]).toContain(says);
      expect(result[holder]).toContain('disk full');
      for (const other of HOLDERS) {
        if (other.holder === holder) continue;
        expect(result[other.holder]).toBeNull();
        expectCarried(other.holder);
      }
    }
  );
});

describe('what the tiers make of a change of id', () => {
  test.each([
    [FICTION, 'properNouns-f_Y', 'rename'],
    [GENERIC, 'properNouns-_Y', 'rename'],
    ['properNouns-Foo', 'properNouns-Bar', 'rename'],
    [FICTION, GENERIC, 'promote'],
    [GENERIC, FICTION, 'demote'],
  ] as const)('%s to %s is a %s', (from, to, kind) => {
    expect(renameKind(from, to)).toBe(kind);
  });
});

describe("the open book's binding after a rename", () => {
  const bound = (id: string | null): BookBinding => ({ fictionDictionary: id });
  const renames = (...pairs: DictionaryRename[]): DictionaryRename[] => pairs;

  test('follows its dictionary to the new id', () => {
    expect(
      bindingAfterRename(
        bound(FICTION),
        renames([FICTION, 'properNouns-f_Y'], ['patterns-f_X', 'patterns-f_Y'])
      )
    ).toEqual(bound('properNouns-f_Y'));
  });

  test('is answered "none" when its dictionary is promoted', () => {
    expect(
      bindingAfterRename(
        bound(FICTION),
        renames([FICTION, GENERIC], ['patterns-f_X', 'patterns-_X'])
      )
    ).toEqual(bound(null));
  });

  test.each([
    [
      'another dictionary is renamed',
      bound(FICTION),
      renames(['properNouns-f_Z', 'properNouns-f_W']),
    ],
    ['only a patterns half is renamed', bound(FICTION), renames(['patterns-f_X', 'patterns-f_Y'])],
    ['a generic dictionary is demoted', bound(FICTION), renames([GENERIC, 'properNouns-f_Q'])],
    ['the book is answered "none"', bound(null), renames([FICTION, 'properNouns-f_Y'])],
    ['the book is unanswered', null, renames([FICTION, 'properNouns-f_Y'])],
  ])('is the same object when %s', (_, binding, change) => {
    expect(bindingAfterRename(binding, change)).toBe(binding);
  });
});
