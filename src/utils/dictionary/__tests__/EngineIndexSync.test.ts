/**
 * When the native engine's index is rebuilt: over the real Dictionary Store and a fake disk. The
 * fake engine reads the files when it is asked, as Rust does.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createDictionaryStore } from '../../../components/dictionary/DictionaryStore';
import type { DictionaryStore } from '../../../components/dictionary/DictionaryStore';
import { fakeDictionaryDisk } from '../../../components/dictionary/__tests__/fakeDictionaryDisk';
import type { DictionaryData } from '../../../types/DictionaryTypes';
import { planAdd, planMove } from '../DictionaryEdit';
import type { Dictionaries } from '../DictionaryEdit';
import { createEngineIndexSync } from '../EngineIndexSync';
import type { EngineIndexSync } from '../EngineIndexSync';

vi.mock(import('../../logger'), () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() } as never,
}));

const A = 'properNouns-A';
const B = 'properNouns-B';
const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });
const flush = () => new Promise((r) => setTimeout(r, 0));

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let sync: EngineIndexSync;
/** Each index built: the active list, and the files it read. */
let indexes: Array<{ active: string[]; files: Dictionaries }>;
const rebuild = vi.fn();
const recountAtLaunch = vi.fn();
const onBuilt = vi.fn();
const onFailed = vi.fn();

beforeEach(async () => {
  fake = fakeDictionaryDisk({ [A]: { 张三: entry('Trương Tam') }, [B]: {} });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  indexes = [];
  rebuild.mockReset().mockImplementation(async (active: string[]) => {
    indexes.push({ active, files: structuredClone(fake.files) });
    return { indexVersion: indexes.length, unread: [], countError: null };
  });
  onBuilt.mockReset();
  onFailed.mockReset();
  recountAtLaunch.mockReset().mockResolvedValue(undefined);
  sync = createEngineIndexSync({
    onSaved: store.onSaved,
    onRename: store.onRename,
    betweenWrites: store.betweenWrites,
    rebuild,
    onBuilt,
    onFailed,
    recountAtLaunch,
  });
  sync.open();
});

const lists = () => indexes.map(({ active }) => active);

test('the first list builds the index, and the same list again builds nothing', async () => {
  sync.setActive([A]);
  sync.setActive([A]);
  await flush();
  expect(lists()).toEqual([[A]]);
});

test('a build is reported with its version and the files it lacks, a failed one as failed', async () => {
  sync.setActive([A]);
  await flush();
  rebuild.mockRejectedValueOnce(new Error('no'));
  sync.setActive([B]);
  await flush();
  expect(onBuilt.mock.calls).toEqual([[1, []]]);
  expect(onFailed).toHaveBeenCalledTimes(1);

  rebuild.mockResolvedValueOnce({ indexVersion: 2, unread: [B], countError: null });
  await store.loadAll();
  await flush();
  expect(onBuilt).toHaveBeenLastCalledWith(2, [B]);
  expect(onFailed).toHaveBeenCalledTimes(1);
});

test('a save before the list is known builds nothing; the list then does', async () => {
  await store.commit((d) => planAdd(d, A, '王五', 'x'));
  await flush();
  expect(indexes).toEqual([]);

  sync.setActive([A]);
  await flush();
  expect(indexes[0].files[A]).toHaveProperty('王五');
});

test('a saved edit rebuilds once with the list in force, from the saved files', async () => {
  sync.setActive([A, B]);
  await flush();
  await store.commit((d) => planMove(d, A, B, ['张三']));
  await flush();

  expect(lists()).toEqual([
    [A, B],
    [A, B],
  ]);
  expect(indexes[1].files).toEqual({ [A]: {}, [B]: { 张三: entry('Trương Tam') } });
});

test('a full reload (Cmd-R) reads files changed outside the app', async () => {
  sync.setActive([A]);
  await flush();
  fake.files[A] = { 张三: entry('changed on disk') };
  await store.loadAll();
  await flush();

  expect(indexes).toHaveLength(2);
  expect(indexes[1].files[A]).toEqual({ 张三: entry('changed on disk') });
});

test('a full reload that fails still asks for the index, from the files Rust can read', async () => {
  sync.setActive([A]);
  await flush();
  fake.files[A] = { 张三: entry('changed on disk') };
  fake.deps.listDictionaries.mockRejectedValueOnce(new Error('ipc down'));
  await expect(store.loadAll()).rejects.toThrow('ipc down');
  await flush();

  expect(indexes).toHaveLength(2);
  expect(indexes[1].files[A]).toEqual({ 张三: entry('changed on disk') });
});

test('a rename rebuilds once, under the new id', async () => {
  sync.setActive([A, B]);
  await flush();
  await store.rename(A, `${A}2`);
  // What the app's config and binding then say.
  sync.setActive([`${A}2`, B]);
  await flush();
  expect(lists()).toEqual([
    [A, B],
    [`${A}2`, B],
  ]);
});

test('a rename waits for an index that is reading the files', async () => {
  sync.setActive([A]);
  await flush();
  let read!: () => void;
  rebuild.mockImplementationOnce(async (active: string[]) => {
    await new Promise<void>((resolve) => (read = resolve));
    indexes.push({ active, files: structuredClone(fake.files) });
    return { indexVersion: indexes.length, unread: [], countError: null };
  });
  await store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
  const renaming = store.rename(A, `${A}2`);
  await flush();
  read();
  await renaming;
  await flush();

  // Moved under it, A's file would have been missing, and its names gone from the index.
  expect(indexes.map(({ active, files }) => active.every((id) => id in files))).toEqual([
    true,
    true,
    true,
  ]);
});

describe('the new keys, for Rust to count', () => {
  const added = () => rebuild.mock.calls.map(([, keys]) => keys as string[]);
  const add = (key: string) => store.commit((d) => planAdd(d, A, key, 'x'));

  test('go with the rebuild of the save that brought them, and once', async () => {
    sync.setActive([A]);
    await add('王五');
    await store.commit((d) => planAdd(d, A, '王五', 'another translation'));
    await flush();
    expect(added()).toEqual([[], ['王五'], []]);
  });

  test('wait for the first list, and for a rebuild that succeeds', async () => {
    await add('王五');
    rebuild.mockRejectedValueOnce(new Error('disk gone'));
    sync.setActive([A]);
    await flush();
    await add('赵六');
    await flush();
    expect(added()).toEqual([['王五'], ['王五', '赵六']]);
  });
});

test('new keys that could not be counted go with the next rebuild too', async () => {
  sync.setActive([A]);
  await flush();
  rebuild.mockResolvedValueOnce({ indexVersion: 2, unread: [B], countError: 'unreadable' });
  for (const key of ['王五', '赵六', '孙七']) {
    await store.commit((d) => planAdd(d, A, key, 'x'));
    await flush();
  }
  expect(rebuild.mock.calls.map(([, keys]) => keys as string[])).toEqual([
    [],
    ['王五'],
    ['王五', '赵六'],
    ['孙七'],
  ]);
});

describe('the word recount of a launch', () => {
  test('starts once, after the first index, and an edit waits until its files are read', async () => {
    let read!: () => void;
    recountAtLaunch.mockReturnValue(new Promise<void>((resolve) => (read = resolve)));
    rebuild.mockRejectedValueOnce(new Error('disk gone'));
    sync.setActive([A]);
    await flush();
    expect(recountAtLaunch).not.toHaveBeenCalled();

    sync.setActive([A, B]);
    await flush();
    expect(indexes).toHaveLength(1);
    expect(recountAtLaunch).toHaveBeenCalledTimes(1);
    const editing = store.commit((d) => planAdd(d, A, '王五', 'x'));
    await flush();
    expect(fake.files[A]).not.toHaveProperty('王五');

    read();
    await editing;
    await flush();
    expect(indexes).toHaveLength(2);
    expect(recountAtLaunch).toHaveBeenCalledTimes(1);
  });

  test('that cannot start stops nothing', async () => {
    recountAtLaunch.mockRejectedValue(new Error('ipc down'));
    sync.setActive([A]);
    await flush();
    await store.commit((d) => planAdd(d, A, '王五', 'x'));
    await flush();
    expect(indexes).toHaveLength(2);
  });
});

describe('a dictionary turned on or off', () => {
  test('rebuilds without a save', async () => {
    sync.setActive([A]);
    sync.setActive([A, B]);
    await flush();
    sync.setActive([B]);
    await flush();
    // The two lists given at once are one rebuild, with the later.
    expect(lists()).toEqual([[A, B], [B]]);
  });

  test('during an edit that fails to save, waits and reads the files as they were', async () => {
    sync.setActive([A]);
    await flush();
    let failB!: () => void;
    fake.deps.save.mockImplementation(async (id: string, data: DictionaryData) => {
      if (id === B) {
        await new Promise<void>((resolve) => (failB = resolve));
        return { success: false };
      }
      fake.files[id] = structuredClone(data);
      return { success: true };
    });
    const moving = store.commit((d) => planMove(d, A, B, ['张三']));
    await flush();
    sync.setActive([A, B]);
    await flush();
    expect(indexes).toHaveLength(1);

    failB();
    expect((await moving).status).toBe('saveFailed');
    await flush();
    expect(indexes).toHaveLength(2);
    expect(indexes[1].files[A]).toHaveProperty('张三');
  });

  test('is not built twice when a save behind which it waits already read the new list', async () => {
    sync.setActive([A]);
    await flush();
    const saving = store.commit((d) => planAdd(d, A, '王五', 'x'));
    sync.setActive([A, B]);
    await saving;
    await flush();
    expect(lists()).toEqual([[A], [A, B]]);
  });

  test('and back again after a failed rebuild builds the first list anew', async () => {
    sync.setActive([A]);
    await flush();
    rebuild.mockRejectedValueOnce(new Error('disk gone'));
    sync.setActive([A, B]);
    await flush();
    sync.setActive([A]);
    await flush();
    expect(lists()).toEqual([[A], [A]]);
  });
});

test('stopped, it hears no more saves', async () => {
  const other = createEngineIndexSync({
    onSaved: store.onSaved,
    onRename: store.onRename,
    betweenWrites: store.betweenWrites,
    rebuild: async (active) => {
      indexes.push({ active: ['other', ...active], files: {} });
      return { indexVersion: 1, unread: [], countError: null };
    },
    onBuilt,
    onFailed,
    recountAtLaunch,
  });
  const stop = other.open();
  other.setActive([B]);
  await flush();
  stop();
  await store.commit((d) => planAdd(d, A, '王五', 'x'));
  await flush();
  expect(lists()).toEqual([['other', B]]);
});
