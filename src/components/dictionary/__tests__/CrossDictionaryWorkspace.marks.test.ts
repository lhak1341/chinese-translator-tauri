/**
 * Intentional marks on the Worklist (GLOSSARY.md "Intentional duplicate"), run without React
 * over the real Dictionary Store on the fake dictionary disk, and the real marks App File on a
 * fake `intentional-duplicates.json`. Undo is a stand-in for the history's protocol: the
 * inverse of the last recorded edit, then that entry's `undone` effect, inside the commit.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import type { HistoryEffects } from '../useDictionaryHistory';
import {
  invert,
  planAdd,
  planDelete,
  planUpdate,
  type DictionaryEdit,
} from '../../../utils/dictionary/DictionaryEdit';
import {
  intentionalMarksFile,
  invalidateIntentionalMarks,
  markIntentional,
  renameMarkedDictionary,
  unmarkIntentional,
} from '../../../utils/dictionary/IntentionalMarksBackend';
import { installFakeAppFile } from '../../../test/fakeAppFile';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

const ROOT = 'properNouns';
const THEME = 'properNouns-_Theme';
const NOVEL = 'properNouns-f_A';
const OTHER = 'properNouns-_Other';

const initial = () => ({
  phrases: {},
  [ROOT]: { 张三: entry('Trương Tam'), 李四: entry('Lý Tứ') },
  [THEME]: { 张三: entry('Trương Ba'), 李四: entry('Lý Tư') },
  [NOVEL]: { 张三: entry('Trương Tam') },
  [OTHER]: {},
});

let fake: ReturnType<typeof fakeDictionaryDisk>;
let marksDisk: ReturnType<typeof installFakeAppFile<unknown>>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
let history: { edit: DictionaryEdit; effects?: HistoryEffects }[];

const sources = () => workspace.getSnapshot().queue.map((group) => group.source);
const current = () => workspace.getSnapshot().current?.source ?? null;
const storedMarks = () => (marksDisk.disk.data as { marks?: unknown }).marks;
const undo = () => {
  const last = history[history.length - 1];
  return store.commit(
    () => invert(last.edit),
    () => last.effects?.undone()
  );
};
/** Lets a fire-and-forget marks write (an undo's effect) land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup(marks: unknown = {}): Promise<void> {
  marksDisk = installFakeAppFile<unknown>(
    { load: 'loadIntentionalMarks', save: 'saveIntentionalMarks' },
    marks
  );
  fake = fakeDictionaryDisk(initial());
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  history = [];
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan, effects) => store.commit(plan, (edit) => history.push({ edit, effects })),
    marks: {
      file: intentionalMarksFile,
      mark: markIntentional,
      unmark: unmarkIntentional,
    },
  });
  workspace.attach();
  workspace.open();
  await settle();
}

beforeEach(() => invalidateIntentionalMarks());
afterEach(() => workspace.detach());

describe('I', () => {
  beforeEach(() => setup());

  test('marks the card group: it leaves every queue filter and shows only under Intentional', async () => {
    expect(sources()).toEqual(['张三', '李四']);
    expect(await workspace.toggleIntentional()).toEqual({ marked: true });
    expect(sources()).toEqual(['李四']);
    expect(current()).toBe('李四');
    expect(workspace.getSnapshot().counts).toMatchObject({ differs: 1, all: 1, intentional: 1 });
    workspace.setFilter('intentional');
    expect(sources()).toEqual(['张三']);
    expect(storedMarks()).toEqual([
      { family: 'lexical', source: '张三', dictionaryIds: [THEME, NOVEL, ROOT].sort() },
    ]);
  });

  test('under Intentional, unmarks it and the group comes back', async () => {
    await workspace.toggleIntentional();
    workspace.setFilter('intentional');
    expect(await workspace.toggleIntentional()).toEqual({ marked: false });
    expect(sources()).toEqual([]);
    workspace.setFilter('differs');
    expect(sources()).toEqual(['张三', '李四']);
    expect(storedMarks()).toEqual([]);
  });

  test('stays outside undo: undoing the edit before it leaves the mark', async () => {
    await store.commit(
      (d) => planUpdate(d, ROOT, '李四', '李四', 'Lý Tứ (sửa)'),
      (edit) => history.push({ edit })
    );
    await workspace.toggleIntentional();
    await undo();
    await settle();
    expect(workspace.getSnapshot().counts.intentional).toBe(1);
  });

  test('refuses while the marks file is unreadable, and saves nothing', async () => {
    workspace.detach();
    invalidateIntentionalMarks();
    marksDisk = installFakeAppFile<unknown>(
      { load: 'loadIntentionalMarks', save: 'saveIntentionalMarks' },
      {}
    );
    marksDisk.load.mockResolvedValue({ success: false, data: undefined });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    workspace.attach();
    await settle();
    await expect(workspace.toggleIntentional()).rejects.toThrow(/not saving over it/);
    expect(marksDisk.save).not.toHaveBeenCalled();
    expect(sources()).toEqual(['张三', '李四']);
  });
});

describe('a mark on disk', () => {
  test('is read when the workspace attaches', async () => {
    await setup({
      marks: [{ family: 'lexical', source: '李四', dictionaryIds: [ROOT, THEME] }],
    });
    expect(sources()).toEqual(['张三']);
  });
});

describe('what keeps a mark and what lapses it', () => {
  beforeEach(async () => {
    await setup();
    await workspace.toggleIntentional();
    expect(sources()).toEqual(['李四']);
  });

  test("editing a copy's translation or metadata keeps it", async () => {
    await store.commit((d) =>
      planUpdate(d, THEME, '张三', '张三', 'Trương Ba Phong', {
        allowAsPatternVariable: false,
        semanticType: 'character',
      })
    );
    expect(sources()).toEqual(['李四']);
  });

  test('a copy added lapses it, and the group comes back', async () => {
    await store.commit((d) => planAdd(d, OTHER, '张三', 'Trương Tam'));
    expect(sources()).toEqual(['张三', '李四']);
  });

  test('a copy deleted lapses it', async () => {
    await store.commit((d) => planDelete(d, [{ dictionaryId: NOVEL, key: '张三' }]));
    expect(sources()).toEqual(['张三', '李四']);
  });

  test('a dictionary rename carries it', async () => {
    const RENAMED = 'properNouns-_Renamed';
    await renameMarkedDictionary(THEME, RENAMED);
    fake.files[RENAMED] = fake.files[THEME];
    delete fake.files[THEME];
    await store.rename([[THEME, RENAMED]]);
    expect(workspace.getSnapshot().current?.copies.map((c) => c.dictionaryId)).toContain(RENAMED);
    expect(sources()).toEqual(['李四']);
  });
});

describe('a partial consolidation', () => {
  beforeEach(() => setup());

  test('marks the survivor plus the copies left out, and its undo removes that mark', async () => {
    // 张三: keep in the generic copy, leave the novel's copy where it is.
    workspace.toggleInclude(NOVEL);
    const outcome = await workspace.consolidate();
    expect(outcome).toMatchObject({ left: 1, marked: true, markError: null });
    expect(storedMarks()).toEqual([
      { family: 'lexical', source: '张三', dictionaryIds: [THEME, NOVEL].sort() },
    ]);
    expect(sources()).toEqual(['李四']);

    await undo();
    await settle();
    expect(storedMarks()).toEqual([]);
    expect(sources()).toEqual(['张三', '李四']);
    const restored = workspace.getSnapshot().queue.find((group) => group.source === '张三');
    expect(restored?.copies).toHaveLength(3);
  });

  test('on a group already marked, its undo brings back the mark the group had', async () => {
    await workspace.toggleIntentional();
    workspace.setFilter('intentional');
    expect(current()).toBe('张三');
    workspace.toggleInclude(NOVEL);
    await workspace.consolidate();
    expect(storedMarks()).toEqual([
      { family: 'lexical', source: '张三', dictionaryIds: [THEME, NOVEL].sort() },
    ]);

    await undo();
    await settle();
    expect(storedMarks()).toEqual([
      { family: 'lexical', source: '张三', dictionaryIds: [THEME, NOVEL, ROOT].sort() },
    ]);
    expect(sources()).toEqual(['张三']);
  });

  test('I does nothing while a consolidation is in flight', async () => {
    const pending = workspace.consolidate();
    expect(await workspace.toggleIntentional()).toBeNull();
    await pending;
    expect(storedMarks()).toBeUndefined();
  });

  test('a full consolidation marks nothing', async () => {
    const outcome = await workspace.consolidate();
    expect(outcome).toMatchObject({ left: 0, marked: false });
    expect(storedMarks()).toBeUndefined();
    expect(history[0].effects).toBeUndefined();
  });
});
