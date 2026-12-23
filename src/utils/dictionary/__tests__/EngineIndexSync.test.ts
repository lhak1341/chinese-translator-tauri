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

beforeEach(async () => {
  fake = fakeDictionaryDisk({ [A]: { 张三: entry('Trương Tam') }, [B]: {} });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  indexes = [];
  rebuild.mockReset().mockImplementation(async (active: string[]) => {
    indexes.push({ active, files: structuredClone(fake.files) });
    return { indexVersion: indexes.length, unread: [] };
  });
  sync = createEngineIndexSync({
    onSaved: store.onSaved,
    onRename: store.onRename,
    betweenWrites: store.betweenWrites,
    rebuild,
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

test('a rename rebuilds once, under the new id', async () => {
  sync.setActive([A, B]);
  await flush();
  fake.files[`${A}2`] = fake.files[A];
  delete fake.files[A];
  await store.rename([[A, `${A}2`]]);
  // What the app's config and binding then say.
  sync.setActive([`${A}2`, B]);
  await flush();
  expect(lists()).toEqual([
    [A, B],
    [`${A}2`, B],
  ]);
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
      return { indexVersion: 1, unread: [] };
    },
  });
  const stop = other.open();
  other.setActive([B]);
  await flush();
  stop();
  await store.commit((d) => planAdd(d, A, '王五', 'x'));
  await flush();
  expect(lists()).toEqual([['other', B]]);
});
