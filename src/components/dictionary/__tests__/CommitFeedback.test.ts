import { describe, expect, it } from 'vitest';
import {
  describeFreshFailure,
  describeOperationError,
  describeReplayFailure,
  describeConsolidation,
  describeGather,
} from '../CommitFeedback';
import { SaveError, ValidationError } from '../../../utils/errors';

const REFUSED = { status: 'refused', changedKeys: ['a', 'b'] } as const;
const CLEAN_SAVE_FAILURE = { status: 'saveFailed', rolledBack: true } as const;
const HALF_SAVE_FAILURE = { status: 'saveFailed', rolledBack: false } as const;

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

describe('describeConsolidation', () => {
  const gathered = (count: number) => ({
    status: 'ok' as const,
    edit: {
      changes: [],
      outcome: { kind: 'gathered' as const, count, targetId: 'properNouns-_Theme' },
    },
  });

  it('names how many copies went where, and what stayed', () => {
    expect(describeConsolidation(gathered(3), 0)).toEqual({
      level: 'success',
      message: 'Consolidated 3 copies into _Theme',
    });
    expect(describeConsolidation(gathered(2), 1).message).toBe(
      'Consolidated 2 copies into _Theme; 1 copy left where it is'
    );
  });

  it('a partial one says what it left was marked intentional, or why it was not', () => {
    expect(describeConsolidation(gathered(2), 1, { marked: true, markError: null })).toEqual({
      level: 'success',
      message: 'Consolidated 2 copies into _Theme; 1 copy left where it is, marked intentional',
    });
    expect(
      describeConsolidation(gathered(2), 2, { marked: false, markError: 'disk full' })
    ).toEqual({
      level: 'warning',
      message:
        'Consolidated 2 copies into _Theme; 2 copies left where they are, but not marked intentional: disk full',
    });
  });

  it('a refused one names the changed keys', () => {
    expect(describeConsolidation({ status: 'refused', changedKeys: ['张三', '李四'] }, 0)).toEqual({
      level: 'error',
      message: 'Not consolidated: 张三, 李四 changed since the card was shown — check it again',
    });
  });

  it('a save that could not be rolled back says so', () => {
    expect(describeConsolidation({ status: 'saveFailed', rolledBack: false }, 0).message).toMatch(
      /could not be fully reverted/
    );
  });
});

describe('describeConsolidation and "keep them"', () => {
  const gathered = {
    status: 'ok' as const,
    edit: {
      changes: [],
      outcome: { kind: 'gathered' as const, count: 2, targetId: 'properNouns' },
    },
  };
  it('adds the books that keep reading the target', () => {
    const keep = { dictionaryId: 'properNouns', books: 2, error: null };
    expect(
      describeConsolidation(gathered, 0, { marked: false, markError: null, keep }).message
    ).toBe('Consolidated 2 copies into Proper Nouns; 2 books keep reading it');
  });
});

describe('describeGather', () => {
  const gathered = (count: number) => ({
    status: 'ok' as const,
    edit: {
      changes: [],
      outcome: { kind: 'gathered' as const, count, targetId: 'properNouns-_Topic' },
    },
  });

  it('names how many copies went into which dictionary', () => {
    expect(describeGather(gathered(5))).toEqual({
      level: 'success',
      message: 'Gathered 5 copies into _Topic',
    });
    expect(describeGather(gathered(1)).message).toBe('Gathered 1 copy into _Topic');
  });

  it('a refused one names the changed keys', () => {
    expect(describeGather({ status: 'refused', changedKeys: ['张三'] })).toEqual({
      level: 'error',
      message: 'Not gathered: 张三 changed since the basket was shown — check it again',
    });
  });

  it('a save that could not be rolled back says so', () => {
    expect(describeGather({ status: 'saveFailed', rolledBack: false }).message).toMatch(
      /could not be fully reverted/
    );
  });

  it('says which books keep reading the target, and warns when they could not be given it', () => {
    const keep = { dictionaryId: 'properNouns-_Topic', books: 3, error: null };
    expect(describeGather(gathered(5), keep)).toEqual({
      level: 'success',
      message: 'Gathered 5 copies into _Topic; 3 books keep reading it',
    });
    expect(describeGather(gathered(5), { ...keep, books: 1 }).message).toBe(
      'Gathered 5 copies into _Topic; 1 book keeps reading it'
    );
    expect(describeGather(gathered(5), { ...keep, error: 'disk full' })).toEqual({
      level: 'warning',
      message: 'Gathered 5 copies into _Topic, but 3 books were not given _Topic: disk full',
    });
  });
});
