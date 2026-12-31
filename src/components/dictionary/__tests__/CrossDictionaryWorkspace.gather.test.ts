/**
 * Gathering the basket into an existing target (GLOSSARY.md "Gather"), run without React over
 * the real Dictionary Store and the fake dictionary disk. Undo is the history's: the inverse of
 * the one recorded edit, committed through the same store.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { invert, type DictionaryEdit } from '../../../utils/dictionary/DictionaryEdit';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const ROOT = 'properNouns';
const THEME = 'properNouns-_Theme';
const NOVEL_A = 'properNouns-f_A';
const NOVEL_B = 'properNouns-f_B';
const TOPIC = 'properNouns-_Topic';

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
let history: DictionaryEdit[];

const dicts = () => store.getSnapshot().dictionaries;
const gatherView = () => {
  const view = workspace.getSnapshot().basket.gather;
  if (!view) throw new Error('no target');
  return view;
};
const undo = () => store.commit(() => invert(history[history.length - 1]));
const search = (query: string) => workspace.setSearchQuery(query);

beforeEach(async () => {
  fake = fakeDictionaryDisk({
    characters: { 张: 'trương', 三: 'tam' },
    phrases: {},
    [ROOT]: { 张三: entry('Trương Tam'), 李四: entry('Lý Tứ') },
    [THEME]: { 张三: entry('Trương Ba', { semanticType: 'character' }) },
    [NOVEL_A]: { 洛阳: entry('Lạc Dương'), 张三: entry('Trương Tam') },
    [NOVEL_B]: { 洛阳: entry('Lạc Dương'), 王五: entry('Vương Ngũ') },
    [TOPIC]: {},
    patterns: { X的Y: entry('Y của X') },
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  history = [];
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan) => store.commit(plan, (edit) => history.push(edit)),
  });
  workspace.attach();
  workspace.open();
  workspace.setMode('basket');
});

describe('gathering', () => {
  test('a basket built over several searches moves into the target as one edit', async () => {
    search('李四');
    workspace.addCurrentGroup();
    search('王五');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    expect(gatherView().incoming.map((item) => item.ref.key)).toEqual(['李四', '王五']);
    expect(gatherView().conflicts).toEqual([]);
    expect(gatherView().canGather).toBe(true);

    const outcome = await workspace.gather();
    expect(outcome?.result.status).toBe('ok');
    expect(dicts()[TOPIC]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
    expect(dicts()[ROOT].李四).toBeUndefined();
    expect(dicts()[NOVEL_B].王五).toBeUndefined();
    expect(fake.files[TOPIC]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
    expect(history).toHaveLength(1);
    expect(workspace.getSnapshot().basket.entries).toEqual([]);
  });
});

describe('collisions', () => {
  test("copies identical in every field, the target's included, merge on their own", async () => {
    search('洛阳');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    expect(gatherView().conflicts.map((c) => [c.source, c.status])).toEqual([['洛阳', 'merged']]);
    expect(gatherView().merged).toBe(1);
    expect(gatherView().card).toBeNull();
    workspace.openConflict('洛阳');
    expect(gatherView().card?.copies.map((copy) => copy.dictionaryId)).toEqual([NOVEL_A, NOVEL_B]);
    expect(gatherView().canGather).toBe(true);
    await workspace.gather();
    expect(dicts()[TOPIC]).toEqual({ 洛阳: entry('Lạc Dương') });
    expect(dicts()[NOVEL_A].洛阳).toBeUndefined();
    expect(dicts()[NOVEL_B].洛阳).toBeUndefined();
  });

  test('a difference in one field waits for the user, and Gather is unavailable meanwhile', async () => {
    await store.commit((d) => ({
      changes: [
        {
          dictionaryId: NOVEL_B,
          key: '洛阳',
          before: d[NOVEL_B].洛阳,
          after: entry('Lạc Dương', { semanticType: 'location' }),
        },
      ],
      outcome: { kind: 'updated', replaced: [] },
    }));
    search('洛阳');
    workspace.addCurrentGroup();
    search('李四');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['open']);
    expect(gatherView().open).toBe(1);
    expect(gatherView().canGather).toBe(false);
    expect(await workspace.gather()).toBeNull();
    expect(dicts()[TOPIC]).toEqual({});

    // The first open conflict's card is open; picking a survivor decides it.
    expect(gatherView().card?.source).toBe('洛阳');
    expect([...(gatherView().card?.differs ?? [])]).toEqual(['semanticType']);
    workspace.pickSurvivor(NOVEL_B);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['resolved']);
    expect(gatherView().canGather).toBe(true);
    await workspace.gather();
    expect(dicts()[TOPIC]).toEqual({
      洛阳: entry('Lạc Dương', { semanticType: 'location' }),
      李四: entry('Lý Tứ'),
    });
  });

  test("the target's own entry chosen: the incoming copies are deleted and nothing is written to the target", async () => {
    // A legacy value today's sanitizer would rewrite: keeping it must not write it again.
    const legacy = entry('Trương Ba ', { semanticType: 'character' });
    await store.commit((d) => ({
      changes: [{ dictionaryId: THEME, key: '张三', before: d[THEME].张三, after: legacy }],
      outcome: { kind: 'updated', replaced: [] },
    }));
    search('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(THEME);
    expect(gatherView().conflicts.map((c) => [c.source, c.status])).toEqual([['张三', 'open']]);
    expect(gatherView().card?.copies.map((copy) => [copy.dictionaryId, copy.locked])).toEqual([
      [THEME, true],
      [ROOT, false],
      [NOVEL_A, false],
    ]);
    // The target's own entry is where the card starts.
    expect(gatherView().card?.survivorId).toBe(THEME);
    workspace.pickSurvivor(THEME);
    const outcome = await workspace.gather();
    expect(outcome?.result.status).toBe('ok');
    expect(dicts()[THEME].张三).toEqual(legacy);
    expect(dicts()[ROOT].张三).toBeUndefined();
    expect(dicts()[NOVEL_A].张三).toBeUndefined();
    const edit = history[0];
    expect(edit.changes.filter((c) => c.dictionaryId === THEME)).toEqual([]);
  });

  test('a copy edited after its conflict was decided reopens it; undoing the edit decides it again', async () => {
    const statuses = () => gatherView().conflicts.map((c) => c.status);
    search('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(THEME);
    workspace.pickSurvivor(THEME);
    expect(statuses()).toEqual(['resolved']);

    await store.commit(
      (d) => ({
        changes: [
          { dictionaryId: ROOT, key: '张三', before: d[ROOT].张三, after: entry('Trương Đệ Tam') },
        ],
        outcome: { kind: 'updated', replaced: [] },
      }),
      (edit) => history.push(edit)
    );
    expect(statuses()).toEqual(['open']);
    expect(await workspace.gather()).toBeNull();
    expect(dicts()[ROOT].张三).toEqual(entry('Trương Đệ Tam'));

    await undo();
    expect(statuses()).toEqual(['resolved']);
  });

  test('an edited survivor is written; an unticked copy stays where it is; Enter opens the next', async () => {
    search('张三');
    workspace.addCurrentGroup();
    search('洛阳');
    workspace.addCurrentFirstCopy();
    search('王五');
    workspace.addCurrentGroup();
    await store.commit(() => ({
      changes: [
        { dictionaryId: TOPIC, key: '洛阳', before: undefined, after: entry('Lạc Dương thành') },
      ],
      outcome: { kind: 'added', replaced: [] },
    }));
    workspace.pickBasketTarget(TOPIC);
    expect(gatherView().conflicts.map((c) => [c.source, c.status])).toEqual([
      ['张三', 'open'],
      ['洛阳', 'open'],
    ]);
    workspace.toggleInclude(NOVEL_A);
    workspace.editSurvivor({ translation: 'Trương Tam Phong' });
    workspace.acceptConflict();
    expect(gatherView().card?.source).toBe('洛阳');
    workspace.acceptConflict();
    expect(gatherView().card).toBeNull();
    expect(gatherView().open).toBe(0);
    await workspace.gather();
    expect(dicts()[TOPIC]).toEqual({
      张三: entry('Trương Tam Phong'),
      洛阳: entry('Lạc Dương thành'),
      王五: entry('Vương Ngũ'),
    });
    expect(dicts()[ROOT].张三).toBeUndefined();
    expect(dicts()[NOVEL_A].张三).toEqual(entry('Trương Tam'));
    expect(dicts()[NOVEL_A].洛阳).toBeUndefined();
    // The unticked copy stays in the basket.
    expect(workspace.getSnapshot().basket.entries.map((e) => e.ref)).toEqual([
      { dictionaryId: NOVEL_A, key: '张三' },
    ]);
  });

  test('an invalid survivor blocks Gather and says why', () => {
    search('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    workspace.editSurvivor({ translation: '   ' });
    workspace.acceptConflict();
    expect(gatherView().canGather).toBe(false);
    expect(gatherView().problem).not.toBeNull();
  });

  test('a decision lapses when the conflict gains a copy, and waits again', () => {
    search('张三');
    workspace.addCopy({ dictionaryId: ROOT, key: '张三' });
    workspace.pickBasketTarget(THEME);
    workspace.pickSurvivor(ROOT);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['resolved']);
    workspace.addCopy({ dictionaryId: NOVEL_A, key: '张三' });
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['open']);
    expect(gatherView().canGather).toBe(false);
  });

  test('a conflict with every basket copy unticked moves nothing and does not block Gather', () => {
    search('张三');
    workspace.addCopy({ dictionaryId: ROOT, key: '张三' });
    search('李四');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(THEME);
    workspace.toggleInclude(ROOT);
    expect(gatherView().open).toBe(0);
    expect(gatherView().canGather).toBe(true);
  });

  test("an identical copy the target already holds merges: the incoming one is deleted, the target's is untouched", async () => {
    search('洛阳');
    workspace.addCopy({ dictionaryId: NOVEL_A, key: '洛阳' });
    workspace.pickBasketTarget(NOVEL_B);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['merged']);
    await workspace.gather();
    expect(dicts()[NOVEL_A].洛阳).toBeUndefined();
    expect(dicts()[NOVEL_B].洛阳).toEqual(entry('Lạc Dương'));
    expect(history[0].changes.filter((c) => c.dictionaryId === NOVEL_B)).toEqual([]);
  });

  test('picking another target drops every decision', () => {
    search('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    workspace.pickSurvivor(ROOT);
    workspace.pickBasketTarget(NOVEL_B);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['open']);
  });
});

describe('the commit', () => {
  test('one undo puts every copy back and empties the target again', async () => {
    search('洛阳');
    workspace.addCurrentGroup();
    search('李四');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    await workspace.gather();
    expect(history).toHaveLength(1);
    await undo();
    expect(dicts()[TOPIC]).toEqual({});
    expect(dicts()[NOVEL_A].洛阳).toEqual(entry('Lạc Dương'));
    expect(dicts()[NOVEL_B].洛阳).toEqual(entry('Lạc Dương'));
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    expect(fake.files[TOPIC]).toEqual({});
    // The gathered entries left the basket for good: undo does not refill it.
    expect(workspace.getSnapshot().basket.entries).toEqual([]);
  });

  test('a stale commit is refused with the changed key named', async () => {
    search('李四');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    // An edit queued ahead of the Gather lands first.
    const edited = store.commit((d) => ({
      changes: [{ dictionaryId: ROOT, key: '李四', before: d[ROOT].李四, after: entry('Lí Tứ') }],
      outcome: { kind: 'updated', replaced: [] },
    }));
    const outcome = await workspace.gather();
    await edited;
    expect(outcome?.result).toMatchObject({ status: 'refused', changedKeys: ['李四'] });
    expect(dicts()[ROOT].李四).toEqual(entry('Lí Tứ'));
    expect(dicts()[TOPIC]).toEqual({});
  });

  test('a commit that throws leaves the pane usable again', async () => {
    const failing = createCrossDictionaryWorkspace({
      dictionaries: store,
      commit: () => Promise.reject(new Error('disk gone')),
    });
    failing.attach();
    failing.open();
    failing.setMode('basket');
    failing.setSearchQuery('李四');
    failing.addCurrentGroup();
    failing.pickBasketTarget(TOPIC);
    await expect(failing.gather()).rejects.toThrow('disk gone');
    expect(failing.getSnapshot().basket.gather?.gathering).toBe(false);
    expect(failing.getSnapshot().basket.gather?.canGather).toBe(true);
  });

  test('a proper noun gathered into phrases arrives with VAR on', async () => {
    search('王五');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget('phrases');
    await workspace.gather();
    expect(dicts().phrases.王五).toEqual({
      translation: 'Vương Ngũ',
      allowAsPatternVariable: true,
    });
  });

  test('a target from the other move family is not taken', () => {
    workspace.pickBasketTarget('patterns');
    expect(workspace.getSnapshot().basket.targetId).toBeNull();
  });
});

describe('the target picker', () => {
  test('T opens it over the dictionaries of the basket family only; picking closes it', () => {
    workspace.setChoosingTarget(true);
    expect(workspace.getSnapshot().basket.choosingTarget).toBe(true);
    expect([...workspace.getSnapshot().basket.targets].sort()).toEqual(
      [ROOT, THEME, NOVEL_A, NOVEL_B, TOPIC, 'phrases'].sort()
    );
    workspace.pickBasketTarget(TOPIC);
    expect(workspace.getSnapshot().basket.choosingTarget).toBe(false);
    workspace.setFamily('patterns');
    expect(workspace.getSnapshot().basket.targets).toEqual(['patterns']);
    expect(workspace.getSnapshot().basket.targetId).toBeNull();
  });
});

describe('the target on the left', () => {
  const sources = () => workspace.getSnapshot().basket.results.map((g) => g.source);

  test('picking a target turns Not in target on: what it holds is hidden', () => {
    expect(workspace.getSnapshot().basket.notInTarget).toBe(false);
    workspace.pickBasketTarget(THEME);
    expect(workspace.getSnapshot().basket.notInTarget).toBe(true);
    search('');
    expect(sources()).not.toContain('张三');
    expect(sources()).toContain('李四');
  });

  test('turned off, it stays off for the same target and comes back on for another', () => {
    workspace.pickBasketTarget(THEME);
    workspace.setNotInTarget(false);
    workspace.pickBasketTarget(THEME);
    expect(workspace.getSnapshot().basket.notInTarget).toBe(false);
    workspace.pickBasketTarget(NOVEL_A);
    expect(workspace.getSnapshot().basket.notInTarget).toBe(true);
  });

  test('with the filter off, a copy living in the target cannot be added', () => {
    workspace.pickBasketTarget(THEME);
    workspace.setNotInTarget(false);
    search('张三');
    const { basket } = workspace.getSnapshot();
    expect(basket.current?.source).toBe('张三');
    expect(basket.flagsOf(basket.current!).inTarget).toBe(true);
    workspace.addCurrentGroup();
    expect(workspace.getSnapshot().basket.entries.map((e) => e.ref.dictionaryId)).toEqual([
      ROOT,
      NOVEL_A,
    ]);
  });

  test('Already in target lists the target entries the search matches', () => {
    workspace.pickBasketTarget(NOVEL_A);
    search('lạc');
    expect(gatherView().inTarget.map((e) => e.ref.key)).toEqual(['洛阳']);
    search('');
    expect(
      gatherView()
        .inTarget.map((e) => e.ref.key)
        .sort()
    ).toEqual(['张三', '洛阳'].sort());
  });
});

describe('a dictionary renamed under the basket', () => {
  async function rename(...renames: [string, string][]): Promise<void> {
    for (const [from, to] of renames) await store.rename(from, to);
  }
  const refs = () => workspace.getSnapshot().basket.entries.map((item) => item.ref);

  test('its entries stay in the basket, in order, and gather from its new id', async () => {
    search('洛阳');
    workspace.addCurrentGroup();
    search('王五');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);

    await rename([NOVEL_A, 'properNouns-f_A2']);

    expect(refs()).toEqual([
      { dictionaryId: 'properNouns-f_A2', key: '洛阳' },
      { dictionaryId: NOVEL_B, key: '洛阳' },
      { dictionaryId: NOVEL_B, key: '王五' },
    ]);
    expect((await workspace.gather())?.result.status).toBe('ok');
    expect(Object.keys(dicts()[TOPIC]).sort()).toEqual(['洛阳', '王五'].sort());
    expect(dicts()['properNouns-f_A2'].洛阳).toBeUndefined();
    expect(refs()).toEqual([]);
  });

  test('a renamed target stays the target, a tier move included', async () => {
    search('王五');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);

    await rename([TOPIC, 'properNouns-f_Topic']);

    expect(workspace.getSnapshot().basket.targetId).toBe('properNouns-f_Topic');
    expect(gatherView().incoming.map((item) => item.ref.key)).toEqual(['王五']);
  });

  test('a decided conflict stays decided: its survivor, its ticks and its edits', async () => {
    search('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    workspace.toggleInclude(NOVEL_A);
    workspace.pickSurvivor(THEME);
    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['resolved']);

    await rename([THEME, 'properNouns-_Theme2'], [NOVEL_A, 'properNouns-f_A2']);

    expect(gatherView().conflicts.map((c) => c.status)).toEqual(['resolved']);
    expect(gatherView().canGather).toBe(true);
    workspace.openConflict('张三');
    expect(gatherView().card?.survivorId).toBe('properNouns-_Theme2');
    expect(
      gatherView()
        .card?.copies.filter((copy) => !copy.included)
        .map((copy) => copy.dictionaryId)
    ).toEqual(['properNouns-f_A2']);
  });

  test('its filter chip stays on', async () => {
    workspace.setBasketFilters({ dictionaries: new Set([NOVEL_B]) });

    await rename([NOVEL_B, 'properNouns-f_B2']);

    expect([...workspace.getSnapshot().basket.filters.dictionaries]).toEqual(['properNouns-f_B2']);
    expect(
      workspace
        .getSnapshot()
        .basket.results.map((group) => group.source)
        .sort()
    ).toEqual(['洛阳', '王五'].sort());
  });

  test('the patterns basket follows the patterns half, while the workspace is closed', async () => {
    workspace.setFamily('patterns');
    search('X的Y');
    workspace.addCurrentGroup();
    workspace.leave();

    await rename(['patterns', 'patterns-_Moved']);

    workspace.open();
    workspace.setMode('basket');
    expect(refs()).toEqual([{ dictionaryId: 'patterns-_Moved', key: 'X的Y' }]);
  });

  test('the Worklist card keeps its ticks, survivor and home', async () => {
    workspace.setMode('worklist');
    workspace.setFilter('all');
    const card = () => workspace.getSnapshot().card;
    expect(workspace.getSnapshot().current?.source).toBe('张三');
    workspace.pickTarget(THEME);
    workspace.toggleInclude(NOVEL_A);
    workspace.pickSurvivor(ROOT);

    await rename([THEME, 'properNouns-_Theme2'], [NOVEL_A, 'properNouns-f_A2']);

    expect(card()?.targetId).toBe('properNouns-_Theme2');
    expect(card()?.survivorId).toBe(ROOT);
    expect(
      card()
        ?.copies.filter((copy) => !copy.included)
        .map((copy) => copy.dictionaryId)
    ).toEqual(['properNouns-f_A2']);
  });
});
