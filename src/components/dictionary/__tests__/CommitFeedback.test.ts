import { describe, expect, it } from 'vitest';
import {
  describeFreshFailure,
  describeOperationError,
  describeReplayFailure,
  describeMove,
  describeWrite,
} from '../CommitFeedback';
import { planAdd, planAddAll, planUpdate } from '../../../utils/dictionary/DictionaryEdit';
import type { Dictionaries, PlanResult } from '../../../utils/dictionary/DictionaryEdit';
import type { MoveOutcome } from '../CommitPoint';
import type { CommitResult } from '../EditCommitter';
import { SaveError, ValidationError } from '../../../utils/errors';

const REFUSED = { status: 'refused', changedKeys: ['a', 'b'] } as const;
const CLEAN_SAVE_FAILURE = { status: 'saveFailed', rolledBack: true } as const;
const HALF_SAVE_FAILURE = { status: 'saveFailed', rolledBack: false } as const;

describe('describeWrite', () => {
  const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });
  const dicts: Dictionaries = { phrases: { 甲: entry('giáp'), 乙: entry('ất') } };
  const row = (source: string, translation: string) => ({
    dictionaryId: 'phrases',
    source,
    translation,
  });

  it.each<[string, PlanResult, string, string]>([
    ['an add', planAdd(dicts, 'phrases', '丙', 'bính'), 'success', 'Entry added successfully'],
    [
      'an add over an entry',
      planAdd(dicts, 'phrases', '甲', 'mới'),
      'warning',
      'Added 甲, replacing "giáp"',
    ],
    [
      'an add that changes only the type',
      planAdd(dicts, 'phrases', '甲', 'giáp', { semanticType: 'concept' }),
      'warning',
      'Added 甲, replacing its details',
    ],
    [
      'an edit in place',
      planUpdate(dicts, 'phrases', '甲', '甲', 'mới'),
      'success',
      'Entry updated successfully',
    ],
    [
      'a rename onto an entry',
      planUpdate(dicts, 'phrases', '甲', '乙', 'giáp'),
      'warning',
      'Renamed to 乙, replacing "ất"',
    ],
    [
      'an edit that changes nothing',
      planUpdate(dicts, 'phrases', '甲', '甲', 'giáp'),
      'default',
      'No changes to save',
    ],
    [
      'a batch with one entry there already',
      planAddAll(dicts, [row('甲', 'giáp'), row('丙', 'bính')]),
      'success',
      'Added 1 entry; 1 was already there',
    ],
    [
      'a batch that replaces one too',
      planAddAll(dicts, [row('甲', 'giáp'), row('乙', 'mới'), row('丙', 'bính')]),
      'warning',
      'Added 2 entries; 1 overwrote an existing entry; 1 was already there',
    ],
    [
      'a batch that is all there already',
      planAddAll(dicts, [row('甲', 'giáp'), row('乙', 'ất')]),
      'default',
      'No changes to save',
    ],
  ])('%s', (_name, plan, level, message) => {
    if ('invalid' in plan) throw new Error(plan.invalid);
    expect(describeWrite(plan)).toEqual({ level, message });
  });
});

describe('describeFreshFailure', () => {
  it('shows a refused plan as the plain failure, and keeps the keys for the thrown error', () => {
    expect(describeFreshFailure(REFUSED, 'Failed to save')).toEqual({
      toast: { level: 'error', message: 'Failed to save' },
      errorMessage: 'Failed to save: a, b changed',
    });
  });

  it('shows a clean save failure as the failure message alone', () => {
    const { toast, errorMessage } = describeFreshFailure(CLEAN_SAVE_FAILURE, 'Failed to save');
    expect(toast).toEqual({ level: 'error', message: 'Failed to save' });
    expect(errorMessage).toBe('Failed to save');
  });

  it('adds the reload advice when the write-back also failed', () => {
    const { toast, errorMessage } = describeFreshFailure(HALF_SAVE_FAILURE, 'Failed to save');
    expect(toast.message).toMatch(/^Failed to save, and it could not be fully reverted/);
    expect(toast.message).toMatch(/reload dictionaries before editing further$/);
    expect(errorMessage).toBe(toast.message);
  });
});

describe('describeReplayFailure', () => {
  it('warns that a stale undo changed under it, naming the keys', () => {
    expect(describeReplayFailure('undo', REFUSED)).toEqual({
      level: 'warning',
      message: "Can't undo: a, b changed since — edit it directly instead",
    });
  });

  it('names redo for a stale redo', () => {
    expect(describeReplayFailure('redo', REFUSED)?.message).toMatch(/^Can't redo:/);
  });

  it('reports a failed save, with the reload advice only when write-back failed', () => {
    expect(describeReplayFailure('undo', CLEAN_SAVE_FAILURE)).toEqual({
      level: 'error',
      message: 'Failed to save the undo',
    });
    expect(describeReplayFailure('redo', HALF_SAVE_FAILURE)?.message).toMatch(
      /^Failed to save the redo, and it could not be fully reverted.*reload dictionaries/
    );
  });

  it('says nothing for "Nothing to undo", and nothing for success', () => {
    expect(
      describeReplayFailure('undo', { status: 'invalid', reason: 'Nothing to undo' })
    ).toBeNull();
    expect(describeReplayFailure('undo', { status: 'ok', edit: {} as never })).toBeNull();
  });
});

describe('describeOperationError', () => {
  it('shows a validation error as it is, at its own severity', () => {
    expect(describeOperationError(new ValidationError('bad'), 'add entry')).toEqual({
      level: 'error',
      message: 'bad',
    });
    expect(
      describeOperationError(new ValidationError('gone', undefined, undefined, 'warning'), 'x')
    ).toEqual({ level: 'warning', message: 'gone' });
  });

  it('says nothing for a save error, which was shown where it was thrown', () => {
    expect(describeOperationError(new SaveError('disk'), 'add entry')).toBeNull();
  });

  it('wraps anything else with the verb', () => {
    expect(describeOperationError(new Error('boom'), 'rename entry')).toEqual({
      level: 'error',
      message: 'Could not rename entry: boom',
    });
  });
});

const landed = (count: number) => ({
  status: 'ok' as const,
  edit: {
    changes: [],
    outcome: { kind: 'gathered' as const, count, targetId: 'properNouns-_Theme' },
  },
});

const outcome = (result: CommitResult, more: Partial<MoveOutcome> = {}): MoveOutcome => ({
  result,
  keep: null,
  left: 0,
  mark: null,
  ...more,
});

const KEEP = { dictionaryId: 'properNouns-_Theme', books: 3, error: null };

describe.each([
  {
    kind: 'consolidation',
    Done: 'Consolidated',
    done: 'consolidated',
    noun: 'consolidation',
    view: 'card',
  },
  { kind: 'gather', Done: 'Gathered', done: 'gathered', noun: 'gather', view: 'basket' },
] as const)('describeMove: $kind', ({ kind, Done, done, noun, view }) => {
  it('names how many copies went into which dictionary', () => {
    expect(describeMove(kind, outcome(landed(5)))).toEqual({
      level: 'success',
      message: `${Done} 5 copies into _Theme`,
    });
    expect(describeMove(kind, outcome(landed(1))).message).toBe(`${Done} 1 copy into _Theme`);
  });

  it('a refused one names the changed keys and the view it was shown in', () => {
    expect(
      describeMove(kind, outcome({ status: 'refused', changedKeys: ['张三', '李四'] }))
    ).toEqual({
      level: 'error',
      message: `Not ${done}: 张三, 李四 changed since the ${view} was shown — check it again`,
    });
  });

  it('an invalid one says why', () => {
    expect(describeMove(kind, outcome({ status: 'invalid', reason: 'nothing was moved' }))).toEqual(
      {
        level: 'error',
        message: `Not ${done}: nothing was moved`,
      }
    );
  });

  it('a failed save names the move, with the reload advice only when write-back failed', () => {
    expect(describeMove(kind, outcome(CLEAN_SAVE_FAILURE)).message).toBe(
      `Failed to save the ${noun}`
    );
    expect(describeMove(kind, outcome(HALF_SAVE_FAILURE)).message).toMatch(
      new RegExp(`^Failed to save the ${noun}, and it could not be fully reverted`)
    );
  });

  it('says which books keep reading the target, and warns when they could not be given it', () => {
    expect(describeMove(kind, outcome(landed(5), { keep: { ...KEEP, books: 1 } })).message).toBe(
      `${Done} 5 copies into _Theme; 1 book keeps reading it`
    );
    expect(
      describeMove(kind, outcome(landed(5), { keep: { ...KEEP, error: 'disk full' } }))
    ).toEqual({
      level: 'warning',
      message: `${Done} 5 copies into _Theme, but 3 books were not given _Theme: disk full`,
    });
  });
});

describe('describeMove: one wording for both moves', () => {
  it('a gather and a consolidation that land alike are worded alike, apart from the verb', () => {
    const same = outcome(landed(2), { keep: KEEP });
    expect(describeMove('consolidation', same)).toEqual({
      level: 'success',
      message: 'Consolidated 2 copies into _Theme; 3 books keep reading it',
    });
    expect(describeMove('gather', same)).toEqual({
      level: 'success',
      message: 'Gathered 2 copies into _Theme; 3 books keep reading it',
    });
  });
});

describe('describeMove: what a consolidation left behind', () => {
  it('names the copies that stayed where they are', () => {
    expect(describeMove('consolidation', outcome(landed(2), { left: 1 })).message).toBe(
      'Consolidated 2 copies into _Theme; 1 copy left where it is'
    );
    expect(describeMove('consolidation', outcome(landed(2), { left: 2 })).message).toBe(
      'Consolidated 2 copies into _Theme; 2 copies left where they are'
    );
  });

  it('says what it left was marked intentional, or why it was not', () => {
    expect(
      describeMove(
        'consolidation',
        outcome(landed(2), { left: 1, mark: { error: null }, keep: KEEP })
      )
    ).toEqual({
      level: 'success',
      message:
        'Consolidated 2 copies into _Theme; 1 copy left where it is, marked intentional; 3 books keep reading it',
    });
    expect(
      describeMove('consolidation', outcome(landed(2), { left: 2, mark: { error: 'disk full' } }))
    ).toEqual({
      level: 'warning',
      message:
        'Consolidated 2 copies into _Theme; 2 copies left where they are, but not marked intentional: disk full',
    });
  });
});
