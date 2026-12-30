import { describe, expect, test, beforeEach, vi } from 'vitest';
import {
  loadBookRecords,
  transformRecords,
  readSettledRecords,
  invalidateBookRecords,
  setReadingPosition,
  setChapterOutline,
  setManualChapterPattern,
  setBookBinding,
  dismissCandidate,
  dismissCandidates,
  restoreCandidate,
  setOmissions,
  renameInBookRecords,
  addToDictionarySets,
  setBookDictionarySet,
  recordBookOpened,
} from '../BookRecordsBackend';
import { READER_ANSWER_FIELDS } from '../BookRecord';
import type { BookRecords } from '../../../../types/ReaderTypes';
import { makeBookRecord } from './bookRecordFixture';
import { installFakeAppFile } from '../../../../test/fakeAppFile';

beforeEach(() => {
  invalidateBookRecords();
  global.window.electronAPI = {} as unknown as typeof window.electronAPI;
  installFakeAppFile({ load: 'loadBookRecords', save: 'saveBookRecords' }, {});
});

describe('loadBookRecords', () => {
  test('returns the persisted records on success', async () => {
    const record = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: record } });
    expect(await loadBookRecords()).toEqual({ records: { fp1: record }, droppedCount: 0 });
  });

  test('caches after the first successful load — does not call IPC again', async () => {
    const loadFn = vi.fn().mockResolvedValue({ success: true, data: {} });
    window.electronAPI.loadBookRecords = loadFn;

    await loadBookRecords();
    await loadBookRecords();

    expect(loadFn).toHaveBeenCalledTimes(1);
  });

  test('drops a malformed record and reports it in droppedCount, keeping valid siblings', async () => {
    window.electronAPI.loadBookRecords = vi.fn().mockResolvedValue({
      success: true,
      data: { fp1: makeBookRecord(), '': makeBookRecord({ fingerprint: 'ignored' }) },
    });

    const { records, droppedCount } = await loadBookRecords();

    expect(Object.keys(records)).toEqual(['fp1']);
    expect(droppedCount).toBe(1);
  });
});

/** Replace every record with `records` — the plainest transform, standing in for a save. */
function replaceWith(records: BookRecords) {
  return transformRecords(() => ({ records, result: undefined }));
}

describe('transformRecords', () => {
  test('saves what the transform returns via IPC and updates the cache', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    const records = { fp1: makeBookRecord() };
    await replaceWith(records);

    expect(saveFn).toHaveBeenCalledWith(records);
    expect(await loadBookRecords()).toEqual({ records, droppedCount: 0 });
  });

  test('hands the transform the current records and returns its result', async () => {
    const record = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: record } });

    const seen = await transformRecords((records) => ({
      records,
      result: Object.keys(records),
    }));

    expect(seen).toEqual(['fp1']);
  });

  test('returning the same records saves nothing', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await transformRecords((records) => ({ records, result: undefined }));

    expect(saveFn).not.toHaveBeenCalled();
  });

  test('throws when the save fails', async () => {
    window.electronAPI.saveBookRecords = vi
      .fn()
      .mockResolvedValue({ success: false, error: 'disk full' });
    await expect(replaceWith({})).rejects.toThrow('disk full');
  });
});

describe('readSettledRecords', () => {
  test('waits for a write queued before it', async () => {
    let releaseSave!: () => void;
    window.electronAPI.saveBookRecords = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseSave = () => resolve({ success: true });
        })
    );
    const written = { fp1: makeBookRecord({ position: { line: 7, fraction: 0 } }) };
    const write = replaceWith(written);
    const read = readSettledRecords();

    await new Promise((r) => setTimeout(r, 0));
    releaseSave();

    await write;
    expect(await read).toEqual(written);
  });
});

describe('setReadingPosition', () => {
  test('preserves every cached field while updating only the position', async () => {
    const existing = makeBookRecord({ position: null, title: 'Kept Title' });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setReadingPosition('fp1', { line: 5, fraction: 0.5 });

    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, position: { line: 5, fraction: 0.5 } },
    });
  });

  test('skips silently when no record exists yet for the fingerprint', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setReadingPosition('missing-fp', { line: 5, fraction: 0.5 });

    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('setChapterOutline', () => {
  test('persists a freshly-elected outline, preserving every other field', async () => {
    const existing = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    const outline = {
      pattern: 'chapter' as const,
      candidates: [{ pattern: 'chapter' as const, hitCount: 800, medianGap: 60, regularity: 1 }],
    };
    await setChapterOutline('fp1', outline);

    expect(saveFn).toHaveBeenCalledWith({ fp1: { ...existing, chapterOutline: outline } });
  });

  test('skips silently when no record exists yet for the fingerprint', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setChapterOutline('missing-fp', { pattern: null, candidates: [] });

    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('setManualChapterPattern', () => {
  test('persists an override, preserving every other field', async () => {
    const existing = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setManualChapterPattern('fp1', 'volume');

    expect(saveFn).toHaveBeenCalledWith({ fp1: { ...existing, manualChapterPattern: 'volume' } });
  });

  test('clearing the override persists null', async () => {
    const existing = makeBookRecord({ manualChapterPattern: 'volume' });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setManualChapterPattern('fp1', null);

    expect(saveFn).toHaveBeenCalledWith({ fp1: { ...existing, manualChapterPattern: null } });
  });

  test('skips silently when no record exists yet for the fingerprint', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setManualChapterPattern('missing-fp', 'chapter');

    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('setBookBinding', () => {
  test('persists a bound fiction dictionary, preserving every other field', async () => {
    const existing = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setBookBinding('fp1', { fictionDictionary: 'properNouns-f_TapDo' });

    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, binding: { fictionDictionary: 'properNouns-f_TapDo' } },
    });
  });

  test('persists "no fiction dictionary" as an answer, not as an absent binding', async () => {
    const existing = makeBookRecord();
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setBookBinding('fp1', { fictionDictionary: null });

    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, binding: { fictionDictionary: null } },
    });
  });

  test('skips silently when no record exists yet for the fingerprint', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setBookBinding('missing-fp', { fictionDictionary: null });

    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('setOmissions', () => {
  test("replaces the book's list and keeps the rest of its record", async () => {
    const existing = makeBookRecord({ omissions: ['old'], position: { line: 9, fraction: 0 } });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await setOmissions('fp1', ['@黄色小说/class12/1.html']);

    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, omissions: ['@黄色小说/class12/1.html'] },
    });
  });
});

describe('dismissCandidate and restoreCandidate', () => {
  function recordsWith(dismissedCandidates: string[]) {
    const existing = makeBookRecord({ dismissedCandidates });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;
    return { existing, saveFn };
  }

  test('a dismiss adds the name in sorted order in one write, touching nothing else', async () => {
    const { existing, saveFn } = recordsWith(['云梦泽']);

    await dismissCandidate('fp1', '滕青山');

    expect(saveFn).toHaveBeenCalledOnce();
    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, dismissedCandidates: ['云梦泽', '滕青山'].sort() },
    });
  });

  test('a batch dismiss adds every new name, sorted and unique, in one write', async () => {
    const { existing, saveFn } = recordsWith(['云梦泽']);

    await dismissCandidates('fp1', ['滕青山', '云梦泽', '滕青山', '赵六']);

    expect(saveFn).toHaveBeenCalledOnce();
    expect(saveFn).toHaveBeenCalledWith({
      fp1: { ...existing, dismissedCandidates: ['云梦泽', '滕青山', '赵六'].sort() },
    });
  });

  test('a batch of names already dismissed saves nothing', async () => {
    const { saveFn } = recordsWith(['云梦泽', '滕青山'].sort());
    await dismissCandidates('fp1', ['滕青山', '云梦泽']);
    expect(saveFn).not.toHaveBeenCalled();
  });

  test('dismissing a name already dismissed saves nothing', async () => {
    const { saveFn } = recordsWith(['滕青山']);
    await dismissCandidate('fp1', '滕青山');
    expect(saveFn).not.toHaveBeenCalled();
  });

  test('a restore removes the name; restoring one not dismissed saves nothing', async () => {
    const { existing, saveFn } = recordsWith(['云梦泽', '滕青山'].sort());

    await restoreCandidate('fp1', '云梦泽');
    expect(saveFn).toHaveBeenCalledWith({ fp1: { ...existing, dismissedCandidates: ['滕青山'] } });

    saveFn.mockClear();
    await restoreCandidate('fp1', '不在');
    expect(saveFn).not.toHaveBeenCalled();
  });

  test('skips silently when no record exists yet for the fingerprint', async () => {
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;
    await dismissCandidate('missing-fp', '滕青山');
    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('renameInBookRecords, a fiction rename', () => {
  test('rewrites every record bound to the old name, and only the binding', async () => {
    const boundA = makeBookRecord({
      fingerprint: 'fpA',
      binding: { fictionDictionary: 'properNouns-f_Old' },
      position: { line: 12, fraction: 0.25 },
    });
    const boundB = makeBookRecord({
      fingerprint: 'fpB',
      binding: { fictionDictionary: 'properNouns-f_Old' },
    });
    const other = makeBookRecord({
      fingerprint: 'fpC',
      binding: { fictionDictionary: 'properNouns-f_Other' },
    });
    const unanswered = makeBookRecord({ fingerprint: 'fpD', binding: null });
    window.electronAPI.loadBookRecords = vi.fn().mockResolvedValue({
      success: true,
      data: { fpA: boundA, fpB: boundB, fpC: other, fpD: unanswered },
    });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await renameInBookRecords('properNouns-f_Old', 'properNouns-f_New');

    expect(saveFn).toHaveBeenCalledWith({
      fpA: { ...boundA, binding: { fictionDictionary: 'properNouns-f_New' } },
      fpB: { ...boundB, binding: { fictionDictionary: 'properNouns-f_New' } },
      fpC: other,
      fpD: unanswered,
    });
  });

  test('writes nothing when no record is bound to the old name', async () => {
    window.electronAPI.loadBookRecords = vi.fn().mockResolvedValue({
      success: true,
      data: { fpC: makeBookRecord({ binding: { fictionDictionary: 'properNouns-f_Other' } }) },
    });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await renameInBookRecords('properNouns-f_Old', 'properNouns-f_New');

    expect(saveFn).not.toHaveBeenCalled();
  });
});

describe('renameInBookRecords, a promotion', () => {
  test('answers "none" for every record bound to it, leaving the rest alone', async () => {
    const bound = makeBookRecord({
      fingerprint: 'fpA',
      binding: { fictionDictionary: 'properNouns-f_Old' },
    });
    const other = makeBookRecord({
      fingerprint: 'fpC',
      binding: { fictionDictionary: 'properNouns-f_Other' },
    });
    const unanswered = makeBookRecord({ fingerprint: 'fpD', binding: null });
    window.electronAPI.loadBookRecords = vi.fn().mockResolvedValue({
      success: true,
      data: { fpA: bound, fpC: other, fpD: unanswered },
    });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await renameInBookRecords('properNouns-f_Old', 'properNouns-_Old');

    // `{ fictionDictionary: null }`, never `null`: the book answered, so no offer returns.
    // A book with no set saved starts from `properNouns` only, then keeps the promoted names.
    expect(saveFn).toHaveBeenCalledWith({
      fpA: {
        ...bound,
        binding: { fictionDictionary: null },
        dictionarySet: {
          activeProperNouns: ['properNouns', 'properNouns-_Old'],
          defaultQuickAddDictionary: null,
        },
      },
      fpC: other,
      fpD: unanswered,
    });
  });

  test("adds the promoted dictionary to a saved set once, keeping the set's default", async () => {
    const set = {
      activeProperNouns: ['properNouns', 'properNouns-_TuTien'],
      defaultQuickAddDictionary: 'properNouns-_TuTien',
    };
    const bound = makeBookRecord({
      fingerprint: 'fpA',
      binding: { fictionDictionary: 'properNouns-f_Old' },
      dictionarySet: set,
    });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fpA: bound } });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;

    await renameInBookRecords('properNouns-f_Old', 'properNouns-_Old');

    expect(saveFn.mock.calls[0][0].fpA.dictionarySet).toEqual({
      activeProperNouns: ['properNouns', 'properNouns-_TuTien', 'properNouns-_Old'],
      defaultQuickAddDictionary: 'properNouns-_TuTien',
    });
  });
});

describe('dictionary sets in book records', () => {
  function install(records: Record<string, ReturnType<typeof makeBookRecord>>) {
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: records });
    const saveFn = vi.fn().mockResolvedValue({ success: true });
    window.electronAPI.saveBookRecords = saveFn;
    return saveFn;
  }
  const withTheme = makeBookRecord({
    fingerprint: 'fpA',
    dictionarySet: {
      activeProperNouns: ['properNouns', 'properNouns-_Old'],
      defaultQuickAddDictionary: 'properNouns-_Old',
    },
  });
  const without = makeBookRecord({
    fingerprint: 'fpB',
    dictionarySet: { activeProperNouns: ['properNouns'], defaultQuickAddDictionary: null },
  });
  const unsaved = makeBookRecord({ fingerprint: 'fpC', dictionarySet: null });

  test("setBookDictionarySet replaces the one record's set", async () => {
    const saveFn = install({ fpA: withTheme, fpB: without });
    const next = { activeProperNouns: ['properNouns-_X'], defaultQuickAddDictionary: null };

    await setBookDictionarySet('fpB', next);

    expect(saveFn).toHaveBeenCalledWith({
      fpA: withTheme,
      fpB: { ...without, dictionarySet: next },
    });
  });

  test('a rename is carried into every set that names it, list and default', async () => {
    const saveFn = install({ fpA: withTheme, fpB: without, fpC: unsaved });

    await renameInBookRecords('properNouns-_Old', 'properNouns-_New');

    expect(saveFn).toHaveBeenCalledWith({
      fpA: {
        ...withTheme,
        dictionarySet: {
          activeProperNouns: ['properNouns', 'properNouns-_New'],
          defaultQuickAddDictionary: 'properNouns-_New',
        },
      },
      fpB: without,
      fpC: unsaved,
    });
  });

  test('a demoted dictionary leaves every set, and a default it was falls back to none', async () => {
    const saveFn = install({ fpA: withTheme, fpB: without, fpC: unsaved });

    await renameInBookRecords('properNouns-_Old', 'properNouns-f_Old');

    expect(saveFn).toHaveBeenCalledWith({
      fpA: {
        ...withTheme,
        dictionarySet: { activeProperNouns: ['properNouns'], defaultQuickAddDictionary: null },
      },
      fpB: without,
      fpC: unsaved,
    });
  });

  test('writes nothing when no set names the dictionary', async () => {
    const saveFn = install({ fpB: without, fpC: unsaved });

    await renameInBookRecords('properNouns-_Old', 'properNouns-f_Old');
    await renameInBookRecords('properNouns-_Old', 'properNouns-_New');

    expect(saveFn).not.toHaveBeenCalled();
  });

  test("keeping books reading a dictionary adds it to just those books' sets, an unsaved one from the default", async () => {
    const saveFn = install({ fpA: withTheme, fpB: without, fpC: unsaved });

    await addToDictionarySets('properNouns-_Old', ['fpA', 'fpB', 'fpC']);

    expect(saveFn).toHaveBeenCalledWith({
      fpA: withTheme,
      fpB: {
        ...without,
        dictionarySet: {
          activeProperNouns: ['properNouns', 'properNouns-_Old'],
          defaultQuickAddDictionary: null,
        },
      },
      fpC: {
        ...unsaved,
        dictionarySet: {
          activeProperNouns: ['properNouns', 'properNouns-_Old'],
          defaultQuickAddDictionary: null,
        },
      },
    });

    saveFn.mockClear();
    await addToDictionarySets('properNouns-_New', ['fpB']);
    const saved = saveFn.mock.calls[0][0] as BookRecords;
    expect(saved.fpB.dictionarySet?.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-_Old',
      'properNouns-_New',
    ]);
    expect(saved.fpA).toEqual(withTheme);
    expect(saved.fpC.dictionarySet?.activeProperNouns).toEqual(['properNouns', 'properNouns-_Old']);
  });

  test('writes nothing when every book named already reads it', async () => {
    const saveFn = install({ fpA: withTheme, fpB: without });

    await addToDictionarySets('properNouns-_Old', ['fpA', 'gone']);

    expect(saveFn).not.toHaveBeenCalled();
  });
});

// One non-default value per reader answer. Typed against the field list, so an answer
// added to READER_ANSWER_FIELDS without a sample here fails the table below.
const ANSWER_SAMPLES = {
  position: { line: 77, fraction: 0.5 },
  manualChapterPattern: 'volume',
  binding: { fictionDictionary: 'properNouns-f_TapDo' },
  dictionarySet: {
    activeProperNouns: ['properNouns', 'properNouns-_TuTien'],
    defaultQuickAddDictionary: 'properNouns-_TuTien',
  },
  dismissedCandidates: ['滕青山'],
  omissions: ['@黄色小说/class12/1.html'],
} as const;

describe('recordBookOpened', () => {
  test.each(READER_ANSWER_FIELDS)(
    'a reopen never overwrites the reader answer %s',
    async (field) => {
      expect(ANSWER_SAMPLES).toHaveProperty(field);
      const existing = makeBookRecord({ [field]: ANSWER_SAMPLES[field] });
      window.electronAPI.loadBookRecords = vi
        .fn()
        .mockResolvedValue({ success: true, data: { fp1: existing } });

      const record = await recordBookOpened('fp1', {
        title: 'New Title',
        lastKnownPath: 'renamed.txt',
        lineCount: 600,
        encodingLabel: 'UTF-8',
        sizeBytes: 200,
        modifiedMs: 2000,
      });

      expect(record[field]).toEqual(ANSWER_SAMPLES[field]);
      expect(record.lineCount).toBe(600);
    }
  );

  test('creates a fresh record with position: null when none existed', async () => {
    const record = await recordBookOpened('fp1', {
      title: 'Novel',
      lastKnownPath: 'novel.txt',
      lineCount: 500,
      encodingLabel: 'GBK',
      sizeBytes: 100,
      modifiedMs: 1000,
    });

    expect(record).toEqual(makeBookRecord());
  });

  test('preserves an existing position while refreshing cached fields', async () => {
    const existing = makeBookRecord({ position: { line: 99, fraction: 0.1 }, title: 'Old Title' });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });

    const record = await recordBookOpened('fp1', {
      title: 'New Title',
      lastKnownPath: 'novel.txt',
      lineCount: 500,
      encodingLabel: 'GBK',
      sizeBytes: 100,
      modifiedMs: 1001,
    });

    expect(record.position).toEqual({ line: 99, fraction: 0.1 });
    expect(record.title).toBe('New Title');
  });

  test('preserves an existing binding while refreshing cached fields', async () => {
    const existing = makeBookRecord({ binding: { fictionDictionary: null } });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });

    const record = await recordBookOpened('fp1', {
      title: 'New Title',
      lastKnownPath: 'renamed.txt',
      lineCount: 500,
      encodingLabel: 'GBK',
      sizeBytes: 100,
      modifiedMs: 1001,
    });

    // The answer "no fiction dictionary" must survive a reopen, or the offer comes back.
    expect(record.binding).toEqual({ fictionDictionary: null });
  });

  test('preserves an existing chapter outline and manual override while refreshing cached fields', async () => {
    const outline = {
      pattern: 'chapter' as const,
      candidates: [{ pattern: 'chapter' as const, hitCount: 800, medianGap: 60, regularity: 1 }],
    };
    const existing = makeBookRecord({ chapterOutline: outline, manualChapterPattern: 'volume' });
    window.electronAPI.loadBookRecords = vi
      .fn()
      .mockResolvedValue({ success: true, data: { fp1: existing } });

    const record = await recordBookOpened('fp1', {
      title: 'New Title',
      lastKnownPath: 'novel.txt',
      lineCount: 500,
      encodingLabel: 'GBK',
      sizeBytes: 100,
      modifiedMs: 1001,
    });

    expect(record.chapterOutline).toEqual(outline);
    expect(record.manualChapterPattern).toBe('volume');
  });
});

describe('write coalescing', () => {
  test("transformRecords serializes concurrent writers — the second sees the first's result", async () => {
    let stored: Record<string, unknown> = {};
    window.electronAPI.loadBookRecords = vi.fn(async () => ({ success: true, data: stored }));
    window.electronAPI.saveBookRecords = vi.fn(async (records: Record<string, unknown>) => {
      stored = records;
      return { success: true };
    });

    // Both "writers" start from an empty map concurrently. Without the lock, the second
    // read-modify-write would read the map before the first writer's save landed and
    // clobber it — one of the two keys would be lost.
    await Promise.all([
      transformRecords((records) => ({
        records: { ...records, fp1: makeBookRecord({ fingerprint: 'fp1' }) },
        result: undefined,
      })),
      transformRecords((records) => ({
        records: { ...records, fp2: makeBookRecord({ fingerprint: 'fp2' }) },
        result: undefined,
      })),
    ]);

    expect(Object.keys(stored).sort()).toEqual(['fp1', 'fp2']);
  });
});
