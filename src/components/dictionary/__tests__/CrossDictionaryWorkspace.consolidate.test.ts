/**
 * Consolidating a duplicate group on the Worklist card (GLOSSARY.md "Consolidation"), run
 * without React over the real Dictionary Store and the fake dictionary disk. Undo is the
 * history's: the inverse of the one recorded edit, committed through the same store.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { invert, planUpdate, type DictionaryEdit } from '../../../utils/dictionary/DictionaryEdit';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const ROOT = 'properNouns';
const THEME = 'properNouns-_Theme';
const NOVEL = 'properNouns-f_A';
const EMPTY = 'properNouns-_Other';

const initial = () => ({
  characters: { 张: 'trương', 三: 'tam' },
  phrases: {},
  [ROOT]: { 张三: entry('Trương Tam') },
  [THEME]: { 张三: entry('Trương Ba', { semanticType: 'character' }) },
  [NOVEL]: { 张三: entry('Trương Tam') },
  [EMPTY]: {},
});

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
let history: DictionaryEdit[];

const card = () => {
  const c = workspace.getSnapshot().card;
  if (!c) throw new Error('no card');
  return c;
};
const holds = (id: string) => store.getSnapshot().dictionaries[id].张三;
const undo = () => store.commit(() => invert(history[history.length - 1]));

beforeEach(async () => {
  fake = fakeDictionaryDisk(initial());
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  history = [];
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan) => store.commit(plan, (edit) => history.push(edit)),
  });
  workspace.attach();
  workspace.open();
  workspace.setFilter('all');
  expect(workspace.getSnapshot().current?.source).toBe('张三');
});

describe('the card', () => {
  test('ticks every copy, suggests the generic copy as both survivor and home, and marks what differs', () => {
    const c = card();
    expect(c.copies.map((copy) => copy.included)).toEqual([true, true, true]);
    expect(c.targetId).toBe(THEME);
    expect(c.survivorId).toBe(THEME);
    expect(c.fields).toMatchObject({ translation: 'Trương Ba', semanticType: 'character' });
    expect([...c.differs].sort()).toEqual(['semanticType', 'translation']);
    expect(c.canConsolidate).toBe(true);
  });

  test('differs reads only the ticked copies', () => {
    workspace.pickTarget(ROOT);
    workspace.toggleInclude(THEME);
    expect([...card().differs]).toEqual([]);
  });

  test("the home dictionary's own copy is always included", () => {
    workspace.toggleInclude(THEME);
    workspace.pickTarget(ROOT);
    expect(card().copies.find((copy) => copy.dictionaryId === ROOT)?.included).toBe(true);
    workspace.toggleInclude(ROOT);
    expect(card().copies.find((copy) => copy.dictionaryId === ROOT)?.included).toBe(true);
    // An unticked copy made the home is ticked again.
    workspace.toggleInclude(NOVEL);
    workspace.pickTarget(NOVEL);
    expect(card().copies.find((copy) => copy.dictionaryId === NOVEL)?.included).toBe(true);
  });

  test('offers every in-memory dictionary of the family as a home', () => {
    expect([...card().targets].sort()).toEqual([EMPTY, NOVEL, THEME, ROOT, 'phrases'].sort());
  });

  test('an invalid survivor cannot be consolidated, and says why', () => {
    workspace.editSurvivor({ translation: '   ' });
    expect(card().canConsolidate).toBe(false);
    expect(card().problem).not.toBeNull();
  });
});

describe('consolidating', () => {
  test('full: the survivor stays in its home, every other copy is deleted, the group leaves the queue', async () => {
    const outcome = await workspace.consolidate();
    expect(outcome?.result.status).toBe('ok');
    expect(holds(THEME)).toEqual(entry('Trương Ba', { semanticType: 'character' }));
    expect(holds(ROOT)).toBeUndefined();
    expect(holds(NOVEL)).toBeUndefined();
    expect(fake.files[ROOT]).toEqual({});
    expect(workspace.getSnapshot().queue).toEqual([]);
  });

  test('an edited survivor into a dictionary holding none of the copies', async () => {
    workspace.pickSurvivor(ROOT);
    workspace.editSurvivor({ translation: 'Trương Tam Phong', semanticType: 'character' });
    workspace.pickTarget(EMPTY);
    await workspace.consolidate();
    expect(holds(EMPTY)).toEqual(entry('Trương Tam Phong', { semanticType: 'character' }));
    expect([ROOT, THEME, NOVEL].map(holds)).toEqual([undefined, undefined, undefined]);
  });

  test('partial: the unticked copy stays, and the group stays a duplicate group with a fresh card', async () => {
    workspace.toggleInclude(NOVEL);
    await workspace.consolidate();
    expect(holds(ROOT)).toBeUndefined();
    expect(holds(NOVEL)).toEqual(entry('Trương Tam'));
    const group = workspace.getSnapshot().current;
    expect(group?.source).toBe('张三');
    expect(group?.copies.map((copy) => copy.dictionaryId).sort()).toEqual([NOVEL, THEME].sort());
    expect(card().copies.every((copy) => copy.included)).toBe(true);
  });

  test('one undo restores every copy', async () => {
    workspace.pickTarget(EMPTY);
    workspace.editSurvivor({ translation: 'Trương Tam Phong' });
    await workspace.consolidate();
    expect(history).toHaveLength(1);
    expect((await undo()).status).toBe('ok');
    expect(store.getSnapshot().dictionaries).toEqual(initial());
    expect(fake.files).toEqual(initial());
  });

  test('a proper noun kept in phrases arrives with VAR on, as the card shows it', async () => {
    workspace.pickSurvivor(ROOT);
    workspace.pickTarget('phrases');
    expect(card().fields.allowAsPatternVariable).toBe(true);
    await workspace.consolidate();
    expect(holds('phrases')).toEqual(entry('Trương Tam', { allowAsPatternVariable: true }));
  });

  test('a stale commit is refused with the changed keys named, and changes nothing', async () => {
    // An edit queued ahead of the consolidation: the card was planned before it landed.
    const queued = store.commit((d) => planUpdate(d, ROOT, '张三', '张三', 'Trương Tam (sửa)'));
    const outcome = await workspace.consolidate();
    await queued;
    expect(outcome?.result).toEqual({ status: 'refused', changedKeys: ['张三'] });
    expect(holds(ROOT)).toEqual(entry('Trương Tam (sửa)'));
    expect(holds(THEME)).toEqual(entry('Trương Ba', { semanticType: 'character' }));
    expect(holds(NOVEL)).toEqual(entry('Trương Tam'));
    expect(history).toEqual([]);
  });
});
