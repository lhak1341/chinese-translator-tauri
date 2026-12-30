/**
 * Scan gate: each IPC call that reads or writes saved data has one owner file.
 *
 * The owner is what validates the data, queues the write and refuses to save over a file that
 * failed to load. A second caller skips all three, and the loss is silent: the next save
 * replaces the user's file with a stale or empty copy.
 *
 * Every use has to be spelled `electronAPI.method`. An alias, a destructuring or a bracket would
 * hide a call from this scan, so those fail too.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tauriAPI from '../../tauriAPI';
import { productionSources, stripComments } from '../../test/sourceScan';

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const OWNERS: Partial<Record<keyof typeof tauriAPI, string>> = {
  loadConfiguration: 'utils/appConfig.ts',
  saveConfiguration: 'utils/appConfig.ts',
  loadAppearanceSettings: 'utils/appearanceConfig.ts',
  saveAppearanceSettings: 'utils/appearanceConfig.ts',
  loadTransformRules: 'utils/dictionary/TransformRuleBackend.ts',
  saveTransformRules: 'utils/dictionary/TransformRuleBackend.ts',
  loadBookRecords: 'utils/reader/records/BookRecordsBackend.ts',
  saveBookRecords: 'utils/reader/records/BookRecordsBackend.ts',
  loadIntentionalMarks: 'utils/dictionary/IntentionalMarksBackend.ts',
  saveIntentionalMarks: 'utils/dictionary/IntentionalMarksBackend.ts',
  loadDictionariesParallel: 'utils/dictionary/DictionaryBackend.ts',
  // These four run inside the Dictionary Store's queue, which these files hand them to.
  saveDictionary: 'components/dictionary/DictionaryContext.tsx',
  importDictionaries: 'components/dictionary/DictionaryContext.tsx',
  renameProperNounsDictionary: 'components/dictionary/DictionaryContext.tsx',
  restoreBackup: 'components/dictionary/BackupsDialog.tsx',
  rebuildEngineIndex: 'hooks/useEngineIndex.ts',
  recountWordsAtLaunch: 'hooks/useEngineIndex.ts',
  translateWithIndex: 'utils/reader/ReaderEngine.ts',
  openBook: 'utils/reader/BookOpening.ts',
};

const HIDDEN = '(alias, destructuring or bracket)';

/** What a source text reaches through the adapter: method names, or `HIDDEN` for a use without one. */
function adapterUses(source: string): string[] {
  const uses = stripComments(source).matchAll(/\belectronAPI\b(?:\s*[?!]?\s*\.\s*(\w+))?/g);
  return [...uses].map((use) => use[1] ?? HIDDEN);
}

const calls = productionSources(srcDir)
  .map((full) => ({
    file: path.relative(srcDir, full).split(path.sep).join('/'),
    methods: adapterUses(readFileSync(full, 'utf8')),
  }))
  // The adapter itself installs the global.
  .filter(({ file }) => file !== 'tauriAPI.ts');

describe('owners of the IPC calls that touch saved data', () => {
  it.each([
    ['a direct call', 'await window.electronAPI.saveBookRecords(records);'],
    ['a call over two lines', 'window.electronAPI\n  .saveBookRecords(records);'],
    ['an optional call', 'window.electronAPI?.saveBookRecords(records);'],
    ['a non-null call', 'window.electronAPI!.saveBookRecords(records);'],
  ])('sees %s', (_spelling, source) => {
    expect(adapterUses(source)).toEqual(['saveBookRecords']);
  });

  it.each([
    ['a destructured call', 'const { saveBookRecords } = window.electronAPI;'],
    ['a bracketed call', "window.electronAPI['saveBookRecords'](records);"],
    ['an aliased API', 'const api = window.electronAPI;'],
  ])('refuses %s', (_spelling, source) => {
    expect(adapterUses(source)).toEqual([HIDDEN]);
  });

  it('ignores a comment, and a function of the same name', () => {
    expect(adapterUses('// window.electronAPI.saveBookRecords(records)')).toEqual([]);
    expect(adapterUses('saveBookRecords(records);')).toEqual([]);
  });

  it('production code hides no use of the adapter', () => {
    const hidden = calls.filter(({ methods }) => methods.includes(HIDDEN)).map(({ file }) => file);
    expect(hidden, 'write window.electronAPI.method(...) at the call').toEqual([]);
  });

  it('every load and save has an owner', () => {
    const unowned = Object.keys(tauriAPI).filter(
      (method) => /^(load|save)[A-Z]/.test(method) && !(method in OWNERS)
    );
    expect(unowned, 'name the one file that may call it in OWNERS').toEqual([]);
  });

  it.each(Object.entries(OWNERS))('%s is called by %s alone', (method, owner) => {
    const callers = calls.filter(({ methods }) => methods.includes(method)).map(({ file }) => file);
    expect(
      callers,
      `go through ${owner}: it validates, queues and refuses to save over an unread file`
    ).toEqual([owner]);
  });
});
