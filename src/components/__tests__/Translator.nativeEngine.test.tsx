/**
 * The Translator tab over the real hooks, with both engines faked: which of them is asked while the
 * tab's setting is on or off (#170). What the panels do with the native one's answers is
 * translator/__tests__/nativeTranslation.test.tsx.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { Group, Panel, Separator } from 'react-resizable-panels';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryModalsOptions } from '../../hooks/useDictionaryModals';
import { installFakeConfigDisk } from '../../test/fakeConfigDisk';
import {
  getEngineIndexVersion,
  publishEngineIndexFailure,
  publishEngineIndexVersion,
} from '../../utils/dictionary/EngineIndexVersion';
import { fakeNativeEngine, WORDS } from '../../utils/reader/__tests__/fakeNativeEngine';

const seen = vi.hoisted(() => ({
  engine: {} as { enginePhase: string; initError: string | null } & Record<string, unknown>,
  dictionaries: {} as Record<string, unknown>,
  modals: null as unknown,
  handlers: {} as Record<string, () => Promise<void>>,
}));
vi.mock(import('../EngineContext'), () => ({ useEngine: () => seen.engine as never }));
vi.mock(import('../dictionary/DictionaryContext'), () => ({
  useDictionary: () => seen.dictionaries as never,
}));
vi.mock(import('../../hooks/useDictionaryModals'), () => ({
  useDictionaryModals: (options) => {
    seen.modals = options;
    return { handlers: {}, dialog: null } as never;
  },
}));
vi.mock(import('../../hooks/useCachePoisoningGuard'), () => ({
  useCachePoisoningGuard: () => ({ poisoning: null, dismiss: () => {} }) as never,
}));
vi.mock(import('../StreamingTranslationDisplay'), () => ({
  default: (() => <div data-testid="streaming" />) as never,
}));
vi.mock(import('../HotkeyHandler'), () => ({
  default: (({ handlers }: { handlers: typeof seen.handlers }) => {
    seen.handlers = handlers;
    return null;
  }) as never,
}));
// Its number element has no `willUpdate` in jsdom.
vi.mock(import('@lhak/style/react'), async (original) => ({
  ...(await original()),
  StatFigure: () => null as never,
}));
vi.mock(import('react-resizable-panels'), () => ({
  Panel: (({ children }) => <>{children}</>) as typeof Panel,
  Group: (({ children }) => <>{children}</>) as typeof Group,
  Separator: (() => <div />) as unknown as typeof Separator,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn() }));
vi.mock(import('../../utils/toast'), () => ({ default: toast as never }));

import Translator from '../Translator';
import { resolveQuickAddSource } from '../../utils/highlighting/SelectionMapping';
import { requestDictionaryReload } from '../../utils/dictionary';

const arrays = { original: ['今'], translated: ['today'], metadata: [] };
const todays = {
  isReady: () => true,
  translateWithSegments: vi.fn(async () => ({
    translatedText: 'today full',
    semanticArrays: arrays,
    prebuiltSegments: [],
  })),
  translateWithCharactersOnly: vi.fn(async () => ({
    translatedText: 'today characters',
    semanticArrays: arrays,
  })),
};
const translateWithIndex = vi.fn(async (text: string) =>
  fakeNativeEngine(WORDS, getEngineIndexVersion())(text)
);
let clipboard = '';
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 250)));
const paste = async (text: string) => {
  clipboard = text;
  await act(() => seen.handlers.translateFromClipboard());
  await settle();
};
const askedToday = () =>
  todays.translateWithSegments.mock.calls.length +
  todays.translateWithCharactersOnly.mock.calls.length;
const modals = () => seen.modals as DictionaryModalsOptions;

async function mount(translatorNativeEngine: boolean) {
  installFakeConfigDisk({ translatorNativeEngine });
  window.electronAPI = {
    ...window.electronAPI,
    translateWithIndex,
    readClipboard: async () => clipboard,
  } as unknown as typeof window.electronAPI;
  const view = render(<Translator isActive />);
  await settle();
  return { show: (isActive: boolean) => view.rerender(<Translator isActive={isActive} />) };
}

beforeEach(() => {
  vi.clearAllMocks();
  publishEngineIndexVersion(getEngineIndexVersion() + 1);
  seen.engine = {
    enginePhase: 'ready',
    engineRef: { current: todays },
    engineAccess: {
      run: (_owner: string, work: (engine: typeof todays) => unknown) => work(todays),
    },
    initError: null,
    reinitializeEngine: async () => ({ ok: true }),
    destroyEngine: async () => {},
  };
  seen.dictionaries = {
    isLoading: false,
    loadError: null,
    reloadAllDictionaries: async () => {
      publishEngineIndexVersion(getEngineIndexVersion() + 1);
      return { dictionaries: {}, outcome: { severity: 'ok' } };
    },
  };
});

describe('with the setting off', () => {
  it("the text, the preview and a reload are today's engine's", async () => {
    await mount(false);
    await paste('张三说。');
    expect(todays.translateWithSegments).toHaveBeenCalledTimes(1);
    expect(todays.translateWithCharactersOnly).toHaveBeenCalledTimes(1);
    expect(screen.getByText('today full')).toBeTruthy();
    expect(modals()).toMatchObject({ owner: 'translator' });
    expect(modals().nativePreview).toBeUndefined();
    expect(modals().whatWon).toBeUndefined();

    await act(() => seen.handlers.reloadDictionary());
    await settle();
    expect(todays.translateWithSegments).toHaveBeenCalledTimes(2);
    expect(translateWithIndex).not.toHaveBeenCalled();

    act(() => publishEngineIndexFailure());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('with the setting on', () => {
  it("nothing asks today's engine: not the text, a reload of either tab, nor an Add", async () => {
    const { show } = await mount(true);
    await paste('张三说。');
    expect(screen.getAllByTitle(/张三/).map((el) => el.textContent)).toContain('Trương Tam');
    expect(await modals().nativePreview?.('张三')).toBe('Trương Tam');
    expect(modals().whatWon).toBeTypeOf('function');

    translateWithIndex.mockClear();
    await act(() => seen.handlers.reloadDictionary());
    await settle();
    expect(translateWithIndex).toHaveBeenCalledTimes(1);

    show(false);
    await act(() => requestDictionaryReload());
    await settle();
    show(true);
    await settle();
    expect(translateWithIndex).toHaveBeenCalledTimes(2);
    expect(askedToday()).toBe(0);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("turned on during a run of today's engine, ends it without a word", async () => {
    const { show } = await mount(false);
    let finish = () => {};
    todays.translateWithSegments.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ translatedText: 'late', semanticArrays: arrays, prebuiltSegments: [] });
        })
    );
    await paste('张三');
    show(false);
    const { saveAppConfig } = await import('../../utils/appConfig');
    await act(() => saveAppConfig({ translator: { nativeEngine: true } }));
    show(true);
    await settle();
    expect(screen.getByText('Trương Tam')).toBeTruthy();
    expect(screen.queryByTestId('streaming')).toBeNull();
    await act(async () => finish());
    await settle();
    expect(todays.translateWithCharactersOnly).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says where selected text is, for what won over an Add', async () => {
    await mount(true);
    await paste('说张三');
    const name = screen.getAllByTitle(/张三/).find((el) => el.textContent === 'Trương Tam')!;
    const range = document.createRange();
    range.selectNodeContents(name);
    const selection = { rangeCount: 1, getRangeAt: () => range } as unknown as Selection;
    expect(await resolveQuickAddSource(selection)).toEqual({
      kind: 'source',
      text: '张三',
      place: { text: '说张三', start: 1, end: 3 },
    });
  });

  it('pasting the same text after a failure tries again', async () => {
    await mount(true);
    translateWithIndex.mockRejectedValueOnce(new Error('no answer'));
    await paste('张三');
    expect(toast.error).toHaveBeenCalledTimes(1);
    // The clipboard takes one paste each half second.
    await settle();
    await settle();
    await paste('张三');
    expect(screen.getByText('Trương Tam')).toBeTruthy();
  });

  it("does not wait for today's engine, nor speak of its failure", async () => {
    seen.engine = { ...seen.engine, enginePhase: 'error', initError: 'no WASM' };
    await mount(true);
    expect(screen.queryByText(/no WASM/)).toBeNull();
    expect(screen.queryByText(/Initializing translation engine/)).toBeNull();
  });

  it('says when a dictionary change could not be used, but not beside a failed load', async () => {
    const { show } = await mount(true);
    act(() => publishEngineIndexFailure());
    expect(screen.getByRole('alert').textContent).toContain('not using your latest dictionaries');
    seen.dictionaries = { ...seen.dictionaries, loadError: 'no dictionary loaded' };
    show(false);
    expect(screen.getByRole('alert').textContent).toContain('no dictionary loaded');
  });

  it("turned off, translates the text once with today's engine when the tab is shown", async () => {
    const { show } = await mount(true);
    await paste('张三说。');
    show(false);
    await act(() => requestDictionaryReload());
    await settle();
    const { saveAppConfig } = await import('../../utils/appConfig');
    await act(() => saveAppConfig({ translator: { nativeEngine: false } }));
    await settle();
    expect(askedToday()).toBe(0);
    show(true);
    await settle();
    expect(todays.translateWithSegments).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText('today full')).toBeTruthy());
    expect(toast.error).not.toHaveBeenCalled();
  });
});
