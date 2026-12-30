/**
 * The Translator tab over the real hooks, with the engine faked: when it is asked (#170). What the
 * panels do with its answers is translator/__tests__/nativeTranslation.test.tsx.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react';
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
  dictionaries: {} as Record<string, unknown>,
  modals: null as unknown,
  handlers: {} as Record<string, () => Promise<void>>,
}));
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
const modals = () => seen.modals as DictionaryModalsOptions;

async function mount() {
  installFakeConfigDisk({});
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
  seen.dictionaries = {
    isLoading: false,
    loadError: null,
    reloadAllDictionaries: async () => {
      publishEngineIndexVersion(getEngineIndexVersion() + 1);
      return { dictionaries: {}, outcome: { severity: 'ok' } };
    },
  };
});

describe('Translator', () => {
  it('a paste, an Add and a reload of either tab each ask the engine once', async () => {
    const { show } = await mount();
    await paste('张三说。');
    expect(screen.getAllByTitle(/张三/).map((el) => el.textContent)).toContain('Trương Tam');
    expect(await modals().translatePreview('张三')).toBe('Trương Tam');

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
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says where selected text is, for what won over an Add', async () => {
    await mount();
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
    await mount();
    translateWithIndex.mockRejectedValueOnce(new Error('no answer'));
    await paste('张三');
    expect(toast.error).toHaveBeenCalledTimes(1);
    // The clipboard takes one paste each half second.
    await settle();
    await settle();
    await paste('张三');
    expect(screen.getByText('Trương Tam')).toBeTruthy();
  });

  it('says when a dictionary change could not be used, but not beside a failed load', async () => {
    const { show } = await mount();
    act(() => publishEngineIndexFailure());
    expect(screen.getByRole('alert').textContent).toContain('not using your latest dictionaries');
    seen.dictionaries = { ...seen.dictionaries, loadError: 'no dictionary loaded' };
    show(false);
    expect(screen.getByRole('alert').textContent).toContain('no dictionary loaded');
  });
});
