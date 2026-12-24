/**
 * The commit point (GLOSSARY.md "Commit point") on plain values: a family index, book records
 * and a commit that says what it is told. What a move would do to the books, what waits for a
 * landed commit, and when two previews make the same edit. The Worklist and the Basket driving
 * it, over the real stores, are in `CrossDictionaryWorkspace.*.test.ts`.
 */
import { beforeEach, describe, expect, test, vi, type Mock } from 'vitest';
import {
  createCommitPoint,
  sameMove,
  type CommitPointDeps,
  type MovePreview,
  type MoveRequest,
} from '../CommitPoint';
import type { HistoryEffects } from '../useDictionaryHistory';
import {
  isInvalidPlan,
  type EntryRef,
  type GatherResolution,
} from '../../../utils/dictionary/DictionaryEdit';
import { buildFamilyIndex } from '../../../utils/dictionary/FamilyIndex';
import {
  forgetRecentMoveTargets,
  getRecentMoveTargets,
} from '../../../utils/dictionary/RecentMoveTargets';
import { makeBookRecord } from '../../../utils/reader/records/__tests__/bookRecordFixture';
import type { BookRecords } from '../../../types/ReaderTypes';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

const ROOT = 'properNouns';
const NOVEL_A = 'properNouns-f_A';
const NOVEL_B = 'properNouns-f_B';
const TOPIC = 'properNouns-_Topic';
const NEW = 'properNouns-_New';

const DICTIONARIES = {
  phrases: {},
  [ROOT]: { 张三: entry('Trương Tam'), 王五: entry('Vương Ngũ') },
  [NOVEL_A]: { 张三: entry('Trương Ba') },
  [NOVEL_B]: {},
  [TOPIC]: { 李四: entry('Lý Tứ') },
};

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

const at = (dictionaryId: string, key: string): EntryRef => ({ dictionaryId, key });
const BOTH = [at(ROOT, '张三'), at(NOVEL_A, '张三')];
const writing = (translation: string): Record<string, GatherResolution> => ({
  张三: { kind: 'write', translation, metadata: { allowAsPatternVariable: false } },
});
const indexOf = (dictionaries: Parameters<typeof buildFamilyIndex>[0]) =>
  buildFamilyIndex(dictionaries, 'lexical', () => true);

let commit: Mock<NonNullable<CommitPointDeps['commit']>>;
let keepReading: Mock<NonNullable<CommitPointDeps['keepReading']>>;
let notify: Mock<(message: string) => void>;
let deps: CommitPointDeps;

/** 张三, from the root and novel A, into the topic dictionary. */
const preview = (request: Partial<MoveRequest> = {}): MovePreview =>
  createCommitPoint(deps).preview({
    index: indexOf(DICTIONARIES),
    moved: BOTH,
    targetId: TOPIC,
    resolutions: writing('Trương Tam'),
    keepOn: true,
    ...request,
  });
const losing = ({ impact }: MovePreview) =>
  impact.losing.map((book) => `${book.title}:${book.entries}`);
/** What the commit was asked to do on undo and redo. */
const effects = (): HistoryEffects | undefined => commit.mock.calls[0][1];

beforeEach(() => {
  forgetRecentMoveTargets();
  commit = vi.fn<NonNullable<CommitPointDeps['commit']>>(async (plan) => {
    const edit = plan({});
    if (isInvalidPlan(edit)) return { status: 'invalid', reason: edit.invalid };
    return { status: 'ok', edit };
  });
  keepReading = vi.fn<NonNullable<CommitPointDeps['keepReading']>>().mockResolvedValue(undefined);
  notify = vi.fn<(message: string) => void>();
  deps = { commit, keepReading, notify, records: () => RECORDS };
});

describe('the impact', () => {
  test('names the books that lose the entry, a never-opened one included; "keep them" covers only the book that read it outside the root', () => {
    const move = preview();
    expect(losing(move)).toEqual(['Closed:1', 'Fresh:1', 'Open:1']);
    expect(move.impact.line).toBe('3 books lose 1 entry');
    // Closed and Fresh read 张三 only in the root, which every book reads: keeping them would
    // hand the target to the whole library. Open read it in novel A too.
    expect(move.impact.keep).toEqual({
      dictionaryId: TOPIC,
      on: true,
      fingerprints: ['open'],
      otherEntries: 1,
    });
  });

  test('a fiction target gets no tick, and its line says the other books lose the entry', () => {
    // Open loses it from novel A, outside the root: any other target would offer the tick.
    const move = preview({ targetId: NOVEL_B });
    expect(losing(move)).toEqual(['Fresh:1', 'Open:1']);
    expect(move.impact.keep).toBeNull();
    expect(move.impact.fictionTarget).toBe(true);
  });

  test('shows nothing when no book changes', () => {
    // Every book reads the root, which already holds the entry.
    const move = preview({ targetId: ROOT });
    expect(move.impact.line).toBeNull();
    expect(move.impact.keep).toBeNull();
  });

  test('a copy left behind still counts as read', () => {
    const move = preview({ moved: [at(NOVEL_A, '张三')], resolutions: {} });
    expect(losing(move)).toEqual([]);
    expect(move.impact.line).toBeNull();
  });

  test('offers no tick when every losing book read the entry only in the root', () => {
    const move = preview({ moved: [at(ROOT, '王五')], resolutions: {} });
    expect(move.impact.line).toBe('3 books lose 1 entry');
    expect(move.impact.keep).toBeNull();
  });

  test('is empty while the book records are unread', () => {
    deps = { ...deps, records: () => null };
    expect(preview().impact.line).toBeNull();
    expect(preview().canCommit).toBe(true);
  });
});

describe('the plan', () => {
  test('with a collision undecided, the impact shows and nothing is planned', () => {
    const move = preview({ resolutions: null });
    expect(move.plan).toBeNull();
    expect(move.canCommit).toBe(false);
    expect(move.impact.line).toBe('3 books lose 1 entry');
  });

  test('a pending target is planned as an empty dictionary', () => {
    expect(preview({ targetId: NEW }).canCommit).toBe(false);
    expect(preview({ targetId: NEW, pending: true }).canCommit).toBe(true);
  });

  test('an invalid survivor cannot be committed, and says why', async () => {
    const move = preview({ resolutions: writing('') });
    expect(move.problem).toMatch(/张三/);
    expect(move.canCommit).toBe(false);

    const outcome = await createCommitPoint(deps).commit(move, { verb: 'Gather' });
    expect(outcome.result.status).toBe('invalid');
    expect(commit).not.toHaveBeenCalled();
  });

  test('without a commit to commit through, no move can commit', () => {
    deps = { ...deps, commit: undefined };
    expect(preview().canCommit).toBe(false);
  });
});

describe('committing', () => {
  test('commits the plan that was shown, then cleans up, remembers the target and keeps the books reading it', async () => {
    const move = preview();
    const order: string[] = [];
    keepReading.mockImplementation(async () => {
      order.push(`keep, after ${getRecentMoveTargets().join()}`);
    });

    const outcome = await createCommitPoint(deps).commit(move, {
      verb: 'Gather',
      onLanded: () => order.push(`cleanup, after ${getRecentMoveTargets().join()}`),
    });

    expect(outcome.result).toEqual({ status: 'ok', edit: move.plan });
    expect(outcome.keep).toEqual({ dictionaryId: TOPIC, books: 1, error: null });
    expect(order).toEqual(['cleanup, after ', `keep, after ${TOPIC}`]);
    expect(keepReading).toHaveBeenCalledWith(TOPIC, ['open']);
  });

  test('a refused commit cleans up nothing, remembers no target and gives no book the target', async () => {
    commit.mockResolvedValue({ status: 'refused', changedKeys: ['张三'] });
    const onLanded = vi.fn();

    const outcome = await createCommitPoint(deps).commit(preview(), { verb: 'Gather', onLanded });

    expect(outcome).toEqual({ result: { status: 'refused', changedKeys: ['张三'] }, keep: null });
    expect(onLanded).not.toHaveBeenCalled();
    expect(getRecentMoveTargets()).toEqual([]);
    expect(keepReading).not.toHaveBeenCalled();
  });

  test('an undo says which books still read the target, after what the caller opens with', async () => {
    await createCommitPoint(deps).commit(preview(), { verb: 'Consolidation' });
    effects()?.undone();
    expect(notify.mock.calls[0][0]).toMatch(/^Consolidation undone: 1 book still reads /);

    commit.mockClear();
    notify.mockClear();
    await createCommitPoint(deps).commit(preview(), { verb: 'Gather', undoneLead: () => 'Lead' });
    effects()?.undone();
    expect(notify.mock.calls[0][0]).toMatch(/^Lead\. 1 book still reads /);
  });

  test('with nothing to say or do on undo, the history entry carries no effects', async () => {
    await createCommitPoint(deps).commit(preview({ keepOn: false }), { verb: 'Gather' });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(effects()).toBeUndefined();
  });
});

describe('whether two previews make the same edit', () => {
  const changed = (id: string, translation: string) =>
    indexOf({ ...DICTIONARIES, [id]: { ...DICTIONARIES[ROOT], 张三: entry(translation) } });

  test('the same move is, asked for in another order and with the tick turned off', () => {
    const again = preview({ moved: [...BOTH].reverse(), keepOn: false });
    expect(sameMove(preview(), again)).toBe(true);
  });

  test.each<[string, Partial<MoveRequest>]>([
    ['the survivor has another translation', { resolutions: writing('Khác') }],
    ['a copy that is only deleted was edited', { index: changed(ROOT, 'Khác') }],
    ['one copy more is moved', { moved: [...BOTH, at(ROOT, '王五')] }],
    ['a collision is undecided', { resolutions: null }],
  ])('not when %s', (_, request) => {
    expect(sameMove(preview(), preview(request))).toBe(false);
  });

  test('not into another target, though both keep their own entry and delete the same copy', () => {
    const keeping = (targetId: string) =>
      preview({
        index: indexOf({ ...DICTIONARIES, [TOPIC]: { 张三: entry('Trương') } }),
        moved: [at(ROOT, '张三')],
        targetId,
        resolutions: { 张三: { kind: 'keepTarget' } },
      });
    expect(keeping(TOPIC).canCommit && keeping(NOVEL_A).canCommit).toBe(true);
    expect(sameMove(keeping(TOPIC), keeping(NOVEL_A))).toBe(false);
  });
});
