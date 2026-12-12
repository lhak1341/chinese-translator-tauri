/**
 * The impact line and "keep them" at both commit points (GLOSSARY.md "Reach"): which books a
 * Consolidation or a Gather takes entries from or gives them to, and the tick that keeps the
 * losing books reading the target. Run without React over the real Dictionary Store (fake
 * dictionary disk), the real Book Binding Store (fake config disk) and the real book records
 * (fake `books.json`).
 */
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { createBookBindingStore, type BookBindingStore } from '../../BookBindingStore';
import { invert, type DictionaryEdit } from '../../../utils/dictionary/DictionaryEdit';
import type { HistoryEffects } from '../useDictionaryHistory';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';
import { installFakeAppFile } from '../../../test/fakeAppFile';
import {
  addToDictionarySets,
  bookRecordsFile,
  invalidateBookRecords,
  loadBookRecords,
  setBookBinding,
  setBookDictionarySet,
} from '../../../utils/reader/BookRecordsBackend';
import { makeBookRecord } from '../../../utils/reader/__tests__/bookRecordFixture';
import type { BookRecords } from '../../../types/ReaderTypes';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

const ROOT = 'properNouns';
const NOVEL_A = 'properNouns-f_A';
const NOVEL_B = 'properNouns-f_B';
const TOPIC = 'properNouns-_Topic';

const onlyRoot = { activeProperNouns: [ROOT], defaultQuickAddDictionary: null };
/** Open reads novel A; Closed reads novel B; Fresh was never opened. All read the root. */
const RECORDS: BookRecords = {
  open: makeBookRecord({
    fingerprint: 'open',
    title: 'Open',
    binding: { fictionDictionary: NOVEL_A },
    dictionarySet: onlyRoot,
  }),
  closed: makeBookRecord({
    fingerprint: 'closed',
    title: 'Closed',
    binding: { fictionDictionary: NOVEL_B },
    dictionarySet: onlyRoot,
  }),
  fresh: makeBookRecord({ fingerprint: 'fresh', title: 'Fresh' }),
};
const OPEN_BOOK = { fingerprint: 'open', fileName: 'open.txt', title: 'Open' };

let fake: ReturnType<typeof fakeDictionaryDisk>;
let books: ReturnType<typeof installFakeAppFile<BookRecords>>;
let configDisk: ReturnType<typeof installFakeConfigDisk>;
let store: DictionaryStore;
let binding: BookBindingStore;
let workspace: CrossDictionaryWorkspace;
let reinitializeEngine: Mock;
let notify: Mock<(message: string) => void>;
let history: { edit: DictionaryEdit; effects?: HistoryEffects }[];

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const card = () => {
  const current = workspace.getSnapshot().card;
  if (!current) throw new Error('no card');
  return current;
};
const gatherView = () => {
  const view = workspace.getSnapshot().basket.gather;
  if (!view) throw new Error('no target');
  return view;
};
const losing = (impact: { losing: readonly { title: string; entries: number }[] }) =>
  impact.losing.map((book) => `${book.title}:${book.entries}`);
const setOf = (fingerprint: string) =>
  books.disk.data[fingerprint].dictionarySet?.activeProperNouns ?? null;
const undo = async () => {
  const at = history[history.length - 1];
  await store.commit(
    () => invert(at.edit),
    () => at.effects?.undone()
  );
};

beforeEach(async () => {
  invalidateBookRecords();
  (window as unknown as { electronAPI: unknown }).electronAPI = {};
  books = installFakeAppFile({ load: 'loadBookRecords', save: 'saveBookRecords' }, RECORDS);
  configDisk = installFakeConfigDisk({ activeProperNouns: [ROOT, NOVEL_A] });

  fake = fakeDictionaryDisk({
    characters: {},
    phrases: {},
    [ROOT]: { 张三: entry('Trương Tam'), 王五: entry('Vương Ngũ') },
    [NOVEL_A]: { 张三: entry('Trương Ba') },
    [NOVEL_B]: {},
    [TOPIC]: { 李四: entry('Lý Tứ') },
    'patterns-_Topic': {},
    patterns: {},
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();

  reinitializeEngine = vi.fn().mockResolvedValue({ ok: true });
  binding = createBookBindingStore({
    listDictionaryIds: async () => Object.keys(fake.files),
    readBookAnswers: async (fingerprint) => (await loadBookRecords()).records[fingerprint] ?? null,
    setBookBinding,
    setBookDictionarySet,
    carryDictionaryId: vi.fn(),
    addToDictionarySets,
    createDictionaryFiles: vi.fn(),
    renameDictionary: vi.fn(),
    reinitializeEngine,
    getDictionaries: () => store.getSnapshot().dictionaries,
    onRename: store.onRename,
  });

  history = [];
  notify = vi.fn<(message: string) => void>();
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan, effects) =>
      store.commit(plan, (edit) => {
        history.push({ edit, effects });
      }),
    books: bookRecordsFile,
    keepReading: binding.keepReading,
    notify,
  });
  workspace.attach();
  await settle();
  workspace.open();
  workspace.setFilter('all');
});

afterEach(() => {
  binding.announceClosedBook();
});

describe('the impact line on the Worklist card', () => {
  test('names the books that lose the entry, a never-opened one included; "keep them" covers only the book that read it outside the root', () => {
    workspace.pickTarget(TOPIC);

    const { impact } = card();
    expect(losing(impact)).toEqual(['Closed:1', 'Fresh:1', 'Open:1']);
    expect(impact.line).toBe('3 books lose 1 entry');
    // Closed and Fresh read 张三 only in the root, which every book reads: keeping them would
    // hand the target to the whole library. Open read it in novel A too.
    expect(impact.keep).toEqual({
      dictionaryId: TOPIC,
      on: true,
      fingerprints: ['open'],
      otherEntries: 1,
    });
  });

  test('a fiction target gets no tick, and its line says the other books lose the entry', () => {
    workspace.pickTarget(NOVEL_A);

    const { impact } = card();
    expect(losing(impact)).toEqual(['Closed:1', 'Fresh:1']);
    expect(impact.keep).toBeNull();
    expect(impact.fictionTarget).toBe(true);
  });

  test('shows nothing when no book changes', () => {
    // Every book reads the root, which already holds the entry.
    workspace.pickTarget(ROOT);

    expect(card().impact.line).toBeNull();
    expect(card().impact.keep).toBeNull();
  });
});

describe('the impact line at Gather', () => {
  test('is computed over the basket, against every copy the family holds', () => {
    workspace.setMode('basket');
    workspace.setSearchQuery('张三');
    // Only novel A's copy: the root's stays, so only the books reading A's lose it.
    workspace.addCopy({ dictionaryId: NOVEL_A, key: '张三' });
    workspace.pickBasketTarget(TOPIC);

    const { impact } = gatherView();
    expect(losing(impact)).toEqual([]);
    expect(impact.line).toBeNull();

    workspace.addCopy({ dictionaryId: ROOT, key: '张三' });
    workspace.openConflict('张三');
    workspace.acceptConflict();
    expect(gatherView().impact.line).toBe('3 books lose 1 entry');
    expect(gatherView().impact.keep?.on).toBe(true);
  });
});

describe('a consolidation is a gather of one duplicate group (GLOSSARY.md "Consolidation")', () => {
  // The same copies into the same target give the Worklist card and Gather the same impact.
  test.each([
    { name: 'every copy into a new home', target: TOPIC, unticked: [], basket: [ROOT, NOVEL_A] },
    { name: 'one copy left behind', target: TOPIC, unticked: [NOVEL_A], basket: [ROOT] },
    { name: 'into a dictionary already holding it', target: NOVEL_A, unticked: [], basket: [ROOT] },
  ])('$name', ({ target, unticked, basket }) => {
    workspace.pickTarget(target);
    for (const id of unticked) workspace.toggleInclude(id);
    const consolidation = card().impact;

    workspace.setMode('basket');
    workspace.setSearchQuery('张三');
    for (const id of basket) workspace.addCopy({ dictionaryId: id, key: '张三' });
    workspace.pickBasketTarget(target);
    if (gatherView().open > 0) {
      workspace.openConflict('张三');
      workspace.acceptConflict();
    }
    expect(gatherView().open).toBe(0);
    expect(losing(consolidation).length + consolidation.gaining.length).toBeGreaterThan(0);

    expect(gatherView().impact).toEqual(consolidation);
  });
});

describe('a move out of a root dictionary', () => {
  test('offers no tick when every losing book read the entries only in the root', () => {
    workspace.setMode('basket');
    workspace.setSearchQuery('王五');
    workspace.addCopy({ dictionaryId: ROOT, key: '王五' });
    workspace.pickBasketTarget(TOPIC);

    const { impact } = gatherView();
    expect(impact.line).toBe('3 books lose 1 entry');
    expect(impact.keep).toBeNull();
  });

  test('gives no book the target when the gather lands', async () => {
    workspace.setMode('basket');
    workspace.setSearchQuery('王五');
    workspace.addCopy({ dictionaryId: ROOT, key: '王五' });
    workspace.pickBasketTarget(TOPIC);

    const outcome = await workspace.gather();
    await settle();

    expect(outcome?.result.status).toBe('ok');
    expect(outcome?.keep).toBeNull();
    expect(setOf('closed')).toEqual([ROOT]);
    expect(setOf('fresh')).toBeNull();
  });
});

describe('"keep them", applied when the commit lands', () => {
  test('the open book activates the target (engine rebuilt) and saves its set; closed books get it in their records', async () => {
    binding.announceOpenBook(OPEN_BOOK, { fictionDictionary: NOVEL_A }, onlyRoot);
    await settle();
    reinitializeEngine.mockClear();
    workspace.pickTarget(TOPIC);

    const outcome = await workspace.consolidate();
    await settle();

    expect(outcome?.result.status).toBe('ok');
    expect(outcome?.keep).toEqual({ dictionaryId: TOPIC, books: 1, error: null });
    expect(configDisk.disk.raw.activeProperNouns).toEqual([ROOT, TOPIC, NOVEL_A]);
    expect(reinitializeEngine).toHaveBeenCalledTimes(1);
    expect(setOf('open')).toEqual([ROOT, TOPIC]);
    expect(setOf('closed')).toEqual([ROOT]);
    expect(setOf('fresh')).toBeNull();
  });

  test('with no book open the config list is left alone', async () => {
    workspace.pickTarget(TOPIC);
    configDisk.saveConfiguration.mockClear();

    await workspace.consolidate();
    await settle();

    expect(configDisk.saveConfiguration).not.toHaveBeenCalled();
    expect(reinitializeEngine).not.toHaveBeenCalled();
    expect(setOf('open')).toEqual([ROOT, TOPIC]);
    expect(setOf('fresh')).toBeNull();
  });

  test('unticked, no book is given the target', async () => {
    workspace.pickTarget(TOPIC);
    workspace.setCardKeepReading(false);
    expect(card().impact.keep?.on).toBe(false);

    const outcome = await workspace.consolidate();
    await settle();

    expect(outcome?.keep).toBeNull();
    expect(setOf('open')).toEqual([ROOT]);
    expect(setOf('fresh')).toBeNull();
  });

  test("a fiction target changes no book's set", async () => {
    workspace.pickTarget(NOVEL_A);

    const outcome = await workspace.consolidate();
    await settle();

    expect(outcome?.keep).toBeNull();
    expect(setOf('closed')).toEqual([ROOT]);
    expect(setOf('fresh')).toBeNull();
  });

  test('undo takes back the entries only, and says the books still read the target', async () => {
    workspace.pickTarget(TOPIC);
    await workspace.consolidate();
    await settle();

    await undo();

    expect(store.getSnapshot().dictionaries[ROOT]['张三']).toEqual(entry('Trương Tam'));
    expect(store.getSnapshot().dictionaries[TOPIC]['张三']).toBeUndefined();
    expect(setOf('open')).toEqual([ROOT, TOPIC]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatch(/^Consolidation undone: 1 book still reads /);
  });

  test('a Gather applies it too, and its tick is back on for a new target', async () => {
    workspace.setMode('basket');
    workspace.setSearchQuery('张三');
    workspace.addCurrentGroup();
    workspace.pickBasketTarget(TOPIC);
    workspace.openConflict('张三');
    workspace.acceptConflict();
    workspace.setGatherKeepReading(false);
    expect(gatherView().impact.keep?.on).toBe(false);
    workspace.pickBasketTarget(NOVEL_B);
    workspace.pickBasketTarget(TOPIC);
    workspace.openConflict('张三');
    workspace.acceptConflict();
    expect(gatherView().impact.keep?.on).toBe(true);

    const outcome = await workspace.gather();
    await settle();

    expect(outcome?.result.status).toBe('ok');
    expect(outcome?.keep).toEqual({ dictionaryId: TOPIC, books: 1, error: null });
    expect(setOf('open')).toEqual([ROOT, TOPIC]);
    expect(setOf('closed')).toEqual([ROOT]);

    await undo();
    expect(notify.mock.calls[0][0]).toMatch(/^Gather undone: 1 book still reads /);
  });

  test('a failed write is reported with the commit, which stands', async () => {
    workspace.pickTarget(TOPIC);
    books.save.mockRejectedValueOnce(new Error('disk full'));

    const outcome = await workspace.consolidate();

    expect(outcome?.result.status).toBe('ok');
    expect(outcome?.keep?.error).toMatch(/disk full/);
    expect(store.getSnapshot().dictionaries[TOPIC]['张三']).toBeDefined();
  });
});
