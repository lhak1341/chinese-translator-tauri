/**
 * The Dictionary Store's load, reload, rename and import operations, and how they order against
 * commits on the one queue (ADR-055). The commit protocol itself is in `EditCommitter.test.ts`.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { createDictionaryStore } from '../DictionaryStore';
import type { DictionaryStore } from '../DictionaryStore';
import { invert, planAdd, planDelete, planMove } from '../../../utils/dictionary/DictionaryEdit';
import type { Dictionaries } from '../../../utils/dictionary/DictionaryEdit';
import type { DictionaryData } from '../../../types/DictionaryTypes';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

vi.mock('../../../utils/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

const A = 'properNouns-A';
const B = 'properNouns-B';

function entry(translation: string) {
  return { translation, allowAsPatternVariable: false };
}

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;

function memory(): Dictionaries {
  return store.getSnapshot().dictionaries;
}

const failNextListing = () =>
  fake.deps.listDictionaries.mockRejectedValueOnce(new Error('folder unreadable'));

/** Lets every settled promise run its continuations. */
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  fake = fakeDictionaryDisk({
    [A]: { 张三: entry('Trương Tam') },
    [B]: { 李四: entry('Lý Tứ') },
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  fake.deps.load.mockClear();
});

describe('the startup load', () => {
  test('lists and loads every dictionary', async () => {
    const fresh = createDictionaryStore(fake.deps);
    const result = await fresh.loadAll();

    expect(Object.keys(fresh.getSnapshot().dictionaryTypes).sort()).toEqual([A, B]);
    expect(fresh.getSnapshot().dictionaries[A]).toEqual({ 张三: entry('Trương Tam') });
    expect(result).toMatchObject({ stillFailedIds: [], total: 2 });
  });

  test('an edit made before it finishes waits for it, and plans against what it loaded', async () => {
    const fresh = createDictionaryStore(fake.deps);
    const loading = fresh.loadAll();
    const result = await fresh.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    await loading;

    expect(result.status).toBe('ok');
    expect(fake.files[A]).toEqual({ 张三: entry('Trương Tam'), 王五: entry('Vương Ngũ') });
  });

  test('an unreadable file is left out and marked unread', async () => {
    fake.unreadable.add('phrases');
    const result = await store.loadAll();

    expect(result.stillFailedIds).toEqual(['phrases']);
    expect(store.getSnapshot().unreadDictionaryIds).toEqual(['phrases']);
    expect('phrases' in memory()).toBe(false);
  });
});

describe('import', () => {
  /** An import that rewrites dictionary B's file, as the Rust command does. */
  function importRewritesB(files: DictionaryData) {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[B] = files;
      return { success: true, message: 'Imported 1 dictionary' };
    });
  }

  test('every dictionary is re-read, so an edit to one that was not selected keeps the import', async () => {
    importRewritesB({ 李四: entry('imported'), 赵六: entry('imported too') });

    const outcome = await store.importAll();
    await store.commit((d) => planAdd(d, B, '王五', 'Vương Ngũ'));

    expect(outcome).toEqual({ status: 'imported', message: 'Imported 1 dictionary' });
    expect(fake.files[B]).toEqual({
      李四: entry('imported'),
      赵六: entry('imported too'),
      王五: entry('Vương Ngũ'),
    });
  });

  test('onApplied runs inside the turn, after memory holds the import and before an edit queued behind it plans', async () => {
    importRewritesB({ 李四: entry('imported') });
    const order: string[] = [];
    const importing = store.importAll(() =>
      order.push(`applied:${memory()[B]['李四'].translation}`)
    );
    const committing = store.commit((d) => {
      order.push('planned');
      return planAdd(d, A, '王五', 'Vương Ngũ');
    });
    await Promise.all([importing, committing]);

    expect(order).toEqual(['applied:imported', 'planned']);
  });

  test('waits for an edit that is saving, so the edit cannot land its stale copy over the import', async () => {
    let releaseSave!: () => void;
    const saved = new Promise<void>((resolve) => (releaseSave = resolve));
    fake.deps.save.mockImplementationOnce(async (id, data) => {
      await saved;
      fake.files[id] = structuredClone(data);
      return { success: true };
    });
    importRewritesB({ 李四: entry('imported') });

    const committing = store.commit((d) => planAdd(d, B, '王五', 'Vương Ngũ'));
    const importing = store.importAll();
    await flush();
    expect(fake.deps.importFiles).not.toHaveBeenCalled();

    releaseSave();
    await Promise.all([committing, importing]);

    expect(fake.files[B]).toEqual({ 李四: entry('imported') });
    expect(memory()[B]).toEqual({ 李四: entry('imported') });
  });

  test('an edit queued behind it plans against the imported dictionaries', async () => {
    importRewritesB({ 李四: entry('imported') });

    const importing = store.importAll();
    const committing = store.commit((d) => planAdd(d, B, '王五', 'Vương Ngũ'));
    await Promise.all([importing, committing]);

    expect(fake.files[B]).toEqual({ 李四: entry('imported'), 王五: entry('Vương Ngũ') });
  });

  test('files the import left out make it incomplete, reloaded or not', async () => {
    const message = 'Imported 1 dictionaries, 1 errors: b.json: invalid JSON format';
    fake.deps.importFiles.mockResolvedValue({ success: true, message, error: 'b.json' });

    expect(await store.importAll()).toEqual({ status: 'imported', message, incomplete: true });
    fake.deps.load.mockRejectedValue(new Error('disk gone'));
    expect(await store.importAll()).toEqual({ status: 'reload-failed', message, incomplete: true });
  });

  test('a refusal or a cancelled dialog leaves memory alone and reports the error', async () => {
    fake.deps.importFiles.mockResolvedValue({ success: false, error: 'No file selected' });

    const outcome = await store.importAll();

    expect(outcome).toEqual({ status: 'failed', error: 'No file selected' });
    expect(fake.deps.load).not.toHaveBeenCalled();
  });

  test('a rejected import is reported, not thrown, and the queue keeps running', async () => {
    fake.deps.importFiles.mockRejectedValue(new Error('ipc down'));

    expect(await store.importAll()).toEqual({ status: 'failed', error: 'ipc down' });
    await store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    expect(fake.files[A]).toHaveProperty('王五');
  });

  test('files imported but unreadable afterwards is its own outcome', async () => {
    fake.deps.load.mockRejectedValue(new Error('disk gone'));

    expect(await store.importAll()).toEqual({ status: 'reload-failed', message: 'Imported' });
  });
});

describe('a restore from a backup', () => {
  test('takes a turn, re-reads everything, and drops a dictionary it removed', async () => {
    const onApplied = vi.fn();
    const restoring = store.restoreFiles(async () => {
      fake.files[A] = { 张三: entry('restored') };
      delete fake.files[B];
      return { success: true, message: 'Restored 2 dictionaries' };
    }, onApplied);
    const committing = store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    const outcome = await restoring;
    await committing;

    expect(outcome).toEqual({ status: 'imported', message: 'Restored 2 dictionaries' });
    expect(onApplied).toHaveBeenCalledOnce();
    expect(fake.files[A]).toEqual({ 张三: entry('restored'), 王五: entry('Vương Ngũ') });
    expect(B in memory()).toBe(false);
    expect(B in store.getSnapshot().dictionaryTypes).toBe(false);
  });

  test('a failed one is re-read too, since a file may not have been put back', async () => {
    const onApplied = vi.fn();
    const saved = vi.fn();
    store.onSaved(saved);
    const outcome = await store.restoreFiles(async () => {
      fake.files[A] = { 张三: entry('half restored') };
      return { success: false, error: 'disk full' };
    }, onApplied);

    expect(outcome).toEqual({ status: 'failed', error: 'disk full' });
    expect(memory()[A]).toEqual({ 张三: entry('half restored') });
    expect(onApplied).not.toHaveBeenCalled();
    expect(saved).toHaveBeenCalledOnce();
  });
});

describe('a full reload', () => {
  test('lists a dictionary that appeared on disk', async () => {
    fake.files['properNouns-C'] = {};
    await store.loadAll();

    expect('properNouns-C' in store.getSnapshot().dictionaryTypes).toBe(true);
    expect(memory()['properNouns-C']).toEqual({});
  });

  test('onApplied runs inside the turn, before an edit queued behind it plans', async () => {
    const order: string[] = [];
    const reloading = store.loadAll({ onApplied: () => order.push('applied') });
    const committing = store.commit((d) => {
      order.push('planned');
      return planAdd(d, A, '王五', 'Vương Ngũ');
    });
    await Promise.all([reloading, committing]);

    expect(order).toEqual(['applied', 'planned']);
  });
});

describe('reload of one dictionary', () => {
  test('does not read the disk until an edit that is saving has finished', async () => {
    let releaseSave!: () => void;
    const saveBlocked = new Promise<void>((r) => (releaseSave = r));
    fake.deps.save.mockImplementationOnce(async (id: string, data: DictionaryData) => {
      await saveBlocked;
      fake.files[id] = structuredClone(data);
      return { success: true };
    });

    const committing = store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    const reloading = store.reload(A);
    await flush();
    expect(fake.deps.load).not.toHaveBeenCalled();

    releaseSave();
    await Promise.all([committing, reloading]);

    // The reload read the saved file, so memory still holds the edit.
    expect(memory()[A]['王五']).toEqual(entry('Vương Ngũ'));
  });

  test('replaces memory with the file', async () => {
    fake.files[A] = { 张三: entry('changed on disk') };
    await store.reload(A);

    expect(memory()[A]).toEqual({ 张三: entry('changed on disk') });
  });

  test('a failed read drops the in-memory copy and marks it unread, and edits to it are refused', async () => {
    fake.unreadable.add(A);
    await store.reload(A);

    expect(A in memory()).toBe(false);
    expect(store.getSnapshot().unreadDictionaryIds).toEqual([A]);
    const result = await store.commit((d) => planAdd(d, A, '王五', 'x'));
    expect(result).toEqual({
      status: 'invalid',
      reason: `Couldn't read ${A}.json; not saving over it`,
    });
  });

  test('a clean read after a failed one lifts the unread mark', async () => {
    fake.unreadable.add(A);
    await store.reload(A);
    fake.unreadable.delete(A);
    await store.reload(A);

    expect(store.getSnapshot().unreadDictionaryIds).toEqual([]);
    expect(memory()[A]).toEqual({ 张三: entry('Trương Tam') });
  });

  test('a dictionary just created on disk is listed', async () => {
    fake.files['properNouns-C'] = {};
    await store.reload('properNouns-C');

    expect('properNouns-C' in store.getSnapshot().dictionaryTypes).toBe(true);
  });

  test('a load that throws is logged, and memory is left as it was', async () => {
    fake.deps.load.mockRejectedValueOnce(new Error('ipc down'));
    await expect(store.reload(A)).resolves.toBeUndefined();

    expect(memory()[A]).toEqual({ 张三: entry('Trương Tam') });
  });
});

describe('rename', () => {
  test('loads the new id and drops the old one in one turn, before the next edit plans', async () => {
    const seen: string[][] = [];
    const renamed = vi.fn();
    store.onRename(renamed);

    const renaming = store.rename(A, 'properNouns-A2');
    const committing = store.commit((d) => {
      seen.push(Object.keys(d).sort());
      return planAdd(d, 'properNouns-A2', '王五', 'Vương Ngũ');
    });
    const [, result] = await Promise.all([renaming, committing]);

    expect(seen).toEqual([['properNouns-A2', B].sort()]);
    expect(result.status).toBe('ok');
    expect(renamed.mock.calls).toEqual([[[[A, 'properNouns-A2']]]]);
    expect(Object.keys(store.getSnapshot().dictionaryTypes).sort()).toEqual(
      ['properNouns-A2', B].sort()
    );
    // The edit queued behind the rename saved under the new id.
    expect(fake.files['properNouns-A2']['王五']).toEqual(entry('Vương Ngũ'));
  });

  test('an edit waiting when the rename starts is saved first, and moves with the file', async () => {
    let release!: () => void;
    const reading = new Promise<void>((resolve) => (release = resolve));
    // The engine still reads the files of an earlier save: the next operation waits for it.
    store.onSaved(() => reading);
    await store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));

    const committing = store.commit((d) => planAdd(d, A, '赵六', 'Triệu Lục'));
    const renaming = store.rename(A, 'properNouns-A2');
    await flush();
    release();

    expect((await committing).status).toBe('ok');
    expect(await renaming).toEqual({ success: true });
    expect(Object.keys(fake.files).sort()).toEqual(['properNouns-A2', B].sort());
    expect(Object.keys(fake.files['properNouns-A2']).sort()).toEqual(
      ['张三', '王五', '赵六'].sort()
    );
    expect(memory()['properNouns-A2']).toEqual(fake.files['properNouns-A2']);
  });

  test('a refused move changes nothing in memory and tells no one', async () => {
    const before = store.getSnapshot();
    const heard = vi.fn();
    store.onRename(heard);
    store.onSaved(heard);
    store.subscribe(heard);

    expect(await store.rename(A, B)).toEqual({
      success: false,
      error: 'Dictionary already exists',
    });

    expect(store.getSnapshot()).toBe(before);
    expect(heard).not.toHaveBeenCalled();
  });

  test('publishes once, after the rename listeners, which already read the new ids', async () => {
    const [PAIR, PATTERNS] = ['properNouns-_T', 'patterns-_T'];
    fake.files[PAIR] = {};
    fake.files[PATTERNS] = {};
    await store.loadAll();
    const heard: string[] = [];
    const ids = () => Object.keys(memory()).sort().join(' ');
    store.subscribe(() => heard.push(`published ${ids()}`));
    const unsubscribe = store.onRename((renames) => {
      heard.push(`renamed ${renames.length}: ${ids()}`);
    });

    await store.rename(PAIR, `${PAIR}2`);

    const after = `${PATTERNS}2 ${A} ${B} ${PAIR}2`;
    expect(heard).toEqual([`renamed 2: ${after}`, `published ${after}`]);

    unsubscribe();
    heard.length = 0;
    await store.rename(`${PAIR}2`, PAIR);
    expect(heard).toEqual([`published ${PATTERNS} ${A} ${B} ${PAIR}`]);
  });

  test.each([
    ['is unreadable', () => fake.unreadable.add(`${A}2`)],
    ['throws while loading', () => fake.deps.load.mockRejectedValueOnce(new Error('ipc down'))],
  ])('a renamed file that %s is unread under its new id, never empty', async (_, breakLoad) => {
    breakLoad();

    await store.rename(A, `${A}2`);

    expect(memory()).not.toHaveProperty(A);
    expect(memory()).not.toHaveProperty(`${A}2`);
    expect(store.getSnapshot().unreadDictionaryIds).toEqual([`${A}2`]);
  });
});

describe('the outcome of the last full load (lastLoad)', () => {
  const lastLoad = () => store.getSnapshot().lastLoad;

  test('is null before the first load', () => {
    expect(createDictionaryStore(fake.deps).getSnapshot().lastLoad).toBeNull();
  });

  test('a load where every file read is ok', () => {
    expect(lastLoad()).toEqual({ severity: 'ok' });
  });

  test('a load where some files failed is a warning naming them', async () => {
    fake.unreadable.add(B);
    const result = await store.loadAll();

    expect(lastLoad()).toMatchObject({ severity: 'warning', failedIds: [B], total: 2 });
    expect(result.outcome).toBe(lastLoad());
  });

  test('a load where no file read is critical, and the next good load clears it', async () => {
    fake.unreadable.add(A);
    fake.unreadable.add(B);
    await store.loadAll();
    expect(lastLoad()?.severity).toBe('critical');

    fake.unreadable.clear();
    await store.loadAll();
    expect(lastLoad()).toEqual({ severity: 'ok' });
  });

  test('a load that throws is critical, and still rejects', async () => {
    fake.deps.listDictionaries.mockRejectedValueOnce(new Error('disk gone'));

    await expect(store.loadAll()).rejects.toThrow('disk gone');
    expect(lastLoad()).toEqual({
      severity: 'critical',
      message: 'Failed to load dictionaries: disk gone',
    });
  });

  test("an import's re-read sets it", async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.unreadable.add(B);
      return { success: true, message: 'Imported' };
    });
    await store.importAll();

    expect(lastLoad()).toMatchObject({ severity: 'warning', failedIds: [B] });
  });

  test('reloading or renaming one dictionary leaves it alone', async () => {
    fake.unreadable.add(A);
    fake.unreadable.add(B);
    await store.loadAll();
    const critical = lastLoad();

    fake.unreadable.clear();
    await store.reload(A);
    await store.rename(A, 'properNouns-A2');

    expect(lastLoad()).toBe(critical);
  });
});

describe('a listing that fails', () => {
  test('at the first load, falls back to the built-in dictionaries', async () => {
    const fresh = createDictionaryStore(fake.deps);
    failNextListing();
    await fresh.loadAll();

    expect(Object.keys(fresh.getSnapshot().dictionaries)).toEqual(['properNouns']);
    expect(fresh.getSnapshot().unreadDictionaryIds).toEqual([]);
  });

  test('while a created dictionary is read, keeps the list and adds it', async () => {
    fake.files['properNouns-C'] = {};
    failNextListing();
    await store.reload('properNouns-C');

    expect(Object.keys(store.getSnapshot().dictionaryTypes).sort()).toEqual([
      A,
      B,
      'properNouns-C',
    ]);
  });

  test('during a rename, keeps the list with the new id in place of the old', async () => {
    failNextListing();
    await store.rename(A, 'properNouns-A2');

    const { dictionaryTypes, dictionaries } = store.getSnapshot();
    expect(Object.keys(dictionaryTypes).sort()).toEqual(['properNouns-A2', B]);
    expect(dictionaryTypes['properNouns-A2']).toMatchObject({
      id: 'properNouns-A2',
      label: 'Proper Nouns - A2',
    });
    expect(Object.keys(dictionaries).sort()).toEqual(['properNouns-A2', B]);
  });
});

describe('a full load that fails at the listing', () => {
  test('refuses an edit to every dictionary, and leaves the changed file alone', async () => {
    fake.files[A] = { 赵六: entry('changed outside') };
    failNextListing();
    await store.loadAll().catch(() => undefined);

    for (const id of [A, B]) {
      const result = await store.commit((d) => planAdd(d, id, '王五', 'Vương Ngũ'));
      expect(result).toEqual({
        status: 'invalid',
        reason: expect.stringContaining(`Couldn't read ${id}.json`),
      });
    }
    expect(fake.files).toEqual({
      [A]: { 赵六: entry('changed outside') },
      [B]: { 李四: entry('Lý Tứ') },
    });
  });

  test('after an import, refuses an edit and leaves the imported file alone', async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[B] = { 赵六: entry('imported') };
      return { success: true, message: 'Imported' };
    });
    failNextListing();
    expect((await store.importAll()).status).toBe('reload-failed');

    const result = await store.commit((d) => planAdd(d, B, '王五', 'Vương Ngũ'));
    expect(result.status).toBe('invalid');
    expect(fake.files[B]).toEqual({ 赵六: entry('imported') });
  });

  test('a file that was already unread stays unread', async () => {
    fake.unreadable.add(B);
    await store.reload(B);
    failNextListing();
    await store.loadAll().catch(() => undefined);

    expect([...store.getSnapshot().unreadDictionaryIds].sort()).toEqual([A, B]);
  });

  test('the next load that works makes them editable again, with what is on disk', async () => {
    fake.files[A] = { 赵六: entry('changed outside') };
    failNextListing();
    await store.loadAll().catch(() => undefined);
    await store.loadAll();

    expect(store.getSnapshot().unreadDictionaryIds).toEqual([]);
    const result = await store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    expect(result.status).toBe('ok');
    expect(fake.files[A]).toEqual({ 赵六: entry('changed outside'), 王五: entry('Vương Ngũ') });
  });
});

describe('telling the engine what was saved (onSaved)', () => {
  /** A fake engine: every time it is told, it reads the files. */
  let told: Dictionaries[];
  /** The new keys it was told of, each time. */
  let added: string[][];
  let stop: () => void;
  const commit = (plan: Parameters<DictionaryStore['commit']>[0]) => store.commit(plan);

  beforeEach(() => {
    told = [];
    added = [];
    stop = store.onSaved((keys) => {
      added.push(keys);
      told.push(structuredClone(fake.files));
    });
  });

  /** A save that fails for `id` while `failing` is on. */
  function failSavesOf(id: string) {
    fake.deps.save.mockImplementation(async (saved, data) => {
      if (saved === id) return { success: false };
      fake.files[saved] = structuredClone(data);
      return { success: true };
    });
  }

  test('an add, an edit, a delete, an undo and a redo each tell it once, with the saved files', async () => {
    const steps: Array<[Parameters<DictionaryStore['commit']>[0], string | undefined]> = [];
    const added = await commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    if (added.status !== 'ok') throw new Error('the add did not commit');
    steps.push(
      [(d) => planAdd(d, A, '王五', 'Vương Năm'), 'Vương Năm'],
      [(d) => planAdd(d, A, '王五', 'Vương Ngũ'), 'Vương Ngũ'],
      [() => invert(added.edit), undefined],
      [() => added.edit, 'Vương Ngũ'],
      [(d) => planDelete(d, [{ dictionaryId: A, key: '王五' }]), undefined]
    );
    expect(told).toHaveLength(1);
    expect(told[0][A]['王五']).toEqual(entry('Vương Ngũ'));

    for (const [index, [plan, translation]] of steps.entries()) {
      expect((await commit(plan)).status).toBe('ok');
      expect(told).toHaveLength(index + 2);
      expect(told[index + 1][A]['王五']).toEqual(translation && entry(translation));
    }
  });

  test('a move across two dictionaries tells it once, when both are saved', async () => {
    await commit((d) => planMove(d, A, B, ['张三']));

    expect(told).toHaveLength(1);
    expect(told[0][A]).not.toHaveProperty('张三');
    expect(told[0][B]).toHaveProperty('张三');
  });

  test('an edit that fails to save, or changes nothing, or is refused, tells it nothing', async () => {
    failSavesOf(B);
    expect((await commit((d) => planMove(d, A, B, ['张三']))).status).toBe('saveFailed');
    await commit((d) => planDelete(d, [{ dictionaryId: A, key: '无' }]));
    await commit((d) => planAdd(d, 'properNouns-X', 'k', 'v'));

    expect(told).toEqual([]);
  });

  test('an import, a full reload, a reload of one dictionary and a rename each tell it once', async () => {
    await store.importAll();
    expect(told).toHaveLength(1);
    await store.loadAll();
    expect(told).toHaveLength(2);
    await store.reload(A);
    expect(told).toHaveLength(3);
    await store.rename(A, 'properNouns-A2');
    expect(told).toHaveLength(4);
  });

  test('it is told which keys are new, and none for a changed translation or type', async () => {
    const add = await commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    if (add.status !== 'ok') throw new Error('the add did not commit');
    await commit((d) => planAdd(d, A, '王五', 'Vương Năm', { semanticType: 'character' }));
    await commit(() => ({ ...add.edit, changes: [] }));
    await commit((d) => planDelete(d, [{ dictionaryId: A, key: '王五' }]));
    await commit((d) => planMove(d, A, B, ['张三']));
    expect(added).toEqual([['王五'], [], [], ['张三']]);
  });

  test('an import and a reload tell it what the files gained, in new dictionaries too', async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[A] = { 张三: entry('changed'), 王五: entry('x') };
      fake.files['properNouns-New'] = { 赵六: entry('x'), 王五: entry('y') };
      return { success: true };
    });
    await store.importAll();
    fake.files[B] = { 孙七: entry('x') };
    await store.reload(B);
    await store.loadAll();
    expect(added.map((keys) => keys.sort())).toEqual([['王五', '赵六'].sort(), ['孙七'], []]);
  });

  test('an import over an unread file tells it of every key there', async () => {
    fake.unreadable.add(B);
    await store.reload(B);
    fake.deps.importFiles.mockImplementation(async () => {
      fake.unreadable.delete(B);
      fake.files[B] = { 孙七: entry('x') };
      return { success: true };
    });
    await store.importAll();
    expect(added).toEqual([[], ['孙七']]);
  });

  test('the first load, a file readable again and a rename bring nothing new', async () => {
    const other = createDictionaryStore(fake.deps);
    other.onSaved((keys) => void added.push(keys));
    fake.unreadable.add(A);
    await other.loadAll();
    fake.unreadable.delete(A);
    await other.loadAll();
    await other.rename(A, 'properNouns-A2');
    expect(added).toEqual([[], [], []]);
  });

  test('after an import that could not be re-read, the next good read tells it what the files gained', async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[A] = { 张三: entry('changed'), 王五: entry('x') };
      fake.files[B] = { 李四: entry('Lý Tứ'), 孙七: entry('x') };
      fake.files['properNouns-New'] = { 赵六: entry('x') };
      return { success: true };
    });
    failNextListing();
    await store.importAll();
    // A second failure forgets nothing, and one dictionary may come back before the rest.
    failNextListing();
    await store.loadAll().catch(() => undefined);
    await store.reload(A);
    await store.loadAll();
    await store.loadAll();

    expect(added.map((keys) => keys.sort())).toEqual([
      [],
      [],
      ['王五'],
      ['孙七', '赵六'].sort(),
      [],
    ]);
  });

  test('an import after a failed load tells it only what the files gained', async () => {
    failNextListing();
    await store.loadAll().catch(() => undefined);
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[A] = { 张三: entry('changed'), 王五: entry('x') };
      return { success: true };
    });
    await store.importAll();

    expect(added).toEqual([[], ['王五']]);
  });

  test('once read again, what a dictionary held at the failed load is forgotten', async () => {
    failNextListing();
    await store.loadAll().catch(() => undefined);
    await store.loadAll();
    await commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    fake.unreadable.add(A);
    await store.reload(A);
    fake.unreadable.delete(A);
    await store.reload(A);

    expect(added).toEqual([[], [], ['王五'], [], []]);
  });

  test('an import whose re-read fails for one file tells it what that file gained, once it reads', async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[B] = { 李四: entry('Lý Tứ'), 孙七: entry('x') };
      fake.unreadable.add(B);
      return { success: true };
    });
    await store.importAll();
    fake.unreadable.delete(B);
    await store.reload(B);

    expect(added).toEqual([[], ['孙七']]);
  });

  test('a rename that reads the file after such an import tells it what the file gained', async () => {
    fake.deps.importFiles.mockImplementation(async () => {
      fake.files[A] = { 张三: entry('changed'), 王五: entry('x') };
      return { success: true };
    });
    failNextListing();
    await store.importAll();
    await store.rename(A, 'properNouns-A2');

    expect(added).toEqual([[], ['王五']]);
  });

  test('an import over an unread file that could not be re-read tells it of every key there later', async () => {
    fake.unreadable.add(B);
    await store.reload(B);
    fake.deps.importFiles.mockImplementation(async () => {
      fake.unreadable.delete(B);
      fake.files[B] = { 孙七: entry('x') };
      return { success: true };
    });
    failNextListing();
    await store.importAll();
    await store.loadAll();

    expect(added).toEqual([[], [], ['孙七']]);
  });

  test('an import that wrote the files tells it even when memory could not be re-read', async () => {
    fake.deps.load.mockRejectedValue(new Error('disk gone'));
    await store.importAll();
    expect(told).toHaveLength(1);
  });

  test('a cancelled import, and a reload of one dictionary that throws, tell it nothing', async () => {
    fake.deps.importFiles.mockResolvedValue({ success: false, error: 'No file selected' });
    await store.importAll();
    fake.deps.load.mockRejectedValue(new Error('disk gone'));
    await store.reload(A);

    expect(told).toEqual([]);
  });

  test('a full load that throws tells it once: it reads the files itself', async () => {
    fake.deps.load.mockRejectedValue(new Error('disk gone'));
    await expect(store.loadAll()).rejects.toThrow('disk gone');
    expect(added).toEqual([[]]);
  });

  test('the next save waits until the engine has read the files, but the edit itself does not', async () => {
    let finishReading!: () => void;
    stop();
    store.onSaved(() => new Promise<void>((resolve) => (finishReading = resolve)));

    await commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
    fake.deps.save.mockClear();
    const next = commit((d) => planAdd(d, A, '赵六', 'Triệu Lục'));
    await flush();
    expect(fake.deps.save).not.toHaveBeenCalled();

    finishReading();
    await next;
    expect(fake.files[A]).toHaveProperty('赵六');
  });

  test('an engine that fails does not fail the edit or stop the queue', async () => {
    stop();
    store.onSaved(() => Promise.reject(new Error('ipc down')));
    store.onSaved(() => {
      throw new Error('broken');
    });

    expect((await commit((d) => planAdd(d, A, '王五', 'x'))).status).toBe('ok');
    expect((await commit((d) => planAdd(d, A, '赵六', 'y'))).status).toBe('ok');
  });

  test('a listener that left hears nothing', async () => {
    stop();
    await commit((d) => planAdd(d, A, '王五', 'x'));
    expect(told).toEqual([]);
  });

  test('betweenWrites reads no edit that is still saving and then rolls back', async () => {
    let failB!: () => void;
    fake.deps.save.mockImplementation(async (id, data) => {
      if (id === B) {
        await new Promise<void>((resolve) => (failB = resolve));
        return { success: false };
      }
      fake.files[id] = structuredClone(data);
      return { success: true };
    });
    const moving = commit((d) => planMove(d, A, B, ['张三']));
    await flush();
    expect(fake.files[A]).not.toHaveProperty('张三'); // Half of the move is on disk.
    const reading = store.betweenWrites(async () => structuredClone(fake.files));
    await flush();
    failB();

    expect((await moving).status).toBe('saveFailed');
    expect((await reading)[A]).toHaveProperty('张三');
  });
});

test('subscribers hear every change', async () => {
  const listener = vi.fn();
  const unsubscribe = store.subscribe(listener);
  await store.commit((d) => planAdd(d, A, '王五', 'Vương Ngũ'));
  expect(listener).toHaveBeenCalled();

  unsubscribe();
  listener.mockClear();
  await store.reload(A);
  expect(listener).not.toHaveBeenCalled();
});
