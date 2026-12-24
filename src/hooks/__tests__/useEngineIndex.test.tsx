/**
 * Which active list reaches the native engine's index: over the real Dictionary Store, binding
 * provider and config (`realStores.tsx`). When a rebuild runs is `EngineIndexSync.test.ts`'s.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useBookBindingActions } from '../../components/BookBindingContext';
import {
  installRealStores,
  withPatterns,
  type StoresHarness,
} from '../../components/configuration/__tests__/realStores';
import { saveAppConfig } from '../../utils/appConfig';
import { planAdd } from '../../utils/dictionary/DictionaryEdit';
import {
  getEngineIndexFault,
  getEngineIndexVersion,
} from '../../utils/dictionary/EngineIndexVersion';
import { useEngineIndex } from '../useEngineIndex';

vi.mock(import('../../utils/reader/records/BookRecordsBackend'), () => ({
  loadBookRecords: vi.fn().mockResolvedValue({ records: {}, droppedCount: 0 }),
  setBookDictionarySet: vi.fn().mockResolvedValue(undefined),
  addToDictionarySets: vi.fn().mockResolvedValue(undefined),
  setBookBinding: vi.fn().mockResolvedValue(undefined),
}));
const engine = vi.hoisted(() => ({ reinitializeEngine: vi.fn() }));
vi.mock(import('../../components/EngineContext'), () => ({ useEngine: () => engine as never }));

const holder = vi.hoisted(() => ({
  useDictionary: (() => ({})) as () => unknown,
  actions: {} as object,
}));
vi.mock(import('../../components/dictionary/DictionaryContext'), () => ({
  useDictionary: () => holder.useDictionary() as never,
  useDictionaryActions: () => holder.actions as never,
}));

const BOOK = { fingerprint: 'fp1', fileName: 'a.txt', title: 'a' };
const [ROOT, GENERIC, OWN, OTHER] = [
  'properNouns',
  'properNouns-_AiCap',
  'properNouns-f_TapDo',
  'properNouns-f_TruTien',
];

let h: StoresHarness;
const rebuild = vi.fn();
const recountAtLaunch = vi.fn();
const lists = () => rebuild.mock.calls.map(([active]) => active as string[]);
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

/** The hook as the app mounts it, with config saying `active`, and its first index built. */
async function mount(active: string[]) {
  h = installRealStores({
    ids: withPatterns([ROOT, GENERIC, OWN, OTHER]),
    config: { activeProperNouns: active },
  });
  h.api.rebuildEngineIndex = rebuild;
  h.api.recountWordsAtLaunch = recountAtLaunch;
  holder.useDictionary = h.useDictionary;
  holder.actions = {
    onSaved: h.store.onSaved,
    betweenWrites: h.store.betweenWrites,
    subscribeRenames: h.store.onRename,
  };
  await h.load();
  const view = renderHook(
    () => {
      useEngineIndex();
      return useBookBindingActions();
    },
    { wrapper: h.Wrapper }
  );
  await waitFor(() => expect(rebuild).toHaveBeenCalledTimes(1));
  await settle();
  return view.result.current;
}

beforeEach(() => {
  rebuild.mockReset().mockResolvedValue({ indexVersion: 1, unread: [], countError: null });
  recountAtLaunch.mockReset().mockResolvedValue(undefined);
  engine.reinitializeEngine.mockReset().mockResolvedValue({ ok: true });
});

test('config’s list is built at the start, and a toggle there rebuilds with the new one', async () => {
  await mount([ROOT]);
  await act(() => saveAppConfig({ engine: { activeProperNouns: [ROOT, GENERIC] } }));
  await settle();
  expect(lists()).toEqual([[ROOT], [ROOT, GENERIC]]);
});

test('the version of the index just built is published for the Reader', async () => {
  rebuild.mockResolvedValue({ indexVersion: 7, unread: [], countError: null });
  await mount([ROOT]);
  expect(getEngineIndexVersion()).toBe(7);
});

test('a failed rebuild and an unread file are published, and Cmd-R clears them', async () => {
  let version = 100;
  const built = (unread: string[]) => ({ indexVersion: (version += 1), unread, countError: null });
  rebuild.mockResolvedValue(built([]));
  await mount([ROOT]);
  expect(getEngineIndexFault()).toBeNull();

  rebuild.mockRejectedValueOnce(new Error('disk gone'));
  await act(() => h.store.commit((d) => planAdd(d, ROOT, '张三', 'Trương Tam')));
  await settle();
  expect(getEngineIndexFault()).toEqual({ kind: 'outdated' });

  rebuild.mockResolvedValueOnce(built([GENERIC]));
  await act(() => h.store.loadAll());
  await settle();
  expect(getEngineIndexFault()).toEqual({ kind: 'unread', ids: [GENERIC] });

  rebuild.mockResolvedValueOnce(built([]));
  await act(() => h.store.loadAll());
  await settle();
  expect(getEngineIndexFault()).toBeNull();
});

test('opening a book rebuilds once, with its own dictionaries and not the last book’s', async () => {
  const binding = await mount([ROOT, OTHER]);
  await act(() =>
    binding.announceOpenBook(
      BOOK,
      { fictionDictionary: OWN },
      { activeProperNouns: [ROOT, GENERIC], defaultQuickAddDictionary: null }
    )
  );
  await settle();
  expect(lists()).toEqual([
    [ROOT, OTHER],
    [ROOT, GENERIC, OWN],
  ]);
});

test('a saved edit rebuilds with the open book’s list', async () => {
  const binding = await mount([ROOT]);
  await act(() => binding.announceOpenBook(BOOK, { fictionDictionary: OWN }, null));
  await settle();
  rebuild.mockClear();
  await act(() => h.store.commit((d) => planAdd(d, OWN, '张三', 'Trương Tam')));
  await settle();
  expect(lists()).toEqual([[ROOT, OWN]]);
  expect(rebuild).toHaveBeenLastCalledWith([ROOT, OWN], ['张三']);
  expect(recountAtLaunch).toHaveBeenCalledTimes(1);
});
