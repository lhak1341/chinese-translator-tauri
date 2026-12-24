/**
 * One rule across the five JSON files the app keeps (architecture review 2026-09-29,
 * candidate #4 grilling): a file that failed to load is never saved over.
 *
 * Every loader used to turn `{ success: false }` into "no data" — `{}`, `[]` or defaults —
 * and cache it, so the next read-modify-write replaced the whole file with that emptiness:
 * every reading position and binding, the active dictionaries, every Transform Rule.
 *
 * The protocol itself (not cached, refusal lifts once a load succeeds) is tested once in
 * `appFile.test.ts`. What stays here is each file's wiring through its own public functions:
 * that it is an App File at all, and which failed-read behavior it chose.
 */
import { describe, test, expect, beforeEach, vi } from 'vitest';
import {
  loadBookRecords,
  invalidateBookRecords,
  setReadingPosition,
  dismissCandidate,
} from '../reader/records/BookRecordsBackend';
import { reconcileLibraryScan } from '../reader/records/ReconcileLibrary';
import { loadAppConfig, saveAppConfig, invalidateAppConfig } from '../appConfig';
import {
  loadTransformRules,
  commitRuleChange,
  invalidateTransformRules,
} from '../dictionary/TransformRuleBackend';
import {
  DEFAULT_APPEARANCE,
  loadAppearanceConfig,
  saveAppearanceConfig,
  invalidateAppearanceConfig,
} from '../appearanceConfig';
import {
  invalidateIntentionalMarks,
  loadIntentionalMarks,
  markIntentional,
  renameMarkedDictionary,
} from '../dictionary/IntentionalMarksBackend';
import { intentionalMark } from '../dictionary/IntentionalMarks';

const failed = { success: false, error: 'Invalid JSON format in config file' };

let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  invalidateBookRecords();
  invalidateAppConfig();
  invalidateTransformRules();
  invalidateAppearanceConfig();
  invalidateIntentionalMarks();
  api = {
    loadBookRecords: vi.fn().mockResolvedValue(failed),
    saveBookRecords: vi.fn().mockResolvedValue({ success: true }),
    loadConfiguration: vi.fn().mockResolvedValue(failed),
    saveConfiguration: vi.fn().mockResolvedValue({ success: true }),
    loadTransformRules: vi.fn().mockResolvedValue(failed),
    saveTransformRules: vi.fn().mockResolvedValue({ success: true }),
    loadAppearanceSettings: vi.fn().mockResolvedValue(failed),
    saveAppearanceSettings: vi.fn().mockResolvedValue({ success: true }),
    loadIntentionalMarks: vi.fn().mockResolvedValue(failed),
    saveIntentionalMarks: vi.fn().mockResolvedValue({ success: true }),
  };
  global.window.electronAPI = api as unknown as typeof window.electronAPI;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('books.json', () => {
  test('a failed load throws', async () => {
    await expect(loadBookRecords()).rejects.toThrow(/not saving over it/);
  });

  test('a write after a failed load saves nothing', async () => {
    await expect(setReadingPosition('fp1', { line: 3, fraction: 0 })).rejects.toThrow();
    expect(api.saveBookRecords).not.toHaveBeenCalled();
  });

  test('a dismiss after a failed load saves nothing', async () => {
    await expect(dismissCandidate('fp1', '滕青山')).rejects.toThrow(/not saving over it/);
    expect(api.saveBookRecords).not.toHaveBeenCalled();
  });

  test('a rescan after a failed load saves nothing', async () => {
    const fingerprint = vi.fn();
    await expect(
      reconcileLibraryScan(
        [{ fileName: 'a.txt', title: 'a', sizeBytes: 1, modifiedMs: 1 }],
        null,
        fingerprint
      )
    ).rejects.toThrow();
    expect(api.saveBookRecords).not.toHaveBeenCalled();
  });
});

describe('config.json', () => {
  test('a failed load still hands the app its defaults, but they are not saved over the file', async () => {
    const config = await loadAppConfig();
    expect(config.engine.activeProperNouns).toEqual(['properNouns']);

    await expect(saveAppConfig({ session: { lastSelectedDictionary: 'phrases' } })).rejects.toThrow(
      /not saving over it/
    );
    expect(api.saveConfiguration).not.toHaveBeenCalled();
  });
});

describe('transform-rules.json', () => {
  test('a failed load throws, and a save refuses', async () => {
    await expect(loadTransformRules()).rejects.toThrow();
    await expect(commitRuleChange(() => [])).rejects.toThrow(/not saving over it/);
    expect(api.saveTransformRules).not.toHaveBeenCalled();
  });
});

describe('appearance.json', () => {
  test('a failed load hands back defaults, but a save refuses', async () => {
    expect(await loadAppearanceConfig()).toEqual(DEFAULT_APPEARANCE);
    await expect(saveAppearanceConfig(DEFAULT_APPEARANCE)).rejects.toThrow(/not saving over it/);
    expect(api.saveAppearanceSettings).not.toHaveBeenCalled();
  });
});

describe('intentional-duplicates.json', () => {
  test('a failed load reads as no marks, but neither a mark nor a rename is saved over it', async () => {
    expect(await loadIntentionalMarks()).toEqual({ marks: [] });
    const mark = intentionalMark('lexical', '张三', ['properNouns', 'properNouns-_Theme']);
    await expect(markIntentional(mark)).rejects.toThrow(/not saving over it/);
    await expect(renameMarkedDictionary('properNouns-_Theme', 'properNouns-_T')).rejects.toThrow(
      /not saving over it/
    );
    expect(api.saveIntentionalMarks).not.toHaveBeenCalled();
  });
});
