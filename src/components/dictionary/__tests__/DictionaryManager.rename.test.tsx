/**
 * The Dictionary tab while its selected dictionary is renamed or moved between tiers (from the
 * Configuration tab, with this one mounted): the real provider, Dictionary Store, workspace and
 * config, over a fake disk.
 */
import React from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import DictionaryManager from '../DictionaryManager';
import { DictionaryProvider, useDictionary } from '../DictionaryContext';
import { VisibleTabProvider } from '../../VisibleTabContext';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';
import {
  forgetRecentMoveTargets,
  getRecentMoveTargets,
  rememberMoveTarget,
} from '../../../utils/dictionary/RecentMoveTargets';
import { loadAppConfig } from '../../../utils/appConfig';
import type { DictionaryData } from '../../../types/DictionaryTypes';

let files: Record<string, DictionaryData>;
let config: ReturnType<typeof installFakeConfigDisk>;

vi.mock(import('../../../utils/toast'), () => ({
  default: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } as never,
}));
vi.mock(import('../../BookBindingContext'), () => ({
  // No book open.
  useBookBindingSelector: ((select: (snapshot: unknown) => unknown) =>
    select({ openBook: null, binding: null, missingFictionDictionary: null })) as never,
  useBookBindingActions: () => ({ loadQuickAddView: async () => null }) as never,
}));
vi.mock(import('../DictionaryTypes'), async (importOriginal) => ({
  ...(await importOriginal()),
  getDictionaryTypes: async () =>
    Object.fromEntries(
      Object.keys(files).map((id) => [id, { id, label: id, description: '', data: null }])
    ),
}));
vi.mock(import('../../../utils/dictionary/DictionaryBackend'), async (importOriginal) => ({
  ...(await importOriginal()),
  loadAllDictionaries: async (ids: string[]) => ({
    loadedDictionaries: Object.fromEntries(ids.map((id) => [id, structuredClone(files[id] ?? {})])),
    stillFailedIds: [],
    total: ids.length,
  }),
}));

const OLD = 'properNouns-_Old';
const NEW = 'properNouns-f_New';

let dictionary: ReturnType<typeof useDictionary>;
/** Each render's selection, and whether the list then held it. */
let selections: string[];
function Probe(): null {
  dictionary = useDictionary();
  const { selectedDictionary, dictionaryTypes, isLoading } = dictionary;
  if (!isLoading) {
    selections.push(selectedDictionary + (dictionaryTypes[selectedDictionary] ? '' : ' (gone)'));
  }
  return null;
}

async function rename(): Promise<void> {
  await act(async () => {
    await dictionary.renameDictionaryFiles(OLD, NEW);
  });
}

beforeEach(async () => {
  const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });
  files = {
    properNouns: { 张三: entry('Trương Tam') },
    [OLD]: { 张三: entry('Trương Ba') },
  };
  selections = [];
  forgetRecentMoveTargets();
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    loadBookRecords: async () => ({ success: true, data: {} }),
    loadIntentionalMarks: async () => ({ success: true, data: {} }),
    renameProperNounsDictionary: async (oldId: string, newId: string) => {
      files[newId] = files[oldId];
      delete files[oldId];
      const { raw } = config.disk;
      raw.activeProperNouns = (raw.activeProperNouns as string[]).map((id) =>
        id === oldId ? newId : id
      );
      return { success: true };
    },
  };
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  config = installFakeConfigDisk({
    activeProperNouns: ['properNouns', OLD],
    lastSelectedDictionary: OLD,
  });
  render(
    <VisibleTabProvider initialTab="dictionary">
      <DictionaryProvider>
        <Probe />
        <DictionaryManager isActive />
      </DictionaryProvider>
    </VisibleTabProvider>
  );
  await waitFor(() => expect(dictionary.selectedDictionary).toBe(OLD));
  selections = [];
});

describe('the selected dictionary is renamed', () => {
  test('the tab stays on it, and saves it as the last one selected', async () => {
    await rename();

    expect(dictionary.selectedDictionary).toBe(NEW);
    // Never through another dictionary, or with a selection the list does not hold.
    expect(new Set(selections)).toEqual(new Set([NEW]));
    await waitFor(() => expect(config.disk.raw.lastSelectedDictionary).toBe(NEW));
  });

  test('the workspace stays open', async () => {
    await act(async () => {
      fireEvent.keyDown(window, { key: '7', code: 'Digit7', metaKey: true });
    });
    const families = () => screen.queryByRole('group', { name: 'Move family' });
    await waitFor(() => expect(families()).toBeInTheDocument());

    await rename();

    expect(dictionary.selectedDictionary).toBe(NEW);
    expect(families()).toBeInTheDocument();

    // Choosing another dictionary in the selector still leaves it.
    const trigger = screen.getByRole('combobox', { name: 'Dictionary' });
    const user = userEvent.setup();
    act(() => trigger.focus());
    await user.keyboard('{ArrowDown}');
    await user.click(await screen.findByRole('option', { name: 'properNouns' }));
    await waitFor(() => expect(families()).not.toBeInTheDocument());
    expect(dictionary.selectedDictionary).toBe('properNouns');
  });
});

test('config is read again after a rename, not from the copy cached before Rust rewrote it', async () => {
  expect((await loadAppConfig()).engine.activeProperNouns).toContain(OLD);

  await rename();

  expect((await loadAppConfig()).engine.activeProperNouns).toEqual(['properNouns', NEW]);
});

test("the picker's recent targets keep a renamed dictionary in its place", async () => {
  rememberMoveTarget(OLD);
  rememberMoveTarget('properNouns');

  await rename();

  expect(getRecentMoveTargets()).toEqual(['properNouns', NEW]);
});
