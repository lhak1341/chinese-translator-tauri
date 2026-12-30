/**
 * The message for an added entry that is not used where its text was selected: from the opened Add
 * to the toast, over the real Dictionary Store and index sync, so that the question is asked after
 * the rebuild from that very save. What the message says is `AddedEntryUse.test.ts`'s.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';
import { createDictionaryStore } from '../../components/dictionary/DictionaryStore';
import { planAdd } from '../../utils/dictionary/DictionaryEdit';
import { createEngineIndexSync } from '../../utils/dictionary/EngineIndexSync';
import {
  getEngineIndexVersion,
  publishEngineIndexVersion,
} from '../../utils/dictionary/EngineIndexVersion';
import type { SelectedPlace } from '../../utils/highlighting/SelectionMapping';
import type { WhatWon } from '../../utils/reader/ReaderEngine';

const actions = vi.hoisted(() => ({ current: {} as object }));
vi.mock(import('../../components/dictionary/DictionaryContext'), () => ({
  useDictionaryActions: () => actions.current as never,
}));
vi.mock(import('../../components/BookBindingContext'), () => ({
  useBookBindingActions: () => ({ loadQuickAddView: async () => null }) as never,
}));
vi.mock(import('../../components/dictionary/DictionaryEntry'), () => ({ default: () => null }));
const toast = vi.hoisted(() => ({ warning: vi.fn(), error: vi.fn() }));
vi.mock(import('../../utils/toast'), () => ({ default: toast as never }));

import { useDictionaryModals } from '../useDictionaryModals';

const PLACE: SelectedPlace = { text: '他出现在', start: 1, end: 3 };
const SAVED = { dictionaryId: 'phrases', source: '出现' };
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));

/** The index a question was asked over, per call. */
const askedAt: number[] = [];
const whatWon = vi.fn<WhatWon>();
let finishRebuild: () => void;
let rebuildFails: boolean;
let stop: () => void;

function setup() {
  const store = createDictionaryStore({
    listDictionaries: async () => ({ phrases: { label: 'Phrases' } }) as never,
    listBuiltIn: () => ({}),
    load: async () => ({ loadedDictionaries: { phrases: {} }, stillFailedIds: [], total: 1 }),
    save: async () => ({ success: true }),
    importFiles: async () => ({ success: true }),
    renameFiles: async () => ({ success: true }),
  });
  let version = getEngineIndexVersion();
  const sync = createEngineIndexSync({
    onSaved: store.onSaved,
    onRename: store.onRename,
    betweenWrites: store.betweenWrites,
    rebuild: () =>
      new Promise((resolve, reject) => {
        finishRebuild = () =>
          rebuildFails
            ? reject(new Error('no index'))
            : resolve({ indexVersion: (version += 1), unread: [], countError: null });
      }),
    onBuilt: publishEngineIndexVersion,
    onFailed: () => {},
    recountAtLaunch: async () => {},
  });
  stop = sync.open();
  actions.current = {
    getDictionarySnapshot: store.getSnapshot,
    betweenWrites: store.betweenWrites,
  };
  const view = renderHook(() => useDictionaryModals({ translatePreview: async () => '', whatWon }));

  /** The form's save: the commit, then what it tells the dialog. */
  const add = async (place?: SelectedPlace, translation = 'xuất hiện') => {
    await act(() => view.result.current.handlers.quickAddPhrase('出现', place));
    const form = (view.result.current.dialog as ReactElement<{ children: ReactElement }>).props
      .children as ReactElement<{ onSaved?: (saved: typeof SAVED, written: boolean) => void }>;
    const result = await store.commit((d) =>
      planAdd(d, SAVED.dictionaryId, SAVED.source, translation)
    );
    form.props.onSaved?.(SAVED, result.status === 'ok' && result.edit.changes.length > 0);
    await settle();
  };
  return { ...view, store, sync, add };
}

/** With the first index built. */
async function ready() {
  const h = setup();
  await h.store.loadAll();
  h.sync.setActive(['properNouns']);
  await settle();
  finishRebuild();
  await settle();
  return h;
}

beforeEach(() => {
  rebuildFails = false;
  askedAt.length = 0;
  toast.warning.mockReset();
  whatWon.mockReset().mockImplementation(async () => {
    askedAt.push(getEngineIndexVersion());
    return 'Saved, but “出现在” won';
  });
});
afterEach(() => stop());

test('asks once the index holds the entry, and shows what won', async () => {
  const { add } = await ready();
  const before = getEngineIndexVersion();
  await add(PLACE);
  expect(whatWon).not.toHaveBeenCalled();

  finishRebuild();
  await settle();
  expect(whatWon).toHaveBeenCalledExactlyOnceWith(SAVED, PLACE);
  expect(askedAt).toEqual([before + 1]);
  expect(toast.warning).toHaveBeenCalledExactlyOnceWith('Saved, but “出现在” won');
});

test('asks for an entry that was stored just so already, though no rebuild follows', async () => {
  const { add } = await ready();
  await add();
  finishRebuild();
  await settle();
  const before = getEngineIndexVersion();

  await add(PLACE);
  expect(getEngineIndexVersion()).toBe(before);
  expect(whatWon).toHaveBeenCalledExactlyOnceWith(SAVED, PLACE);
  expect(toast.warning).toHaveBeenCalledTimes(1);
});

test('shows nothing for an entry that is used', async () => {
  const { add } = await ready();
  whatWon.mockResolvedValue(null);
  await add(PLACE);
  finishRebuild();
  await settle();
  expect(whatWon).toHaveBeenCalledTimes(1);
  expect(toast.warning).not.toHaveBeenCalled();
});

test('asks nothing for text that was not selected in the book, or when the rebuild failed', async () => {
  const { add } = await ready();
  await add();
  finishRebuild();
  await settle();
  expect(whatWon).not.toHaveBeenCalled();

  rebuildFails = true;
  await add({ ...PLACE }, 'hiện ra');
  finishRebuild();
  await settle();
  expect(whatWon).not.toHaveBeenCalled();
});

test('shows nothing once the book is closed', async () => {
  const { add, unmount } = await ready();
  await add(PLACE);
  unmount();
  finishRebuild();
  await settle();
  expect(whatWon).toHaveBeenCalledTimes(1);
  expect(toast.warning).not.toHaveBeenCalled();
});

test('every Add key hands its form the place', async () => {
  const { result } = await ready();
  for (const open of Object.values(result.current.handlers)) {
    await act(() => open('出现', PLACE));
    const { children } = (result.current.dialog as ReactElement<{ children: ReactElement }>).props;
    expect((children as ReactElement<{ onSaved?: unknown }>).props.onSaved).toBeTypeOf('function');
    act(() => (children as ReactElement<{ onClose: () => void }>).props.onClose());
  }
});
