/**
 * The commit both moves end in (`commitMove`): a consolidation is a gather of one duplicate
 * group (GLOSSARY.md "Consolidation"), so the two commit points share what happens around the
 * commit. Run for each over the real Dictionary Store (fake dictionary disk) and the real book
 * records (fake `books.json`), with the commit dep swappable to play a refusal or a throw.
 */
import { beforeEach, describe, expect, test, vi, type Mock } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
  type WorkspaceDeps,
} from '../CrossDictionaryWorkspace';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';
import { installFakeAppFile } from '../../../test/fakeAppFile';
import { bookRecordsFile, invalidateBookRecords } from '../../../utils/reader/BookRecordsBackend';
import { makeBookRecord } from '../../../utils/reader/__tests__/bookRecordFixture';
import {
  forgetRecentMoveTargets,
  getRecentMoveTargets,
} from '../../../utils/dictionary/RecentMoveTargets';
import type { BookRecords } from '../../../types/ReaderTypes';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

const ROOT = 'properNouns';
const NOVEL = 'properNouns-f_A';
const TOPIC = 'properNouns-_Topic';

/** One book reading the root and novel A, which loses 张三 to the target: from the novel too,
 * so "keep them" covers it (a loss from the root alone gets no tick). */
const RECORDS: BookRecords = {
  reader: makeBookRecord({
    fingerprint: 'reader',
    title: 'Reader',
    binding: { fictionDictionary: NOVEL },
    dictionarySet: { activeProperNouns: [ROOT], defaultQuickAddDictionary: null },
  }),
};

type Commit = NonNullable<WorkspaceDeps['commit']>;

let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;
let commit: Commit;
let keepReading: Mock;

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Kind {
  name: 'consolidate' | 'gather';
  /** Sets the move up with `TOPIC` as its target and "keep them" on. */
  setUp: () => void;
  run: () => Promise<unknown>;
  status: (outcome: unknown) => string | undefined;
  /** The view's busy flag and whether its commit is offered. */
  busy: () => boolean | undefined;
  offered: () => boolean | undefined;
}

const KINDS: Kind[] = [
  {
    name: 'consolidate',
    setUp: () => workspace.pickTarget(TOPIC),
    run: () => workspace.consolidate(),
    status: (outcome) => (outcome as { result: { status: string } } | null)?.result.status,
    busy: () => workspace.getSnapshot().card?.consolidating,
    offered: () => workspace.getSnapshot().card?.canConsolidate,
  },
  {
    name: 'gather',
    setUp: () => {
      workspace.setMode('basket');
      workspace.setSearchQuery('张三');
      workspace.addCurrentGroup();
      workspace.pickBasketTarget(TOPIC);
      workspace.openConflict('张三');
      workspace.acceptConflict();
    },
    run: () => workspace.gather(),
    status: (outcome) => (outcome as { status: string } | null)?.status,
    busy: () => workspace.getSnapshot().basket.gather?.gathering,
    offered: () => workspace.getSnapshot().basket.gather?.canGather,
  },
];

beforeEach(async () => {
  invalidateBookRecords();
  (window as unknown as { electronAPI: unknown }).electronAPI = {};
  installFakeAppFile({ load: 'loadBookRecords', save: 'saveBookRecords' }, RECORDS);
  forgetRecentMoveTargets();

  const fake = fakeDictionaryDisk({
    characters: {},
    phrases: {},
    [ROOT]: { 张三: entry('Trương Tam') },
    [NOVEL]: { 张三: entry('Trương Ba') },
    [TOPIC]: { 李四: entry('Lý Tứ') },
    patterns: {},
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();

  commit = (plan) => store.commit(plan);
  keepReading = vi.fn().mockResolvedValue(undefined);
  workspace = createCrossDictionaryWorkspace({
    dictionaries: store,
    commit: (plan, effects) => commit(plan, effects),
    books: bookRecordsFile,
    keepReading,
  });
  workspace.attach();
  await settle();
  workspace.open();
  workspace.setFilter('all');
});

describe.each(KINDS)('$name', (kind) => {
  test('a landed commit remembers its target as a recent move target and keeps the books reading it', async () => {
    kind.setUp();

    const outcome = await kind.run();

    expect(kind.status(outcome)).toBe('ok');
    expect(getRecentMoveTargets()).toEqual([TOPIC]);
    expect(keepReading).toHaveBeenCalledTimes(1);
    expect(keepReading).toHaveBeenCalledWith(TOPIC, ['reader']);
  });

  test('a refused commit remembers no target and gives no book the target', async () => {
    kind.setUp();
    commit = async () => ({ status: 'refused', changedKeys: ['张三'] });

    const outcome = await kind.run();

    expect(kind.status(outcome)).toBe('refused');
    expect(getRecentMoveTargets()).toEqual([]);
    expect(keepReading).not.toHaveBeenCalled();
  });

  test('a commit that throws is rethrown, and leaves the commit offered again', async () => {
    kind.setUp();
    commit = () => Promise.reject(new Error('disk gone'));

    await expect(kind.run()).rejects.toThrow('disk gone');

    expect(kind.busy()).toBe(false);
    expect(kind.offered()).toBe(true);
    expect(getRecentMoveTargets()).toEqual([]);
    expect(keepReading).not.toHaveBeenCalled();
  });
});
