/**
 * The cross-dictionary workspace's Basket, run without React over the real Dictionary Store and
 * the fake dictionary disk: live search over the family, and a basket built over several
 * searches. Building a basket writes nothing; gathering it is `CrossDictionaryWorkspace.gather.test.ts`.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { planUpdate, planDelete } from '../../../utils/dictionary/DictionaryEdit';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
const commit = vi.fn();

const basket = () => workspace.getSnapshot().basket;
const results = () => basket().results.map((group) => group.source);
const contents = () => basket().entries.map((item) => `${item.ref.dictionaryId}:${item.ref.key}`);

beforeEach(async () => {
  commit.mockReset();
  fake = fakeDictionaryDisk({
    characters: { 张: 'trương', 三: 'tam' },
    properNouns: {
      张三: entry('Trương Tam'),
      李四: entry('Lý Tứ'),
      张三丰: entry('Trương Tam Phong'),
    },
    'properNouns-_Theme': { 张三: entry('Trương Ba'), 洛阳: entry('Lạc Dương') },
    'properNouns-f_A': { 洛阳: entry('Lạc Dương') },
    patterns: { X的Y: entry('Y của X') },
    'patterns-_Theme': { X张三: entry('X Trương Tam') },
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  workspace = createCrossDictionaryWorkspace({ dictionaries: store, commit });
  workspace.attach();
  workspace.open();
});

describe('the mode switch', () => {
  test('Tab switches between the Worklist and the Basket; opening lands on the Worklist', () => {
    expect(workspace.getSnapshot().mode).toBe('worklist');
    workspace.toggleMode();
    expect(workspace.getSnapshot().mode).toBe('basket');
    workspace.toggleMode();
    expect(workspace.getSnapshot().mode).toBe('worklist');
    workspace.toggleMode();
    workspace.leave();
    workspace.open();
    expect(workspace.getSnapshot().mode).toBe('worklist');
  });

  test('both modes read one family index: a Worklist group and a search group share their copies', () => {
    const fromWorklist = workspace.getSnapshot().queue.find((group) => group.source === '张三');
    workspace.toggleMode();
    workspace.setSearchQuery('张三');
    const fromSearch = basket().results.find((group) => group.source === '张三');
    expect(fromWorklist).toBeDefined();
    expect(fromSearch?.copies).toBe(fromWorklist?.copies);
  });
});

describe('searching', () => {
  beforeEach(() => workspace.toggleMode());

  test('searches every dictionary of the family, ranked, each group with every copy', () => {
    workspace.setSearchQuery('张三');
    expect(results()).toEqual(['张三', '张三丰']);
    expect(basket().results[0].copies.map((copy) => copy.dictionaryId)).toEqual([
      'properNouns',
      'properNouns-_Theme',
    ]);
    workspace.setFamily('patterns');
    expect(results()).toEqual(['X张三']);
  });

  test('follows the Dictionary Store: an edit shows in the results at once', async () => {
    workspace.setSearchQuery('lý');
    expect(results()).toEqual(['李四']);
    await store.commit((dicts) =>
      planUpdate(dicts, 'properNouns', '李四', '李四', 'Lí Tứ', { allowAsPatternVariable: false })
    );
    expect(results()).toEqual([]);
  });

  test('a dictionary chip narrows the results and every chip keeps its count', () => {
    workspace.setSearchQuery('lạc');
    workspace.setBasketFilters({ dictionaries: new Set(['properNouns-f_A']) });
    expect(results()).toEqual(['洛阳']);
    expect(basket().dictionaryCounts.get('properNouns-_Theme')).toBe(1);
    expect(basket().dictionaryCounts.get('properNouns-f_A')).toBe(1);
    workspace.setBasketFilters({ dictionaries: new Set(['properNouns']) });
    expect(results()).toEqual([]);
  });

  test('each family keeps its own filters', () => {
    workspace.setBasketFilters({ activity: 'inactive' });
    workspace.setFamily('patterns');
    expect(basket().filters.activity).toBe('all');
    workspace.setFamily('lexical');
    expect(basket().filters.activity).toBe('inactive');
  });

  test('J/K move through the results, and a new query puts the cursor back on top', () => {
    workspace.setSearchQuery('trương');
    expect(results()).toEqual(['张三', '张三丰']);
    expect(basket().cursor).toBe(0);
    workspace.moveResultCursor(1);
    workspace.moveResultCursor(1);
    expect(basket().current?.source).toBe('张三丰');
    workspace.moveResultCursor(-1);
    expect(basket().current?.source).toBe('张三');
    workspace.moveResultCursor(1);
    workspace.setSearchQuery('trương tam');
    expect(basket().cursor).toBe(0);
  });
});

describe('the basket', () => {
  beforeEach(() => workspace.toggleMode());

  test('A adds the whole group under the cursor; Shift+A only its first copy', () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    expect(contents()).toEqual(['properNouns:张三', 'properNouns-_Theme:张三']);
    workspace.moveResultCursor(1);
    workspace.addCurrentFirstCopy();
    expect(contents()).toEqual([
      'properNouns:张三',
      'properNouns-_Theme:张三',
      'properNouns:张三丰',
    ]);
  });

  test('persists across searches, and adding a copy twice keeps one', () => {
    workspace.setSearchQuery('张三');
    workspace.addCopy({ dictionaryId: 'properNouns-_Theme', key: '张三' });
    workspace.setSearchQuery('lạc');
    workspace.addCurrentGroup();
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    expect(contents()).toEqual([
      'properNouns-_Theme:张三',
      'properNouns-_Theme:洛阳',
      'properNouns-f_A:洛阳',
      'properNouns:张三',
    ]);
    expect(workspace.isInBasket({ dictionaryId: 'properNouns', key: '张三' })).toBe(true);
  });

  test('adding only what is already there changes nothing and notifies no one', () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    const listener = vi.fn();
    const stop = workspace.subscribe(listener);
    const before = workspace.getSnapshot();
    workspace.addCurrentGroup();
    workspace.addCopy({ dictionaryId: 'properNouns', key: '张三' });
    stop();
    expect(listener).not.toHaveBeenCalled();
    expect(workspace.getSnapshot()).toBe(before);
  });

  test('an entry can be removed again', () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    workspace.removeFromBasket({ dictionaryId: 'properNouns', key: '张三' });
    expect(contents()).toEqual(['properNouns-_Theme:张三']);
  });

  test('shows each entry as the store holds it now, and drops one deleted since', async () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    expect(basket().entries[1].fields.translation).toBe('Trương Ba');
    await store.commit((dicts) =>
      planDelete(dicts, [{ dictionaryId: 'properNouns', key: '张三' }])
    );
    expect(contents()).toEqual(['properNouns-_Theme:张三']);
  });

  test('each family keeps its own basket for the session, and the switch counts both', () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    workspace.setFamily('patterns');
    expect(contents()).toEqual([]);
    workspace.addCurrentGroup();
    expect(contents()).toEqual(['patterns-_Theme:X张三']);
    expect(workspace.getSnapshot().basketCounts).toEqual({ lexical: 2, patterns: 1 });
    workspace.leave();
    workspace.open();
    expect(workspace.getSnapshot().basketCounts).toEqual({ lexical: 2, patterns: 1 });
  });

  test('building a basket writes nothing', () => {
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    workspace.removeFromBasket({ dictionaryId: 'properNouns', key: '张三' });
    expect(commit).not.toHaveBeenCalled();
    expect(fake.deps.save).not.toHaveBeenCalled();
  });
});
