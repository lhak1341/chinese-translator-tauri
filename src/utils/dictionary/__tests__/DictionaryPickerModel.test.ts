import { describe, expect, test } from 'vitest';
import {
  buildPickerTargets,
  pickerCaption,
  pickerCreateOptions,
  hasMatchableText,
  pickerMatchRank,
  rankPickerTargets,
  type PickerTarget,
} from '../DictionaryPickerModel';

describe('pickerMatchRank', () => {
  test('an empty query matches everything at the top rank', () => {
    expect(pickerMatchRank('', 'Harry Potter')).toBe(0);
    expect(pickerMatchRank('   ', 'Harry Potter')).toBe(0);
  });

  test('a query with no letter or digit names nothing, so it matches nothing', () => {
    expect(pickerMatchRank('修仙', 'Harry Potter')).toBeNull();
    expect(pickerMatchRank('-', 'Harry Potter')).toBeNull();
    expect(pickerMatchRank('…', 'Harry Potter')).toBeNull();
    expect(rankPickerTargets('修仙', [{ name: 'Harry Potter' }, { name: 'Proper Nouns' }])).toEqual(
      []
    );
  });

  test('hasMatchableText: a letter or digit, diacritics folded', () => {
    expect(hasMatchableText('Tiên')).toBe(true);
    expect(hasMatchableText('修仙 2')).toBe(true);
    expect(hasMatchableText('修仙')).toBe(false);
    expect(hasMatchableText('_.-')).toBe(false);
  });

  test("a name's start ranks first, ignoring case and spaces", () => {
    expect(pickerMatchRank('harryp', 'Harry Potter')).toBe(0);
  });

  test('initials rank second', () => {
    expect(pickerMatchRank('pntt', 'Pham Nhan Tu Tien')).toBe(1);
    expect(pickerMatchRank('hp', 'Harry Potter')).toBe(1);
  });

  test('letters in order rank third', () => {
    expect(pickerMatchRank('ptter', 'Harry Potter')).toBe(2);
    expect(pickerMatchRank('tien', 'Pham Nhan Tu Tien')).toBe(2);
  });

  test('diacritics in the query are ignored', () => {
    expect(pickerMatchRank('Phạm Nhân', 'Pham Nhan Tu Tien')).toBe(0);
    expect(pickerMatchRank('đấu', 'Dau Pha Thuong Khung')).toBe(0);
  });

  test('letters out of order do not match', () => {
    expect(pickerMatchRank('ph', 'Harry Potter')).toBeNull();
    expect(pickerMatchRank('xyz', 'Harry Potter')).toBeNull();
  });
});

describe('rankPickerTargets', () => {
  const t = (name: string) => ({ name });

  test('orders start, then initials, then letters in order, keeping display order within a rank', () => {
    const items = [t('Tien Nghich'), t('Pham Nhan Tu Tien'), t('Thien Trieu'), t('Tieu Dao')];
    // "tn": a start? no. Initials of "Tien Nghich" -> tn (1); "Thien Trieu" letters t..n -> 2.
    expect(rankPickerTargets('tn', items).map((i) => i.name)).toEqual([
      'Tien Nghich',
      'Pham Nhan Tu Tien',
      'Thien Trieu',
    ]);
    expect(rankPickerTargets('tie', items).map((i) => i.name)).toEqual([
      'Tien Nghich',
      'Tieu Dao',
      'Pham Nhan Tu Tien',
      'Thien Trieu',
    ]);
  });

  test('an empty query keeps every item in its order', () => {
    const items = [t('B'), t('A')];
    expect(rankPickerTargets('', items)).toEqual(items);
  });
});

describe('pickerCaption', () => {
  test('names what the list holds', () => {
    expect(pickerCaption('patterns', 63)).toBe('63 pattern dictionaries');
    expect(pickerCaption('lexical', 64)).toBe('64 phrase and proper-noun dictionaries');
    expect(pickerCaption('patterns', 1)).toBe('1 pattern dictionary');
  });
});

describe('buildPickerTargets', () => {
  const dictionaries = {
    phrases: { 你好: { translation: 'xin chào' } },
    properNouns: { 张三: { translation: 'Truong Tam' } },
    'properNouns-f_Book': { 张三: { translation: 'Trương Tam' }, 李四: { translation: 'Lý Tứ' } },
    'properNouns-_Topic': {},
    'patterns-f_Book': {},
  };
  const build = (overrides: Partial<Parameters<typeof buildPickerTargets>[0]> = {}) =>
    buildPickerTargets({
      targets: [
        'phrases',
        'properNouns',
        'properNouns-f_Book',
        'properNouns-_Topic',
        'properNouns-Gone',
      ],
      dictionaries,
      selection: [],
      activeProperNouns: ['properNouns', 'properNouns-f_Book'],
      boundFictionDictionary: null,
      ...overrides,
    });
  const byId = (targets: PickerTarget[], id: string) => targets.find((t) => t.id === id)!;

  test('keeps the order it is given', () => {
    expect(build().map((t) => t.id)).toEqual([
      'phrases',
      'properNouns',
      'properNouns-f_Book',
      'properNouns-_Topic',
      'properNouns-Gone',
    ]);
  });

  test('kind, tier tag and readable name', () => {
    const targets = build();
    expect(byId(targets, 'phrases')).toMatchObject({
      kind: 'phrases',
      tier: 'Base',
      name: 'Phrases',
    });
    expect(byId(targets, 'properNouns-f_Book')).toMatchObject({
      kind: 'properNouns',
      tier: 'Novel',
      name: 'Book',
    });
    expect(byId(targets, 'properNouns-_Topic').tier).toBe('Generic');
    expect(byId(targets, 'properNouns-Gone').tier).toBe('Custom');
    expect(build({ targets: ['patterns-f_Book'] })[0]).toMatchObject({
      kind: 'patterns',
      tier: 'Novel',
    });
  });

  test('counts entries; a dictionary not in memory has no count', () => {
    const targets = build();
    expect(byId(targets, 'phrases').count).toBe(1);
    expect(byId(targets, 'properNouns-f_Book').count).toBe(2);
    expect(byId(targets, 'properNouns-Gone').count).toBeNull();
  });

  test('proper-nouns dictionaries are active by the list, root included; a pattern half by its pair; phrases always', () => {
    const targets = build({
      targets: ['phrases', 'properNouns-_Topic', 'properNouns-f_Book', 'patterns-f_Book'],
    });
    expect(byId(targets, 'phrases').active).toBe(true);
    expect(build({ activeProperNouns: [] }).find((t) => t.id === 'properNouns')!.active).toBe(
      false
    );
    expect(byId(build(), 'properNouns').active).toBe(true);
    expect(byId(targets, 'properNouns-_Topic').active).toBe(false);
    expect(byId(targets, 'properNouns-f_Book').active).toBe(true);
    expect(byId(targets, 'patterns-f_Book').active).toBe(true);
  });

  test("marks the open book's dictionaries, both halves", () => {
    const targets = build({
      targets: ['properNouns', 'properNouns-f_Book', 'patterns-f_Book'],
      boundFictionDictionary: 'properNouns-f_Book',
    });
    expect(targets.map((t) => t.openBook)).toEqual([false, true, true]);
  });

  test('"from here" counts selected entries living in a dictionary; "has" counts sources it already holds elsewhere', () => {
    const targets = build({
      selection: [
        { dictionaryId: 'properNouns-f_Book', key: '张三' },
        { dictionaryId: 'properNouns-f_Book', key: '李四' },
        { dictionaryId: 'phrases', key: '你好' },
      ],
    });
    expect(byId(targets, 'properNouns-f_Book')).toMatchObject({ lives: 2, holds: 0 });
    expect(byId(targets, 'properNouns')).toMatchObject({ lives: 0, holds: 1 });
    expect(byId(targets, 'phrases')).toMatchObject({ lives: 1, holds: 0 });
  });
});

describe('pickerCreateOptions', () => {
  const none = () => false;

  test('a name offers a generic and, outside the pattern family, a custom dictionary', () => {
    expect(pickerCreateOptions('Tu Tiên', 'lexical', none)).toEqual({
      options: [
        { kind: 'generic', name: '_TuTien', properNounsId: 'properNouns-_TuTien' },
        { kind: 'custom', name: 'TuTien', properNounsId: 'properNouns-TuTien' },
      ],
      problem: null,
    });
  });

  test('the pattern family offers only the generic pair', () => {
    expect(pickerCreateOptions('Topic', 'patterns', none).options).toEqual([
      { kind: 'generic', name: '_Topic', properNounsId: 'properNouns-_Topic' },
    ]);
  });

  test('a typed leading underscore is the generic marker, not part of the name, and offers no custom', () => {
    expect(pickerCreateOptions('_Topic', 'lexical', none).options).toEqual([
      { kind: 'generic', name: '_Topic', properNounsId: 'properNouns-_Topic' },
    ]);
  });

  test('a custom name that would read as a novel is not offered', () => {
    expect(
      pickerCreateOptions('f_Novel', 'lexical', none).options.map((option) => option.kind)
    ).toEqual(['generic']);
  });

  test('a name with no letter or digit offers nothing, with no id problem to name', () => {
    expect(pickerCreateOptions('-', 'lexical', none)).toEqual({ options: [], problem: null });
    expect(pickerCreateOptions('_.', 'lexical', none)).toEqual({ options: [], problem: null });
  });

  test('nothing for an empty field', () => {
    expect(pickerCreateOptions('   ', 'lexical', none)).toEqual({ options: [], problem: null });
  });

  test('a name no id can hold offers nothing, and says why', () => {
    const { options, problem } = pickerCreateOptions('修仙', 'lexical', none);
    expect(options).toEqual([]);
    expect(problem).toMatch(/letters A-Z/);
  });

  test('a dictionary that exists, either half of a pair included, is not offered again', () => {
    const exists = (id: string) => id === 'patterns-_Topic' || id === 'properNouns-Topic';
    expect(pickerCreateOptions('Topic', 'lexical', exists)).toEqual({ options: [], problem: null });
  });
});
