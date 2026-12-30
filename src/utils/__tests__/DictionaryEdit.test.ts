import { describe, test, expect } from 'vitest';
import {
  planAdd,
  planAddAll,
  planUpdate,
  planDelete,
  planMove,
  planGather,
  replacedBy,
  invert,
  applyEdit,
  changedKeys,
  sameEntryValue,
  isInvalidPlan,
  touchedDictionaries,
} from '../dictionary/DictionaryEdit';
import type { Dictionaries, DictionaryEdit, PlanResult } from '../dictionary/DictionaryEdit';
import { validatePersistEntry } from '../dictionary/PersistTimeValidator';

const A = 'properNouns-A';
const B = 'properNouns-B';

function entry(translation: string, extra: Record<string, unknown> = {}) {
  return { translation, allowAsPatternVariable: false, ...extra };
}

function dicts(): Dictionaries {
  return {
    [A]: { 张三: entry('Trương Tam'), 李四: entry('Lý Tứ') },
    [B]: { 张三: entry('Trương Tam (B)'), 王五: entry('Vương Ngũ') },
    properNouns: {},
    phrases: {},
    patterns: { X的Y: entry('Y của X') },
    characters: { 我: 'ta' },
  };
}

const at = (dictionaryId: string, key: string) => ({ dictionaryId, key });

function edit(result: PlanResult): DictionaryEdit {
  if (isInvalidPlan(result)) throw new Error(`unexpected invalid plan: ${result.invalid}`);
  return result;
}

// Every plan type, including each overwrite case the old history records lost.
const plans: Array<[string, (d: Dictionaries) => PlanResult]> = [
  ['add new key', (d) => planAdd(d, A, '赵六', 'Triệu Lục')],
  ['add over existing key', (d) => planAdd(d, A, '张三', 'Trương Tam mới')],
  ['add to a lookup table', (d) => planAdd(d, 'characters', '你', 'ngươi')],
  [
    'add all, into two dictionaries, one over an existing key',
    (d) =>
      planAddAll(d, [
        { dictionaryId: A, source: '赵六', translation: 'Triệu Lục' },
        { dictionaryId: B, source: '孙七', translation: 'Tôn Thất' },
        { dictionaryId: B, source: '张三', translation: 'Trương Tam mới' },
      ]),
  ],
  ['update in place', (d) => planUpdate(d, A, '张三', '张三', 'Trương Tam 2')],
  ['update renamed to a free key', (d) => planUpdate(d, A, '李四', '赵六', 'Lý Tứ')],
  ['update renamed onto an existing key', (d) => planUpdate(d, A, '李四', '张三', 'Lý Tứ')],
  ['delete one', (d) => planDelete(d, [at(A, '张三')])],
  [
    'delete several, one missing',
    (d) => planDelete(d, [at(A, '张三'), at(A, '李四'), at(A, '无')]),
  ],
  [
    'delete across two dictionaries, same key in both',
    (d) => planDelete(d, [at(A, '张三'), at(B, '张三'), at(B, '王五')]),
  ],
  ['move to a free key', (d) => planMove(d, A, B, ['李四'])],
  ['move onto an existing key', (d) => planMove(d, A, B, ['张三'])],
  ['move several', (d) => planMove(d, A, B, ['张三', '李四', '无'])],
  [
    'gather a group into a dictionary holding one copy, survivor edited',
    (d) =>
      planGather(d, [at(A, '张三'), at(B, '张三')], B, {
        张三: { kind: 'write', translation: 'Trương Tam mới', metadata: {} },
      }),
  ],
  [
    'gather a group into a dictionary holding none of the copies',
    (d) =>
      planGather(d, [at(A, '张三'), at(B, '张三')], 'properNouns', {
        张三: { kind: 'write', translation: 'Trương Tam', metadata: { semanticType: 'character' } },
      }),
  ],
  ['gather a lone copy, verbatim', (d) => planGather(d, [at(A, '李四')], B)],
  [
    "gather keeping the target's own entry",
    (d) => planGather(d, [at(A, '张三')], B, { 张三: { kind: 'keepTarget' } }),
  ],
];

describe('DictionaryEdit — undo restores the dictionaries exactly', () => {
  test.each(plans)('%s', (_name, plan) => {
    const before = dicts();
    const e = edit(plan(before));
    const after = applyEdit(before, e);

    expect(changedKeys(e, before)).toEqual([]);
    expect(changedKeys(invert(e), after)).toEqual([]);
    expect(applyEdit(after, invert(e))).toEqual(before);
    // Redo is the edit itself, from the undone state.
    expect(applyEdit(applyEdit(after, invert(e)), e)).toEqual(after);
  });

  test('a move onto an identical entry leaves the target its copy, before and after undo', () => {
    const before = dicts();
    before[B].李四 = entry('Lý Tứ');
    const e = edit(planMove(before, A, B, ['李四']));
    const after = applyEdit(before, e);
    expect(after[A].李四).toBeUndefined();
    expect(after[B]).toEqual(before[B]);
    expect(applyEdit(after, invert(e))).toEqual(before);
  });

  test('applyEdit leaves its input untouched', () => {
    const before = dicts();
    const snapshot = structuredClone(before);
    applyEdit(before, edit(planMove(before, A, B, ['张三'])));
    expect(before).toEqual(snapshot);
  });
});

describe('DictionaryEdit — plans', () => {
  const lost = { dictionaryId: A, key: '张三', before: entry('Trương Tam') };

  test('an add says which entry it replaced', () => {
    expect(edit(planAdd(dicts(), A, '赵六', 'x')).outcome).toEqual({ kind: 'added', replaced: [] });
    expect(edit(planAdd(dicts(), A, '张三', 'x')).outcome).toEqual({
      kind: 'added',
      replaced: [lost],
    });
  });

  test('a rename onto another entry says it replaced it; an edit in place replaces nothing', () => {
    expect(edit(planUpdate(dicts(), A, '李四', '张三', 'Lý Tứ')).outcome).toEqual({
      kind: 'updated',
      replaced: [lost],
    });
    expect(replacedBy(planUpdate(dicts(), A, '李四', '赵六', 'Lý Tứ'))).toEqual([]);
    expect(replacedBy(planUpdate(dicts(), A, '张三', '张三', 'x'))).toEqual([]);
  });

  test('an entry stored as it is already makes no change', () => {
    expect(edit(planAdd(dicts(), A, '张三', 'Trương Tam')).changes).toEqual([]);
    expect(edit(planUpdate(dicts(), A, '张三', '张三', 'Trương Tam')).changes).toEqual([]);
  });

  test('a plain-text entry is still written back as an object', () => {
    const d = { [A]: { 张三: 'Trương Tam' } };
    expect(edit(planUpdate(d, A, '张三', '张三', 'Trương Tam')).changes).toHaveLength(1);
  });

  test('a rename or a move onto an identical entry replaces nothing, and its source goes', () => {
    const d = dicts();
    d[A].张三 = entry('Lý Tứ');
    d[B].李四 = entry('Lý Tứ');
    for (const plan of [planUpdate(d, A, '李四', '张三', 'Lý Tứ'), planMove(d, A, B, ['李四'])]) {
      expect(replacedBy(plan)).toEqual([]);
      expect(edit(plan).changes).toEqual([
        { dictionaryId: A, key: '李四', before: entry('Lý Tứ'), after: undefined },
      ]);
    }
    expect(edit(planMove(d, A, B, ['李四'])).outcome).toMatchObject({ kind: 'moved', count: 1 });
  });

  test('delete and move report counts and missing keys', () => {
    expect(edit(planDelete(dicts(), [at(A, '张三'), at(A, '无')])).outcome).toEqual({
      kind: 'deleted',
      count: 1,
      missing: [at(A, '无')],
    });
    expect(edit(planMove(dicts(), A, B, ['张三', '李四', '无'])).outcome).toEqual({
      kind: 'moved',
      count: 2,
      missing: ['无'],
      replaced: [{ dictionaryId: B, key: '张三', before: entry('Trương Tam (B)') }],
    });
  });

  test('a move replaces nothing for a key the source lacks, even if the target has it', () => {
    // 王五 exists only in B, so there is nothing to move and nothing is replaced.
    expect(replacedBy(planMove(dicts(), A, B, ['王五']))).toEqual([]);
  });

  test('nothing is replaced when the target holds none of the keys, or the plan is invalid', () => {
    expect(replacedBy(planMove(dicts(), A, B, ['李四']))).toEqual([]);
    expect(replacedBy(planMove(dicts(), A, 'properNouns-X', ['张三']))).toEqual([]);
  });

  test('a delete across dictionaries is one edit; a pair repeated counts once', () => {
    const e = edit(planDelete(dicts(), [at(A, '张三'), at(B, '张三'), at(A, '张三')]));
    expect(touchedDictionaries(e)).toEqual([A, B]);
    expect(e.outcome).toEqual({ kind: 'deleted', count: 2, missing: [] });
  });

  test('a delete with one target in a missing dictionary deletes nothing', () => {
    expect(planDelete(dicts(), [at(A, '张三'), at('properNouns-X', '张三')])).toEqual({
      invalid: "Dictionary 'properNouns-X' does not exist",
      missingDictionaryId: 'properNouns-X',
    });
  });

  test('a move touches source then target', () => {
    expect(touchedDictionaries(edit(planMove(dicts(), A, B, ['张三'])))).toEqual([A, B]);
  });

  test('invalid requests', () => {
    expect(planAdd(dicts(), 'properNouns-X', 'k', 'v')).toEqual({
      invalid: "Dictionary 'properNouns-X' does not exist",
      missingDictionaryId: 'properNouns-X',
    });
    expect(planMove(dicts(), 'properNouns-X', B, ['k'])).toEqual({
      invalid: "Source dictionary 'properNouns-X' does not exist",
      missingDictionaryId: 'properNouns-X',
    });
    expect(planMove(dicts(), A, 'properNouns-X', ['k'])).toEqual({
      invalid: "Target dictionary 'properNouns-X' does not exist",
      missingDictionaryId: 'properNouns-X',
    });
    expect(isInvalidPlan(planMove(dicts(), A, 'characters', ['张三']))).toBe(true);
    expect(isInvalidPlan(planMove(dicts(), A, A, ['张三']))).toBe(true);
  });
});

describe('DictionaryEdit — the value a move writes', () => {
  // In a proper-noun dictionary the VAR flag is not read (every entry fills pattern variables);
  // in `phrases` it is, so a move there must write it on (#61).
  function withPhrases(): Dictionaries {
    return {
      ...dicts(),
      [A]: { 张三: entry('Trương Tam', { semanticType: 'character' }), 老李: 'Lão Lý' },
      phrases: { 天下: entry('thiên hạ') },
    };
  }

  test('a proper noun moved into phrases has VAR on, its other fields kept', () => {
    const after = applyEdit(withPhrases(), edit(planMove(withPhrases(), A, 'phrases', ['张三'])));
    expect(after.phrases['张三']).toEqual({
      translation: 'Trương Tam',
      allowAsPatternVariable: true,
      semanticType: 'character',
    });
  });

  test('a bare-string proper noun moved into phrases becomes an entry with VAR on', () => {
    const after = applyEdit(withPhrases(), edit(planMove(withPhrases(), A, 'phrases', ['老李'])));
    expect(after.phrases['老李']).toEqual({ translation: 'Lão Lý', allowAsPatternVariable: true });
  });

  test('undo restores the proper noun as it was, VAR off', () => {
    const before = withPhrases();
    const e = edit(planMove(before, A, 'phrases', ['张三', '老李']));
    expect(applyEdit(applyEdit(before, e), invert(e))).toEqual(before);
  });

  test('a phrase moved into a proper-noun dictionary keeps its value verbatim', () => {
    const after = applyEdit(withPhrases(), edit(planMove(withPhrases(), 'phrases', B, ['天下'])));
    expect(after[B]['天下']).toEqual(entry('thiên hạ'));
  });

  test('a move between pattern dictionaries keeps VAR off', () => {
    const d = { patterns: { X的Y: entry('Y của X') }, 'patterns-f_A': {} };
    const after = applyEdit(d, edit(planMove(d, 'patterns', 'patterns-f_A', ['X的Y'])));
    expect(after['patterns-f_A']['X的Y']).toEqual(entry('Y của X'));
  });

  test('a move between proper-noun dictionaries keeps its value verbatim', () => {
    const after = applyEdit(withPhrases(), edit(planMove(withPhrases(), A, B, ['张三'])));
    expect(after[B]['张三']).toEqual(entry('Trương Tam', { semanticType: 'character' }));
  });
});

describe('DictionaryEdit — planAddAll', () => {
  const row = (dictionaryId: string, source: string, translation = 'x') => ({
    dictionaryId,
    source,
    translation,
  });

  test('writes each entry into its own dictionary as one edit, with its metadata', () => {
    const e = edit(
      planAddAll(dicts(), [
        { ...row(A, '赵六', 'Triệu Lục'), metadata: { semanticType: 'character' } },
        row(B, '孙七', 'Tôn Thất'),
      ])
    );
    expect(e.outcome).toEqual({ kind: 'addedAll', count: 2, unchanged: 0, replaced: [] });
    expect(e.changes).toEqual([
      {
        dictionaryId: A,
        key: '赵六',
        before: undefined,
        after: {
          translation: 'Triệu Lục',
          allowAsPatternVariable: false,
          semanticType: 'character',
        },
      },
      {
        dictionaryId: B,
        key: '孙七',
        before: undefined,
        after: { translation: 'Tôn Thất', allowAsPatternVariable: false },
      },
    ]);
  });

  test('counts an entry already stored as it is apart, and writes the rest', () => {
    const e = edit(planAddAll(dicts(), [row(A, '张三', 'Trương Tam'), row(A, '赵六')]));
    expect(e.outcome).toEqual({ kind: 'addedAll', count: 1, unchanged: 1, replaced: [] });
    expect(e.changes.map((c) => c.key)).toEqual(['赵六']);
  });

  test('lists the entries it replaces', () => {
    const e = edit(planAddAll(dicts(), [row(A, '张三'), row(A, '赵六')]));
    expect(e.outcome).toEqual({
      kind: 'addedAll',
      count: 2,
      unchanged: 0,
      replaced: [{ dictionaryId: A, key: '张三', before: entry('Trương Tam') }],
    });
    expect(e.changes[0].before).toEqual(entry('Trương Tam'));
  });

  test('a repeated dictionary and key is written once, the first wins', () => {
    const e = edit(planAddAll(dicts(), [row(A, '赵六', 'một'), row(A, '赵六', 'hai')]));
    expect(e.changes).toHaveLength(1);
    expect(e.outcome).toEqual({ kind: 'addedAll', count: 1, unchanged: 0, replaced: [] });
    expect((e.changes[0].after as { translation: string }).translation).toBe('một');
  });

  test('an empty list is an empty edit', () => {
    const e = edit(planAddAll(dicts(), []));
    expect(e.changes).toEqual([]);
    expect(e.outcome).toEqual({ kind: 'addedAll', count: 0, unchanged: 0, replaced: [] });
  });

  test('one entry the dictionary rules refuse refuses the whole batch, naming it', () => {
    const plan = planAddAll(dicts(), [row(A, '赵六', 'ok'), row(A, '孙七', '   ')]);
    expect(isInvalidPlan(plan)).toBe(true);
    expect((plan as { invalid: string }).invalid).toContain('孙七');
  });

  test('a dictionary that is not in memory refuses the whole batch', () => {
    const plan = planAddAll(dicts(), [row(A, '赵六'), row('properNouns-Z', '孙七')]);
    expect(plan).toMatchObject({ missingDictionaryId: 'properNouns-Z' });
  });
});

describe('DictionaryEdit — entry rules in the write plans', () => {
  const after = (result: PlanResult) => edit(result).changes.map((c) => [c.key, c.after]);

  test('add sanitizes the source and translation', () => {
    expect(after(planAdd(dicts(), A, '  赵六  ', '  Triệu Lục \u0000'))).toEqual([
      ['赵六', entry('Triệu Lục')],
    ]);
  });

  test('add keeps only the metadata fields that are set', () => {
    expect(
      after(
        planAdd(dicts(), A, '赵六', 'x', {
          allowAsPatternVariable: true,
          semanticType: 'concept',
        })
      )
    ).toEqual([['赵六', entry('x', { allowAsPatternVariable: true, semanticType: 'concept' })]]);
  });

  test('a lookup table stores a plain string and drops the metadata', () => {
    expect(
      after(planAdd(dicts(), 'characters', '你', 'ngươi', { semanticType: 'concept' }))
    ).toEqual([['你', 'ngươi']]);
  });

  test('update sanitizes the new key and leaves the old key as given', () => {
    const e = edit(planUpdate(dicts(), A, '李四', ' 赵六 ', 'Lý Tứ'));
    expect(e.changes.map((c) => c.key)).toEqual(['李四', '赵六']);
  });

  test.each([
    ['add', (d: Dictionaries) => planAdd(d, A, '赵六', '   ')],
    ['update', (d: Dictionaries) => planUpdate(d, A, '李四', '赵六', '')],
    [
      'add of a multi-character key to characters',
      (d: Dictionaries) => planAdd(d, 'characters', '你好', 'xin chào'),
    ],
  ])('%s that breaks an entry rule is an invalid plan with the rule’s message', (_name, plan) => {
    const result = plan(dicts());
    expect(isInvalidPlan(result)).toBe(true);
    expect(isInvalidPlan(result) && result.missingDictionaryId).toBeUndefined();
  });

  test('a rule failure wins over a missing dictionary', () => {
    expect(planAdd(dicts(), 'notADictionary', 'k', 'v')).toEqual({
      invalid: 'Invalid dictionary type',
    });
  });
});

describe('DictionaryEdit — changedKeys', () => {
  test('names a key another edit changed since', () => {
    const before = dicts();
    const e = edit(planAdd(before, A, '张三', 'Trương Tam mới'));
    const after = applyEdit(before, e);
    const drifted = { ...after, [A]: { ...after[A], 张三: entry('someone else') } };

    expect(changedKeys(invert(e), drifted)).toEqual(['张三']);
  });

  test('a missing dictionary counts as changed', () => {
    const e = edit(planAdd(dicts(), A, '张三', 'x'));
    const withoutA: Dictionaries = { ...dicts() };
    delete withoutA[A];
    expect(changedKeys(e, withoutA)).toEqual(['张三']);
  });
});

describe('DictionaryEdit — sameEntryValue', () => {
  test('compares fields, not references', () => {
    expect(sameEntryValue(entry('a'), entry('a'))).toBe(true);
    expect(sameEntryValue(entry('a'), entry('b'))).toBe(false);
    expect(
      sameEntryValue(
        entry('a', { allowedVariableTypes: { X: ['character'] } }),
        entry('a', { allowedVariableTypes: { X: ['character'] } })
      )
    ).toBe(true);
    expect(
      sameEntryValue(
        entry('a', { allowedVariableTypes: { X: ['character'] } }),
        entry('a', { allowedVariableTypes: { X: ['location'] } })
      )
    ).toBe(false);
    expect(sameEntryValue(entry('a', { semanticType: 'character' }), entry('a'))).toBe(false);
  });

  test('absent defaults equal their explicit empty form', () => {
    expect(sameEntryValue({ translation: 'a' }, entry('a', { semanticType: '' }))).toBe(true);
  });

  test('string and object values differ; undefined only equals undefined', () => {
    expect(sameEntryValue('a', 'a')).toBe(true);
    expect(sameEntryValue('a', entry('a'))).toBe(false);
    expect(sameEntryValue(undefined, undefined)).toBe(true);
    expect(sameEntryValue(undefined, 'a')).toBe(false);
  });
});

describe('DictionaryEdit — planGather', () => {
  test('deletes every other copy and writes the survivor to the target, as one edit', () => {
    const e = edit(
      planGather(dicts(), [at(A, '张三'), at(B, '张三')], 'properNouns', {
        张三: {
          kind: 'write',
          translation: ' Trương Tam ',
          metadata: { semanticType: 'character' },
        },
      })
    );
    const after = applyEdit(dicts(), e);
    expect(after[A]).toEqual({ 李四: entry('Lý Tứ') });
    expect(after[B]).toEqual({ 王五: entry('Vương Ngũ') });
    // Sanitized, as planAdd writes it.
    expect(after.properNouns).toEqual({ 张三: entry('Trương Tam', { semanticType: 'character' }) });
    expect(e.outcome).toEqual({ kind: 'gathered', count: 2, targetId: 'properNouns' });
  });

  test("the target's own copy is overwritten in place, never deleted", () => {
    const e = edit(
      planGather(dicts(), [at(A, '张三'), at(B, '张三')], B, {
        张三: { kind: 'write', translation: 'Trương Tam', metadata: {} },
      })
    );
    expect(applyEdit(dicts(), e)[B].张三).toEqual(entry('Trương Tam'));
    expect(applyEdit(dicts(), e)[A].张三).toBeUndefined();
  });

  test('keepTarget deletes the incoming copies and writes nothing to the target', () => {
    const e = edit(planGather(dicts(), [at(A, '张三')], B, { 张三: { kind: 'keepTarget' } }));
    expect(touchedDictionaries(e)).toEqual([A]);
    expect(applyEdit(dicts(), e)[B].张三).toEqual(entry('Trương Tam (B)'));
  });

  test('validates a written survivor like planAdd', () => {
    const result = planGather(dicts(), [at('patterns', 'X的Y')], 'patterns', {
      X的Y: { kind: 'write', translation: 'Y của Z', metadata: {} },
    });
    const reason = validatePersistEntry('patterns', 'X的Y', 'Y của Z');
    expect(reason).toBeTruthy();
    expect(isInvalidPlan(result) && result.invalid).toBe(`'X的Y': ${reason}`);
  });

  test('refuses a selection spanning two move families', () => {
    const result = planGather(dicts(), [at(A, '张三'), at('patterns', 'X的Y')], B);
    expect(isInvalidPlan(result) && result.invalid).toMatch(/move famil/);
  });

  test('refuses a lookup-table target', () => {
    expect(isInvalidPlan(planGather(dicts(), [at(A, '李四')], 'characters'))).toBe(true);
  });

  test('refuses an unresolved collision', () => {
    const result = planGather(dicts(), [at(A, '张三'), at(B, '张三')], 'properNouns');
    expect(isInvalidPlan(result) && result.invalid).toMatch(/张三/);
  });

  test('refuses a dictionary not in memory, naming it', () => {
    const result = planGather(dicts(), [at('properNouns-Gone', '张三')], A);
    expect(isInvalidPlan(result) && result.missingDictionaryId).toBe('properNouns-Gone');
  });

  // The #61 rule, shared with planMove: a proper noun's VAR flag is never read, so it lands
  // in phrases with VAR on.
  test('a lone proper noun gathered into phrases arrives with VAR on', () => {
    const e = edit(planGather(dicts(), [at(A, '李四')], 'phrases'));
    expect(applyEdit(dicts(), e).phrases.李四).toEqual(
      entry('Lý Tứ', { allowAsPatternVariable: true })
    );
  });
});
