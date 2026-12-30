/**
 * Wiring tests for useDictionaryCRUD: each method plans a Dictionary Edit, commits it through
 * the real commit protocol (`commitEdit`) over a fake disk, and turns the outcome into a
 * message or a typed throw. What an edit does to the dictionaries — and how undo reverses it —
 * is tested once, in DictionaryEdit.test.ts and EditCommitter.test.ts; the queue in front of
 * it, in DictionaryStore.test.ts.
 *
 * Invariants kept from the pre-commit-queue hook:
 *
 *   I1 (history-on-success): `record` fires only after every save succeeded.
 *   I3 (error-propagates-clean): on a failed save the method throws, nothing is recorded, and
 *      memory is back as it was.
 *   I4 (single-toast-on-error): add/update/patch/delete toast at most once per
 *      failure. moveEntries toasts never on failure — MoveDialog.tsx owns their
 *      error display (dictionary/CLAUDE.md, "CRUD and the Dictionary Store").
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useDictionaryCRUD } from '../useDictionaryCRUD';
import { commitEdit } from '../../components/dictionary/EditCommitter';
import type { EditCommitter } from '../../components/dictionary/EditCommitter';
import { invert } from '../../utils/dictionary/DictionaryEdit';
import type { Dictionaries, DictionaryEdit } from '../../utils/dictionary/DictionaryEdit';
import toast from '../../utils/toast';
import type { DictionaryData, DictionaryEntryValue } from '../../types/DictionaryTypes';

vi.mock('../../utils/toast', () => ({
  default: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), default: vi.fn() },
}));
vi.mock('../../utils/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../utils/dictionary', async () => ({
  // Real classifier: pure, and the CRUD rules under test depend on it.
  ...(await vi.importActual<typeof import('../../utils/dictionary/DictionaryIdClassifier')>(
    '../../utils/dictionary/DictionaryIdClassifier'
  )),
  // Real entry-value helpers: patchEntry's merge is what is under test.
  ...(await vi.importActual<typeof import('../../utils/dictionary/EntryValue')>(
    '../../utils/dictionary/EntryValue'
  )),
  sortDictionaryEntries: vi.fn().mockImplementation((dict: DictionaryData) => ({ ...dict })),
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const DICT_ID = 'phrases';
const CHARS_ID = 'characters';
const PN_A = 'properNouns-A';
const PN_B = 'properNouns-B';
const SOURCE = '你好';
const SOURCE_B = '再见';
const TRANSLATION = 'xin chào';

const phraseEntry: DictionaryEntryValue = {
  translation: TRANSLATION,
  allowAsPatternVariable: false,
};

let memory: Record<string, DictionaryData>;
let save: ReturnType<typeof vi.fn>;
let record: ReturnType<typeof vi.fn>;

function makeHook(initial: Record<string, DictionaryData>) {
  memory = structuredClone(initial);
  save = vi.fn().mockResolvedValue({ success: true });
  record = vi.fn();
  const deps = {
    read: () => memory,
    write: (updates: Record<string, DictionaryData>) => {
      memory = { ...memory, ...updates };
    },
    save,
  };
  // No queue: each test awaits one call at a time.
  const committer: EditCommitter = {
    commit: (plan, onCommitted) => commitEdit(deps, plan, onCommitted),
  };
  const { result } = renderHook(() => useDictionaryCRUD(committer, record));
  return result;
}

const failSaves = () => save.mockResolvedValue({ success: false });
const throwSaves = () => save.mockRejectedValue(new Error('IPC down'));
const toastCount = () =>
  vi.mocked(toast.error).mock.calls.length + vi.mocked(toast.warning).mock.calls.length;

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── addEntry ─────────────────────────────────────────────────────────────────

describe('addEntry', () => {
  it('commits, saves and records on success (I1)', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    await act(async () => {
      await result.current.addEntry(DICT_ID, SOURCE, TRANSLATION);
    });
    expect(memory[DICT_ID][SOURCE]).toEqual(phraseEntry);
    expect(record).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(DICT_ID, memory[DICT_ID]);
    expect(toast.success).toHaveBeenCalledWith('Entry added successfully');
  });

  it('warns when it replaced an existing entry, naming what was lost', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    await act(async () => {
      expect(await result.current.addEntry(DICT_ID, SOURCE, 'mới')).toBe(true);
    });
    expect(toast.warning).toHaveBeenCalledWith('Added 你好, replacing "xin chào"');
  });

  it('an entry stored just so already: no save, no undo step, and it says so', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    await act(async () => {
      expect(await result.current.addEntry(DICT_ID, SOURCE, TRANSLATION)).toBe(false);
    });
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(toast.default).toHaveBeenCalledExactlyOnceWith('No changes to save');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('uses a string value for a lookup table and an object for phrases', async () => {
    const result = makeHook({ [DICT_ID]: {}, [CHARS_ID]: {} });
    await act(async () => {
      await result.current.addEntry(CHARS_ID, '我', 'ta');
      await result.current.addEntry(DICT_ID, SOURCE, TRANSLATION, { semanticType: 'concept' });
    });
    expect(memory[CHARS_ID]['我']).toBe('ta');
    expect(memory[DICT_ID][SOURCE]).toEqual({ ...phraseEntry, semanticType: 'concept' });
  });

  it('toasts once and writes nothing when the entry breaks a dictionary rule (I4)', async () => {
    const result = makeHook({ [CHARS_ID]: {} });
    await act(async () => {
      await expect(result.current.addEntry(CHARS_ID, '你好', 'xin chào')).rejects.toThrow(
        'A Characters entry must be exactly 1 character (got 2).'
      );
    });
    expect(toastCount()).toBe(1);
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('throws, records nothing and restores memory when the save fails (I3)', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    failSaves();
    await act(async () => {
      await expect(result.current.addEntry(DICT_ID, SOURCE, TRANSLATION)).rejects.toThrow(
        'Failed to save dictionary changes'
      );
    });
    expect(record).not.toHaveBeenCalled();
    expect(memory[DICT_ID]).toEqual({});
  });

  it.each([
    ['the dictionary does not exist', () => makeHook({})],
    [
      'the save fails',
      () => {
        const r = makeHook({ [DICT_ID]: {} });
        failSaves();
        return r;
      },
    ],
    [
      'the save throws',
      () => {
        const r = makeHook({ [DICT_ID]: {} });
        throwSaves();
        return r;
      },
    ],
  ])('toasts once when %s (I4)', async (_name, setup) => {
    const result = setup();
    await act(async () => {
      await expect(result.current.addEntry(DICT_ID, SOURCE, TRANSLATION)).rejects.toThrow();
    });
    expect(toastCount()).toBe(1);
  });
});

// ─── updateEntry ─────────────────────────────────────────────────────────────

describe('updateEntry', () => {
  it('renames the key and records the edit (I1)', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    await act(async () => {
      await result.current.updateEntry(DICT_ID, SOURCE, SOURCE_B, 'tạm biệt');
    });
    expect(memory[DICT_ID]).toEqual({
      [SOURCE_B]: { translation: 'tạm biệt', allowAsPatternVariable: false },
    });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the dictionary does not exist', () => makeHook({})],
    [
      'the save fails',
      () => {
        const r = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
        failSaves();
        return r;
      },
    ],
  ])('toasts once and records nothing when %s (I3 + I4)', async (_name, setup) => {
    const result = setup();
    await act(async () => {
      await expect(result.current.updateEntry(DICT_ID, SOURCE, SOURCE, 'x')).rejects.toThrow();
    });
    expect(toastCount()).toBe(1);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('an edit that lands on another entry, or changes nothing', () => {
  type Hook = ReturnType<typeof makeHook>;
  const other = { translation: 'tạm biệt', allowAsPatternVariable: false };

  it.each<[string, (hook: Hook) => Promise<void>]>([
    ['updateEntry', (hook) => hook.current.updateEntry(DICT_ID, SOURCE, SOURCE_B, TRANSLATION)],
    ['renameEntry', (hook) => hook.current.renameEntry(DICT_ID, SOURCE, SOURCE_B)],
  ])('%s onto an existing source warns, naming what was lost', async (_name, run) => {
    const hook = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry, [SOURCE_B]: other } });
    await act(() => run(hook));
    expect(memory[DICT_ID]).toEqual({ [SOURCE_B]: phraseEntry });
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith('Renamed to 再见, replacing "tạm biệt"');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each<[string, (hook: Hook) => Promise<void>]>([
    ['updateEntry', (hook) => hook.current.updateEntry(DICT_ID, SOURCE, SOURCE, TRANSLATION)],
    ['patchEntry', (hook) => hook.current.patchEntry(DICT_ID, SOURCE, { semanticType: '' })],
  ])('%s that changes nothing saves and records nothing', async (_name, run) => {
    const hook = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    await act(() => run(hook));
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(toast.default).toHaveBeenCalledExactlyOnceWith('No changes to save');
  });
});

// ─── patchEntry ──────────────────────────────────────────────────────────────

describe('patchEntry', () => {
  const PROPER_ID = 'properNouns';
  const stored: DictionaryEntryValue = {
    translation: 'Nam Kinh',
    allowAsPatternVariable: true,
    semanticType: 'location',
    allowedVariableTypes: { X: ['character'] },
  };

  it('changes the patched field and keeps every other field as stored', async () => {
    const result = makeHook({ [PROPER_ID]: { [SOURCE]: stored } });
    await act(async () => {
      await result.current.patchEntry(PROPER_ID, SOURCE, { semanticType: 'organization' });
    });
    expect(memory[PROPER_ID][SOURCE]).toEqual({ ...stored, semanticType: 'organization' });
    expect(record).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(PROPER_ID, memory[PROPER_ID]);
  });

  it('reads the current value, not a caller snapshot, when given an updater', async () => {
    const result = makeHook({ [PROPER_ID]: { [SOURCE]: stored } });
    await act(async () => {
      await result.current.patchEntry(PROPER_ID, SOURCE, (current) => ({
        allowedVariableTypes: { ...current.allowedVariableTypes, Y: ['location'] },
      }));
    });
    expect((memory[PROPER_ID][SOURCE] as DictionaryEntryValue).allowedVariableTypes).toEqual({
      X: ['character'],
      Y: ['location'],
    });
  });

  it('two queued patches each start from the other one’s result', async () => {
    const result = makeHook({ [PROPER_ID]: { [SOURCE]: stored } });
    await act(async () => {
      await Promise.all([
        result.current.patchEntry(PROPER_ID, SOURCE, { semanticType: 'organization' }),
        result.current.patchEntry(PROPER_ID, SOURCE, { translation: 'Nam Kinh 2' }),
      ]);
    });
    expect(memory[PROPER_ID][SOURCE]).toEqual({
      ...stored,
      semanticType: 'organization',
      translation: 'Nam Kinh 2',
    });
  });

  it('an emptied field removes its key', async () => {
    const result = makeHook({ [PROPER_ID]: { [SOURCE]: stored } });
    await act(async () => {
      await result.current.patchEntry(PROPER_ID, SOURCE, {
        semanticType: '',
        allowedVariableTypes: {},
      });
    });
    expect(memory[PROPER_ID][SOURCE]).toEqual({
      translation: 'Nam Kinh',
      allowAsPatternVariable: true,
    });
  });

  it('writes a legacy string value back as an object', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: 'xin chào' } });
    await act(async () => {
      await result.current.patchEntry(DICT_ID, SOURCE, { semanticType: 'concept' });
    });
    expect(memory[DICT_ID][SOURCE]).toEqual({
      translation: 'xin chào',
      allowAsPatternVariable: false,
      semanticType: 'concept',
    });
  });

  it('keeps only the translation for a lookup table', async () => {
    const result = makeHook({ [CHARS_ID]: { 好: 'tốt' } });
    await act(async () => {
      await result.current.patchEntry(CHARS_ID, '好', {
        translation: 'hay',
        semanticType: 'concept',
      });
    });
    expect(memory[CHARS_ID]['好']).toBe('hay');
  });

  it('throws ValidationError and writes nothing for an entry that does not exist', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    await act(async () => {
      await expect(
        result.current.patchEntry(DICT_ID, SOURCE, { translation: 'x' })
      ).rejects.toThrow(`Entry '${SOURCE}' does not exist in '${DICT_ID}'`);
    });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('toasts once when the patched value fails validation', async () => {
    const result = makeHook({ [PROPER_ID]: { [SOURCE]: stored } });
    await act(async () => {
      await expect(
        result.current.patchEntry(PROPER_ID, SOURCE, { translation: '' })
      ).rejects.toThrow('Both source and translation are required');
    });
    expect(toastCount()).toBe(1);
    expect(save).not.toHaveBeenCalled();
  });
});

// ─── bulkDeleteEntries (one entry or many) ─────────────────────────────────────────

// ─── renameEntry ─────────────────────────────────────────────────────────────

describe('renameEntry', () => {
  it('re-keys the entry, keeping every field as stored', async () => {
    const result = makeHook({
      [DICT_ID]: {
        [SOURCE]: { ...phraseEntry, allowAsPatternVariable: true, semanticType: 'concept' },
      },
    });
    await act(async () => {
      await result.current.renameEntry(DICT_ID, SOURCE, SOURCE_B);
    });
    expect(memory[DICT_ID][SOURCE]).toBeUndefined();
    expect(memory[DICT_ID][SOURCE_B]).toEqual({
      translation: TRANSLATION,
      allowAsPatternVariable: true,
      semanticType: 'concept',
    });
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('reads the value inside its commit, so a patch queued just before it is kept', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    // Both issued in one turn, as a VAR click then a rename can be before the row re-renders:
    // the rename must not carry the VAR it saw at render back over the patch.
    await act(async () => {
      await Promise.all([
        result.current.patchEntry(DICT_ID, SOURCE, { allowAsPatternVariable: true }),
        result.current.renameEntry(DICT_ID, SOURCE, SOURCE_B),
      ]);
    });
    expect(memory[DICT_ID][SOURCE]).toBeUndefined();
    expect(memory[DICT_ID][SOURCE_B]).toMatchObject({ allowAsPatternVariable: true });
  });

  it('refuses an entry that is not there, with one toast', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    await act(async () => {
      await expect(result.current.renameEntry(DICT_ID, SOURCE, SOURCE_B)).rejects.toThrow();
    });
    expect(save).not.toHaveBeenCalled();
    expect(toastCount()).toBe(1);
  });
});

describe('addEntries', () => {
  const row = (dictionaryId: string, source: string, translation = TRANSLATION) => ({
    dictionaryId,
    source,
    translation,
  });

  it('writes rows into their own dictionaries as one edit that one undo reverses', async () => {
    const result = makeHook({ [PN_A]: {}, [PN_B]: {} });
    await act(async () => {
      await result.current.addEntries([row(PN_A, SOURCE), row(PN_B, SOURCE_B)]);
    });
    expect(memory[PN_A][SOURCE]).toEqual(phraseEntry);
    expect(memory[PN_B][SOURCE_B]).toEqual(phraseEntry);
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Added 2 entries');

    const edit = record.mock.calls[0][0] as DictionaryEdit;
    const undone = { ...memory } as Dictionaries;
    for (const c of invert(edit).changes) {
      if (c.after === undefined) delete undone[c.dictionaryId][c.key];
    }
    expect(undone).toEqual({ [PN_A]: {}, [PN_B]: {} });
  });

  it('warns when rows overwrote entries', async () => {
    const result = makeHook({ [PN_A]: { [SOURCE]: phraseEntry } });
    await act(async () => {
      await result.current.addEntries([row(PN_A, SOURCE, 'mới'), row(PN_A, SOURCE_B)]);
    });
    expect(toast.warning).toHaveBeenCalledWith('Added 2 entries; 1 overwrote an existing entry');
  });

  it('does nothing for an empty list', async () => {
    const result = makeHook({ [PN_A]: {} });
    await act(async () => {
      await result.current.addEntries([]);
    });
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('a refused row writes nothing, saves nothing, records nothing, and rejects once', async () => {
    const result = makeHook({ [PN_A]: {} });
    await act(async () => {
      await expect(
        result.current.addEntries([row(PN_A, SOURCE), row(PN_A, SOURCE_B, '  ')])
      ).rejects.toThrow(SOURCE_B);
    });
    expect(memory[PN_A]).toEqual({});
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(toastCount()).toBe(1);
  });

  it('a failed save rolls the whole batch back and records nothing (I3)', async () => {
    const result = makeHook({ [PN_A]: {}, [PN_B]: {} });
    failSaves();
    await act(async () => {
      await expect(
        result.current.addEntries([row(PN_A, SOURCE), row(PN_B, SOURCE_B)])
      ).rejects.toThrow();
    });
    expect(memory).toEqual({ [PN_A]: {}, [PN_B]: {} });
    expect(record).not.toHaveBeenCalled();
  });
});

describe('bulkDeleteEntries', () => {
  const at = (dictionaryId: string, key: string) => ({ dictionaryId, key });

  it('returns zero counts without saving or toasting for empty input', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    let out;
    await act(async () => {
      out = await result.current.bulkDeleteEntries([]);
    });
    expect(out).toEqual({ count: 0, missing: [] });
    expect(save).not.toHaveBeenCalled();
    expect(toastCount() + vi.mocked(toast.success).mock.calls.length).toBe(0);
  });

  it('deletes across two dictionaries as one edit that one undo reverses', async () => {
    const initial = {
      [PN_A]: { [SOURCE]: phraseEntry, [SOURCE_B]: phraseEntry },
      [PN_B]: { [SOURCE]: phraseEntry },
    };
    const result = makeHook(initial);
    await act(async () => {
      await result.current.bulkDeleteEntries([at(PN_A, SOURCE), at(PN_B, SOURCE)]);
    });
    expect(memory).toEqual({ [PN_A]: { [SOURCE_B]: phraseEntry }, [PN_B]: {} });
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Deleted 2 entries');

    const [edit] = record.mock.calls[0] as [DictionaryEdit];
    const deps = {
      read: () => memory,
      write: (u: Dictionaries) => (memory = { ...memory, ...u }),
      save,
    };
    expect((await commitEdit(deps, () => invert(edit))).status).toBe('ok');
    expect(memory).toEqual(initial);
  });

  it('a failed save in one dictionary leaves the other unchanged, with one toast (I3 + I4)', async () => {
    const result = makeHook({
      [PN_A]: { [SOURCE]: phraseEntry },
      [PN_B]: { [SOURCE]: phraseEntry },
    });
    save.mockImplementation(async (id: string) => ({ success: id !== PN_B }));
    await act(async () => {
      await expect(
        result.current.bulkDeleteEntries([at(PN_A, SOURCE), at(PN_B, SOURCE)])
      ).rejects.toThrow();
    });
    expect(memory[PN_A]).toEqual({ [SOURCE]: phraseEntry });
    // A saved the deletion, then was written back to what it held.
    expect(save.mock.calls.filter(([id]) => id === PN_A).at(-1)).toEqual([
      PN_A,
      { [SOURCE]: phraseEntry },
    ]);
    expect(toastCount()).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('warns once when some entries are missing, and records one edit', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry, [SOURCE_B]: phraseEntry } });
    let out;
    await act(async () => {
      out = await result.current.bulkDeleteEntries([
        at(DICT_ID, SOURCE),
        at(DICT_ID, SOURCE_B),
        at(DICT_ID, '无'),
      ]);
    });
    expect(out).toEqual({ count: 2, missing: [at(DICT_ID, '无')] });
    expect(memory[DICT_ID]).toEqual({});
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledWith('Deleted 2 of 3 entries; 1 not found');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('warns when none of the entries were found', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    await act(async () => {
      await result.current.bulkDeleteEntries([at(DICT_ID, '无'), at(DICT_ID, '空')]);
    });
    expect(toast.warning).toHaveBeenCalledWith('None of the 2 entries were found');
    expect(toastCount()).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('deletes one entry and records one edit (I1)', async () => {
    const result = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
    await act(async () => {
      await result.current.bulkDeleteEntries([at(DICT_ID, SOURCE)]);
    });
    expect(memory[DICT_ID]).toEqual({});
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Deleted 1 entry');
  });

  it('warns once (not error) and saves nothing when the one entry is not found', async () => {
    const result = makeHook({ [DICT_ID]: {} });
    let out;
    await act(async () => {
      out = await result.current.bulkDeleteEntries([at(DICT_ID, SOURCE)]);
    });
    expect(out).toEqual({ count: 0, missing: [at(DICT_ID, SOURCE)] });
    expect(toast.warning).toHaveBeenCalledWith('The entry was not found');
    expect(toast.error).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it.each([
    ['the dictionary does not exist', () => makeHook({})],
    [
      'the save fails',
      () => {
        const r = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
        failSaves();
        return r;
      },
    ],
    [
      'the save throws',
      () => {
        const r = makeHook({ [DICT_ID]: { [SOURCE]: phraseEntry } });
        throwSaves();
        return r;
      },
    ],
  ])('toasts once and records nothing when %s (I3 + I4)', async (_name, setup) => {
    const result = setup();
    await act(async () => {
      await expect(
        result.current.bulkDeleteEntries([{ dictionaryId: DICT_ID, key: SOURCE }])
      ).rejects.toThrow();
    });
    expect(toastCount()).toBe(1);
    expect(record).not.toHaveBeenCalled();
  });
});

// ─── moveEntries (one entry or many) ─────────────────────────────────────────

describe('moveEntries', () => {
  const both = { [SOURCE]: phraseEntry, [SOURCE_B]: phraseEntry };

  it('moves one entry, saves both dictionaries and records one edit (I1)', async () => {
    const result = makeHook({ [PN_A]: { [SOURCE]: phraseEntry }, [PN_B]: {} });
    await act(async () => {
      await result.current.moveEntries(PN_A, PN_B, [SOURCE], 'B');
    });
    expect(memory[PN_A]).toEqual({});
    expect(memory[PN_B]).toEqual({ [SOURCE]: phraseEntry });
    expect(record).toHaveBeenCalledTimes(1);
    expect(save.mock.calls.map(([id]) => id)).toEqual([PN_A, PN_B]);
    expect(toast.success).toHaveBeenCalledWith('Moved 1 entry to B');
  });

  it('moves many entries as one edit', async () => {
    const result = makeHook({ [PN_A]: both, [PN_B]: {} });
    await act(async () => {
      await result.current.moveEntries(PN_A, PN_B, [SOURCE, SOURCE_B], 'B');
    });
    expect(memory[PN_A]).toEqual({});
    expect(Object.keys(memory[PN_B]).sort()).toEqual([SOURCE, SOURCE_B].sort());
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Moved 2 entries to B');
  });

  it('does nothing for empty input', async () => {
    const result = makeHook({ [PN_A]: {}, [PN_B]: {} });
    await act(async () => {
      await result.current.moveEntries(PN_A, PN_B, [], 'B');
    });
    expect(save).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('moves what exists and warns about the rest, without a success toast', async () => {
    const result = makeHook({ [PN_A]: both, [PN_B]: {} });
    await act(async () => {
      await result.current.moveEntries(PN_A, PN_B, [SOURCE, SOURCE_B, '无'], 'B');
    });
    expect(Object.keys(memory[PN_B]).sort()).toEqual([SOURCE, SOURCE_B].sort());
    expect(record).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.warning).toHaveBeenCalledWith('Moved 2 of 3 entries to B; 1 not found');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    [
      'the one entry is not in the source',
      () => makeHook({ [PN_A]: {}, [PN_B]: {} }),
      [SOURCE],
      PN_B,
      `Entry '${SOURCE}' not found in source dictionary`,
    ],
    [
      'none of several entries is in the source',
      () => makeHook({ [PN_A]: {}, [PN_B]: {} }),
      [SOURCE, SOURCE_B],
      PN_B,
      'None of the 2 entries were found in the source dictionary',
    ],
    [
      'the target is an incompatible kind',
      () => makeHook({ [PN_A]: { [SOURCE]: phraseEntry }, [CHARS_ID]: {} }),
      [SOURCE],
      CHARS_ID,
      'incompatible dictionary types',
    ],
    [
      'the source dictionary is missing',
      () => makeHook({ [PN_B]: {} }),
      [SOURCE],
      PN_B,
      "Source dictionary 'properNouns-A' does not exist",
    ],
    [
      'the save fails',
      () => {
        const r = makeHook({ [PN_A]: { [SOURCE]: phraseEntry }, [PN_B]: {} });
        failSaves();
        return r;
      },
      [SOURCE],
      PN_B,
      'Failed to save dictionaries during move',
    ],
  ])('throws without toasting when %s (I4)', async (_name, setup, sources, target, message) => {
    const result = setup();
    await act(async () => {
      await expect(result.current.moveEntries(PN_A, target, sources, 'B')).rejects.toThrow(message);
    });
    expect(toastCount() + vi.mocked(toast.success).mock.calls.length).toBe(0);
    expect(record).not.toHaveBeenCalled();
  });
});
