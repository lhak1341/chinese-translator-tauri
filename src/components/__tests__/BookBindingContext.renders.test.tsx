/**
 * Which binding consumers a publish re-renders (#111, #117). Every tab is mounted at once, so a
 * consumer that re-renders on a field it does not read costs on every binding event, hidden
 * tabs included. Each consumer here is the real one, under the real provider, wrapped in a
 * `Profiler` that counts its commits.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import React, { Profiler } from 'react';
import {
  BookBindingProvider,
  useBookBindingActions,
  type BookBindingActions,
} from '../BookBindingContext';
import { BindingButton, BindingNotices, BookBindingDialog } from '../reader/ReaderBinding';
import { useActiveView } from '../../hooks/useActiveView';
import DictionaryPicker from '../dictionary/DictionaryPicker';
import type { ChapterOverride } from '../../hooks/useChapters';
import { installFakeConfigDisk } from '../../test/fakeConfigDisk';

const { setBookBinding } = vi.hoisted(() => ({ setBookBinding: vi.fn() }));
vi.mock(
  import('../../utils/reader/records/BookRecordsBackend'),
  () =>
    ({
      setBookDictionarySet: vi.fn().mockResolvedValue(undefined),
      dropFromDictionarySets: vi.fn().mockResolvedValue(undefined),
      addToDictionarySets: vi.fn().mockResolvedValue(undefined),
      setBookBinding,
      renameBoundDictionary: vi.fn().mockResolvedValue(undefined),
      unbindDictionary: vi.fn().mockResolvedValue(undefined),
    }) as never
);
vi.mock(
  import('../../utils/dictionary/DictionaryBackend'),
  () =>
    ({
      listProperNounsDictionaryIds: vi
        .fn()
        .mockResolvedValue(['properNouns', 'properNouns-f_TapDo', 'properNouns-f_TruTien']),
    }) as never
);
vi.mock(import('../EngineContext'), () => ({
  useEngine: () => ({ reinitializeEngine: vi.fn().mockResolvedValue({ ok: true }) }) as never,
}));
const dictionaryContext = vi.hoisted(() => {
  const dictionaries = { properNouns: {}, 'properNouns-f_TapDo': {} };
  return {
    dictionaries,
    dictionaryTypes: { properNouns: {}, 'properNouns-f_TapDo': {}, 'properNouns-f_TruTien': {} },
    loadDictionary: vi.fn().mockResolvedValue(undefined),
    renameDictionaryFiles: vi.fn().mockResolvedValue({ success: true }),
    subscribeRenames: () => () => {},
    getDictionaries: () => dictionaries,
  };
});
vi.mock(import('../dictionary/DictionaryContext'), () => ({
  useDictionary: () => dictionaryContext as never,
}));
// The real dialog pulls in the chapter-structure select; this one shows the busy flag it is handed.
vi.mock(import('../reader/BindingDialog'), () => ({
  default: (({ isApplying }: { isApplying: boolean }) => (
    <div>applying:{String(isApplying)}</div>
  )) as never,
}));

const BOOK = { fingerprint: 'fp1', fileName: 'Tạp đồ 卡徒.txt', title: 'Tạp đồ 卡徒' };
const FILE = BOOK.fileName;
const override = {} as ChapterOverride;
/** One macrotask turn: everything the store queued on fakes that resolve at once has run. */
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));

let actions: BookBindingActions;
function CaptureActions(): null {
  actions = useBookBindingActions();
  return null;
}
function ActiveView(): null {
  useActiveView();
  return null;
}
function Actions(): null {
  useBookBindingActions();
  return null;
}

/** Every production consumer's way of reading the binding, each counted on its own. */
const CONSUMERS: [string, React.ReactElement][] = [
  [
    'dialog',
    <BookBindingDialog bookTitle={BOOK.title} fileName={FILE} chapterOverride={override} />,
  ],
  ['button', <BindingButton fileName={FILE} />],
  ['notices', <BindingNotices fileName={FILE} />],
  // useActiveView: the Dictionary tab's selector and the picker's active list.
  ['activeView', <ActiveView />],
  [
    'picker',
    <DictionaryPicker
      targets={['properNouns', 'properNouns-f_TapDo']}
      family="lexical"
      selection={[]}
      value=""
      onChange={() => {}}
    />,
  ],
  // ReaderTab, DictionaryManager, useCandidateFinder, useDictionaryModals: actions only.
  ['actions', <Actions />],
];

let renders: Record<string, number>;

function renderConsumers(): void {
  render(
    <BookBindingProvider>
      <CaptureActions />
      {CONSUMERS.map(([id, element]) => (
        <Profiler key={id} id={id} onRender={() => (renders[id] += 1)}>
          {element}
        </Profiler>
      ))}
    </BookBindingProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setBookBinding.mockResolvedValue(undefined);
  renders = Object.fromEntries(CONSUMERS.map(([id]) => [id, 0]));
  (window as unknown as { electronAPI: unknown }).electronAPI = {};
  installFakeConfigDisk({
    activeProperNouns: ['properNouns', 'properNouns-f_TapDo'],
    defaultQuickAddDictionary: null,
  });
});

describe('an isApplying change', () => {
  test('re-renders the dialog and no other consumer', async () => {
    renderConsumers();
    act(() => {
      void actions.announceOpenBook(BOOK, { fictionDictionary: 'properNouns-f_TapDo' }, null);
    });
    await settle();
    act(() => actions.openDialog());
    await settle();
    expect(screen.getByText('applying:false')).toBeTruthy();

    // The answer's save is held, so the only field the bind has changed is isApplying.
    let release!: () => void;
    setBookBinding.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve))
    );
    for (const id of Object.keys(renders)) renders[id] = 0;
    let bound!: Promise<void>;
    act(() => {
      bound = actions.bind('properNouns-f_TapDo');
    });
    await settle();

    expect(screen.getByText('applying:true')).toBeTruthy();
    expect(renders).toEqual({ ...Object.fromEntries(CONSUMERS.map(([id]) => [id, 0])), dialog: 1 });

    release();
    await act(async () => bound);
  });
});
