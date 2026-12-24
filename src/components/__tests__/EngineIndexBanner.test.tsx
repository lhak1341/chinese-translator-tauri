/** What the native engine's index says when it could not be built, or lacks a file (#181). */
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { matchHotkey } from '../../utils/ui/HotkeyDispatchTable';

let index: typeof import('../../utils/dictionary/EngineIndexVersion');
let banner: typeof import('../EngineIndexBanner');

// The version starts at 0 once per load of the module, and that is what tells "none" from "old".
beforeEach(async () => {
  vi.resetModules();
  index = await import('../../utils/dictionary/EngineIndexVersion');
  banner = await import('../EngineIndexBanner');
  render(<banner.default />);
});

const said = () => screen.queryByRole('alert')?.textContent ?? null;

describe('EngineIndexBanner', () => {
  test('says nothing before the first build, nor after a good one', () => {
    expect(said()).toBeNull();
    act(() => index.publishEngineIndexVersion(1));
    expect(said()).toBeNull();
  });

  test('no index at all: the text stays in Chinese, until one is built', () => {
    act(() => index.publishEngineIndexFailure());
    expect(said()).toBe(
      'The translation engine could not load the dictionaries, so the text stays in Chinese. Press Cmd-R to try again.'
    );
    act(() => index.publishEngineIndexVersion(1));
    expect(said()).toBeNull();
  });

  test('a later rebuild failed: the text is behind the dictionaries', () => {
    act(() => index.publishEngineIndexVersion(1));
    act(() => index.publishEngineIndexFailure());
    expect(said()).toBe(
      'The text is not using your latest dictionaries yet. Press Cmd-R to try again.'
    );
    act(() => index.publishEngineIndexVersion(2));
    expect(said()).toBeNull();
  });

  test('names the files the index is without', () => {
    act(() => index.publishEngineIndexVersion(1, ['properNouns-f_X']));
    expect(said()).toBe(
      "Couldn't read Proper Nouns - f_X, so its entries are missing from the translation. Press Cmd-R to try again."
    );
    act(() => index.publishEngineIndexVersion(2, ['properNouns-f_X', 'patterns-f_X']));
    expect(said()).toContain('Proper Nouns - f_X, Patterns - f_X, so their entries are missing');
    act(() => index.publishEngineIndexVersion(3, ['phrases']));
    expect(said()).toContain("Couldn't read Phrases, so its");
  });

  test.each(['reader', 'translator'] as const)('the key it names reloads on the %s', (tab) => {
    const key = banner.RELOAD_KEY.slice('Cmd-'.length).toLowerCase();
    expect(
      matchHotkey(
        { key, code: '', metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        { visibleTab: tab, ownTab: tab, isInputFocused: false }
      )
    ).toEqual({ type: 'reloadDictionary' });
  });
});
