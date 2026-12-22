/**
 * Gathering into a dictionary the picker creates (GLOSSARY.md "Gather"): the target stays
 * pending until Gather, which creates it through the injected create (the Book Binding
 * Store's, inactive) and moves the basket once the Dictionary Store holds it. Run without
 * React over the real Dictionary Store and the fake dictionary disk.
 */
import { beforeEach, describe, expect, test, vi, type Mock } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { invert, type DictionaryEdit } from '../../../utils/dictionary/DictionaryEdit';
import type { HistoryEffects } from '../useDictionaryHistory';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string, extra: Record<string, unknown> = {}) => ({
  translation,
  allowAsPatternVariable: false,
  ...extra,
});

const ROOT = 'properNouns';
const NOVEL = 'properNouns-f_A';
const NEW_GENERIC = 'properNouns-_Topic';
const NEW_GENERIC_PATTERNS = 'patterns-_Topic';
const NEW_CUSTOM = 'properNouns-Topic';

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
let history: { edit: DictionaryEdit; effects?: HistoryEffects }[];
let cursor: number;
type CreateOutcome = { success: boolean; error?: string };
type Create = (properNounsId: string) => Promise<CreateOutcome>;
let createDictionary: Mock<Create>;
let notify: Mock<(message: string) => void>;

const dicts = () => store.getSnapshot().dictionaries;
const gatherView = () => {
  const view = workspace.getSnapshot().basket.gather;
  if (!view) throw new Error('no target');
  return view;
};
const undo = async () => {
  const at = history[cursor];
  const result = await store.commit(
    () => invert(at.edit),
    () => at.effects?.undone()
  );
  cursor--;
  return result;
};
const redo = async () => {
  const at = history[cursor + 1];
  const result = await store.commit(
    () => at.edit,
    () => at.effects?.redone()
  );
  cursor++;
  return result;
};

/** What the Book Binding Store's create does to the dictionaries: Rust writes the file (the
 * pair, for a generic one) and each half is loaded, which lists it. */
function creating(outcome: CreateOutcome = { success: true }): Mock<Create> {
  return vi.fn<Create>(async (properNounsId) => {
    if (!outcome.success) return outcome;
    const halves = properNounsId.startsWith('properNouns-_')
      ? [properNounsId, 'patterns-' + properNounsId.slice('properNouns-'.length)]
      : [properNounsId];
    for (const id of halves) {
      fake.files[id] = {};
      await store.reload(id);
    }
    return outcome;
  });
}

function setup(create = creating()) {
  createDictionary = create;
  notify = vi.fn<(message: string) => void>();
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan, effects) =>
      store.commit(plan, (edit) => {
        history.push({ edit, effects });
        cursor = history.length - 1;
      }),
    createDictionary,
    notify,
  });
  workspace.attach();
  // What config holds: the new dictionary is created inactive.
  workspace.setActiveProperNouns(['properNouns', 'properNouns-f_A']);
  workspace.open();
  workspace.setMode('basket');
}

beforeEach(async () => {
  fake = fakeDictionaryDisk({
    characters: {},
    phrases: {},
    [ROOT]: { 李四: entry('Lý Tứ') },
    [NOVEL]: { 王五: entry('Vương Ngũ') },
    patterns: { X的Y: entry('Y của X') },
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  history = [];
  cursor = -1;
  setup();
});

function fillBasket(): void {
  workspace.setSearchQuery('李四');
  workspace.addCurrentGroup();
  workspace.setSearchQuery('王五');
  workspace.addCurrentGroup();
}

describe('a pending target', () => {
  test('picking one writes nothing, and shows the basket landing in an empty dictionary', () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    expect(workspace.getSnapshot().basket.targetId).toBe(NEW_GENERIC);
    expect(gatherView().pending).toBe(true);
    expect(gatherView().incoming.map((item) => item.ref.key)).toEqual(['李四', '王五']);
    expect(gatherView().canGather).toBe(true);
    expect(createDictionary).not.toHaveBeenCalled();
    expect(fake.files[NEW_GENERIC]).toBeUndefined();
    expect(dicts()[NEW_GENERIC]).toBeUndefined();
  });

  test('leaving the workspace with one creates nothing', () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);
    workspace.leave();
    workspace.open();
    workspace.leave();

    expect(createDictionary).not.toHaveBeenCalled();
    expect(Object.keys(fake.files)).not.toContain(NEW_GENERIC);
  });

  test('picking an existing dictionary after it drops the pending one', async () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);
    workspace.pickBasketTarget(NOVEL);
    expect(workspace.getSnapshot().basket.gather?.pending).toBe(false);

    await workspace.gather();
    expect(createDictionary).not.toHaveBeenCalled();
    expect(dicts()[NOVEL]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
  });
});

describe('Gather into a pending target', () => {
  test('creates the dictionary first, then moves the basket into it as one edit', async () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    const outcome = await workspace.gather();

    expect(outcome?.result.status).toBe('ok');
    expect(createDictionary).toHaveBeenCalledTimes(1);
    expect(createDictionary).toHaveBeenCalledWith(NEW_GENERIC);
    expect(fake.files[NEW_GENERIC]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
    expect(dicts()[ROOT].李四).toBeUndefined();
    expect(dicts()[NOVEL].王五).toBeUndefined();
    // "Create generic" made both halves of the pair.
    expect(dicts()[NEW_GENERIC_PATTERNS]).toEqual({});
    expect(history).toHaveLength(1);
    expect(workspace.getSnapshot().basket.entries).toEqual([]);
    expect(gatherView().pending).toBe(false);
  });

  test('a pattern gather into a new generic dictionary creates the pair and fills its patterns half', async () => {
    workspace.setFamily('patterns');
    workspace.setSearchQuery('X的Y');
    workspace.addCurrentGroup();
    workspace.pickNewBasketTarget(NEW_GENERIC);
    expect(workspace.getSnapshot().basket.targetId).toBe(NEW_GENERIC_PATTERNS);

    const outcome = await workspace.gather();

    expect(outcome?.result.status).toBe('ok');
    expect(createDictionary).toHaveBeenCalledWith(NEW_GENERIC);
    expect(dicts()[NEW_GENERIC_PATTERNS]).toEqual({ X的Y: entry('Y của X') });
    expect(dicts()[NEW_GENERIC]).toEqual({});
    expect(dicts().patterns.X的Y).toBeUndefined();
  });

  test('the pattern family offers no custom dictionary: picking one does nothing', () => {
    workspace.setFamily('patterns');
    workspace.pickNewBasketTarget(NEW_CUSTOM);
    expect(workspace.getSnapshot().basket.targetId).toBeNull();
  });

  test('a custom dictionary is created as one file', async () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_CUSTOM);
    await workspace.gather();

    expect(createDictionary).toHaveBeenCalledWith(NEW_CUSTOM);
    expect(dicts()[NEW_CUSTOM]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
  });

  test('a failed create moves nothing and says why', async () => {
    setup(creating({ success: false, error: 'Dictionary already exists' }));
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('Dictionary already exists'),
    });
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    expect(dicts()[NOVEL].王五).toEqual(entry('Vương Ngũ'));
    expect(history).toHaveLength(0);
    // The basket and the pending target stay, so the user can try again or pick another.
    expect(workspace.getSnapshot().basket.entries).toHaveLength(2);
    expect(gatherView().pending).toBe(true);
    expect(gatherView().gathering).toBe(false);
  });

  test('a create that throws moves nothing and says why', async () => {
    setup(
      vi.fn<Create>(async () => {
        throw new Error('disk full');
      })
    );
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('disk full'),
    });
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    expect(gatherView().gathering).toBe(false);
  });

  test("a family switch during the create commits neither family's basket", async () => {
    const created = creating();
    setup(
      vi.fn<Create>(async (id) => {
        workspace.setFamily('patterns');
        return created(id);
      })
    );
    // The other family has a basket and a target of its own.
    workspace.setFamily('patterns');
    workspace.setSearchQuery('X的Y');
    workspace.addCurrentGroup();
    fake.files['patterns-_Other'] = {};
    await store.reload('patterns-_Other');
    workspace.pickBasketTarget('patterns-_Other');
    workspace.setFamily('lexical');
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('changed'),
    });
    expect(history).toHaveLength(0);
    expect(dicts()['patterns-_Other']).toEqual({});
    expect(dicts().patterns.X的Y).toEqual(entry('Y của X'));
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    // The dictionary itself was created, and is no longer pending: Gather again moves.
    expect(dicts()[NEW_GENERIC]).toEqual({});
    workspace.setFamily('lexical');
    expect(gatherView().pending).toBe(false);
    expect((await workspace.gather())?.result.status).toBe('ok');
    expect(dicts()[NEW_GENERIC]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
  });

  test('an entry added to the basket during the create is not moved unseen', async () => {
    const created = creating();
    setup(
      vi.fn<Create>(async (id) => {
        workspace.setSearchQuery('赵六');
        workspace.addCurrentGroup();
        return created(id);
      })
    );
    fake.files[ROOT] = { ...fake.files[ROOT], 赵六: entry('Triệu Lục') };
    await store.reload(ROOT);
    fillBasket();
    workspace.pickNewBasketTarget(NEW_CUSTOM);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('changed'),
    });
    expect(history).toHaveLength(0);
    expect(dicts()[ROOT].赵六).toEqual(entry('Triệu Lục'));
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
  });

  test.each([
    [
      'an entry edited during the create',
      async () => {
        fake.files[ROOT] = { 李四: entry('Edited') };
        await store.reload(ROOT);
      },
    ],
    [
      'a survivor edited during the create',
      async () => workspace.editSurvivor({ translation: 'Edited' }),
    ],
  ])('%s is not moved unseen', async (_, change) => {
    const created = creating();
    setup(
      vi.fn<Create>(async (id) => {
        await change();
        return created(id);
      })
    );
    fake.files[NOVEL] = { 李四: entry('Lý Tư') };
    await store.reload(NOVEL);
    workspace.setSearchQuery('李四');
    workspace.addCurrentGroup();
    workspace.pickNewBasketTarget(NEW_CUSTOM);
    workspace.openConflict('李四');
    workspace.pickSurvivor(ROOT);
    expect(gatherView().canGather).toBe(true);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('changed'),
    });
    expect(history).toHaveLength(0);
    expect(dicts()[NEW_CUSTOM]).toEqual({});
    expect(dicts()[NOVEL].李四).toEqual(entry('Lý Tư'));
  });

  test('a create the Dictionary Store never loads moves nothing', async () => {
    setup(vi.fn<Create>(async () => ({ success: true })));
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);

    const outcome = await workspace.gather();

    expect(outcome?.result).toEqual({
      status: 'invalid',
      reason: expect.stringContaining('created but could not be loaded'),
    });
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    expect(history).toHaveLength(0);
  });
});

describe('undo and redo', () => {
  test('undo returns the entries and leaves the new dictionary, empty, and says so; redo moves them back', async () => {
    fillBasket();
    workspace.pickNewBasketTarget(NEW_GENERIC);
    await workspace.gather();
    notify.mockClear();

    expect((await undo()).status).toBe('ok');
    expect(dicts()[ROOT].李四).toEqual(entry('Lý Tứ'));
    expect(dicts()[NOVEL].王五).toEqual(entry('Vương Ngũ'));
    expect(dicts()[NEW_GENERIC]).toEqual({});
    expect(fake.files[NEW_GENERIC]).toEqual({});
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatch(/stays.*empty.*inactive/);

    expect((await redo()).status).toBe('ok');
    expect(dicts()[NEW_GENERIC]).toEqual({ 李四: entry('Lý Tứ'), 王五: entry('Vương Ngũ') });
    expect(dicts()[ROOT].李四).toBeUndefined();
    expect(createDictionary).toHaveBeenCalledTimes(1);
  });

  test('a gather into an existing dictionary records no such note', async () => {
    fillBasket();
    workspace.pickBasketTarget(NOVEL);
    await workspace.gather();
    await undo();
    expect(notify).not.toHaveBeenCalled();
  });
});
