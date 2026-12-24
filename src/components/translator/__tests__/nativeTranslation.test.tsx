/**
 * The Translator's text on the native engine (#170): the hook and the three panels together, over
 * a fake of the app's one native call and the real config module.
 */
import React, { useRef, useState } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { Group, Panel, Separator } from 'react-resizable-panels';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NativeTranslation } from '../../../types/NativeEngineTypes';
import {
  getEngineIndexVersion,
  publishEngineIndexVersion,
} from '../../../utils/dictionary/EngineIndexVersion';
import { fakeNativeEngine } from '../../../utils/reader/__tests__/fakeNativeEngine';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';

vi.mock(import('react-resizable-panels'), () => ({
  Panel: (({ children }) => <>{children}</>) as typeof Panel,
  Group: (({ children }) => <>{children}</>) as typeof Group,
  Separator: (() => <div />) as unknown as typeof Separator,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), success: vi.fn() }));
vi.mock(import('../../../utils/toast'), () => ({ default: toast as never }));

import { useNativeTranslation } from '../../../hooks/useNativeTranslation';
import TranslatorDisplayPanels from '../TranslatorDisplayPanels';
import styles from '../../../styles/NativeTextPanel.module.css';

type Words = Parameters<typeof fakeNativeEngine>[0];
const word = (translation: string, kind: Words[string]['kind'] = 'phrase') => ({
  kind,
  translation,
});
const WORDS: Words = {
  他: word('hắn', 'character'),
  出现: word('xuất hiện'),
  出: word('xuất', 'character'),
  现: word('hiện', 'character'),
  在: word('tại', 'character'),
  出门: word('ra cửa'),
  门: word('môn', 'character'),
};

/** Every request, answered only when the test says so. */
interface Request {
  text: string;
  answer: (words?: Words) => Promise<void>;
  fail: () => Promise<void>;
}
let requests: Request[];
let native: ReturnType<typeof useNativeTranslation>;
let setText: (text: string) => void;
let refs: Record<'original' | 'translation' | 'characterOnly', React.RefObject<HTMLDivElement>>;
const onTranslated = vi.fn();
const PLAIN = {
  translatedText: '',
  characterOnlyText: '',
  semanticArrays: { original: [], translated: [], metadata: [] },
  characterOnlySemanticArrays: { original: [], translated: [], metadata: [] },
  prebuiltSegments: [],
  highlightedUnitIndex: null,
  highlightedCharacterOnlyUnitIndex: null,
  throttledStreamingState: { isStreaming: false } as never,
  handleSemanticSegmentClick: () => {},
  inputTextStyle: {},
  outputTextStyle: {},
  characterOnlyTextStyle: {},
};

const Harness: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const [text, set] = useState('');
  setText = set;
  const original = useRef<HTMLDivElement>(null!);
  const translation = useRef<HTMLDivElement>(null!);
  const characterOnly = useRef<HTMLDivElement>(null!);
  refs = { original, translation, characterOnly };
  native = useNativeTranslation({
    text,
    isActive,
    originalTextRef: original,
    translationTextRef: translation,
    characterOnlyTextRef: characterOnly,
    onTranslated,
  });
  return (
    <TranslatorDisplayPanels
      {...PLAIN}
      inputText={text}
      native={native.view}
      originalTextRef={original}
      translationTextRef={translation}
      characterOnlyTextRef={characterOnly}
    />
  );
};

const shown = (panel: keyof typeof refs): string[] =>
  [...refs[panel].current.querySelectorAll('[data-index]')].map((row) => row.textContent ?? '');
const lit = (panel: keyof typeof refs): string[] =>
  [...refs[panel].current.getElementsByClassName(styles.lit)].map((el) => el.textContent!);
const entries = (panel: keyof typeof refs): HTMLElement[] => [
  ...refs[panel].current.querySelectorAll<HTMLElement>('[data-entry]'),
];
const paste = (text: string) => act(async () => setText(text));
const editDictionary = () =>
  act(async () => publishEngineIndexVersion(getEngineIndexVersion() + 1));
/** Answers every request, those that come meanwhile too. */
const answerAll = async (words?: Words) => {
  for (let at = 0; at < 100; at += 1) {
    const next = requests.shift();
    if (next) await next.answer(words);
    // The store lets the page draw between two batches.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
    if (requests.length === 0 && !native.isTranslating) return;
  }
};

async function mount({ nativeOn = true, isActive = true, isUnreadable = false } = {}) {
  const disk = installFakeConfigDisk({ translatorNativeEngine: nativeOn });
  if (isUnreadable) disk.loadConfiguration.mockResolvedValue({ success: false, data: {} });
  window.electronAPI = {
    ...window.electronAPI,
    translateWithIndex: (text: string) =>
      new Promise<NativeTranslation>((resolve, reject) => {
        const madeWith = getEngineIndexVersion();
        requests.push({
          text,
          answer: (words = WORDS) =>
            act(async () => resolve(fakeNativeEngine(words, madeWith)(text))),
          fail: () => act(async () => reject(new Error('no answer'))),
        });
      }),
  } as typeof window.electronAPI;
  const view = render(<Harness isActive={isActive} />);
  await waitFor(() => expect(disk.loadConfiguration).toHaveBeenCalled());
  await act(async () => {});
  return { ...view, disk, show: (active: boolean) => view.rerender(<Harness isActive={active} />) };
}

beforeEach(() => {
  requests = [];
  onTranslated.mockClear();
  for (const say of Object.values(toast)) say.mockClear();
  publishEngineIndexVersion(getEngineIndexVersion() + 1);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('the setting', () => {
  it('off, asks the native engine nothing and shows nothing of it', async () => {
    await mount({ nativeOn: false });
    await paste('他出现');
    expect(native.isOn).toBe(false);
    expect(native.view).toBeNull();
    expect(requests).toEqual([]);
  });

  it('is its default when config.json cannot be read, as the checkbox shows', async () => {
    await mount({ nativeOn: false, isUnreadable: true });
    expect(native.isOn).toBe(true);
  });

  it('keeps its last answer when config.json can no longer be read', async () => {
    const { disk } = await mount({ nativeOn: false });
    disk.loadConfiguration.mockResolvedValue({ success: false, data: {} });
    const { invalidateAppConfig } = await import('../../../utils/appConfig');
    await act(async () => invalidateAppConfig());
    await waitFor(() => expect(disk.loadConfiguration).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(native.isOn).toBe(false);
  });

  it('is taken up when the tab is shown, not behind it', async () => {
    const { show, disk } = await mount({ nativeOn: false });
    show(false);
    const { saveAppConfig } = await import('../../../utils/appConfig');
    await act(() => saveAppConfig({ translator: { nativeEngine: true } }));
    expect(disk.disk.raw.translatorNativeEngine).toBe(true);
    expect(native.isOn).toBe(false);
    show(true);
    expect(native.isOn).toBe(true);
  });
});

describe('the text', () => {
  it('shows both readings, line by line', async () => {
    await mount();
    await paste('他出现\n在');
    expect(shown('original')).toEqual(['他出现', '在']);
    await answerAll();
    expect(shown('translation')).toEqual(['hắn xuất hiện', 'tại']);
    expect(shown('characterOnly')).toEqual(['hắn xuất hiện', 'tại']);
    expect(onTranslated).toHaveBeenCalledTimes(1);
  });

  it('counts a line break of any system as one', async () => {
    await mount();
    await paste('他\r\n在\r出');
    expect(requests[0].text).toBe('他\n在\n出');
  });

  it('a failure is said once and leaves the Chinese', async () => {
    await mount();
    await paste('他');
    await requests[0].fail();
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(native.isTranslating).toBe(false);
    expect(shown('translation')).toEqual(['他']);
  });

  it('refuses text that is too long, as today', async () => {
    await mount();
    await paste('他'.repeat(500_001));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(requests).toEqual([]);
  });
});

describe('clicking', () => {
  it('lights the whole entry in all three panels, for each 出 of 他出现在出门', async () => {
    await mount();
    await paste('他出现在出门');
    await answerAll();
    const [, first, , , second] = entries('characterOnly');
    expect([first.textContent, second.textContent]).toEqual(['xuất', 'xuất']);

    fireEvent.click(first);
    expect(lit('original')).toEqual(['出现']);
    expect(lit('translation')).toEqual(['xuất hiện']);
    expect(lit('characterOnly')).toEqual(['xuất', 'hiện']);

    fireEvent.click(second);
    expect(lit('original')).toEqual(['出门']);
    expect(lit('translation')).toEqual(['ra cửa']);
    expect(lit('characterOnly')).toEqual(['xuất', 'môn']);
  });

  it('scrolls the other two panels to it', async () => {
    await mount();
    await paste('他\n他出门');
    await answerAll();
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    fireEvent.click(entries('translation')[2]);
    await waitFor(() => expect(scrolled).toHaveLength(2));
    expect(scrolled).toEqual([entries('original')[2], entries('characterOnly')[2]]);
  });
});

describe('a dictionary edit', () => {
  const EDITED: Words = { ...WORDS, 他出现: word('hắn hiện ra') };

  /** Gives each row 20 px, or 50 px once translated with the words this returns. */
  const drawRows = (): Words => {
    const LONG: Words = { ...WORDS, 他: word('hắnnn', 'character') };
    const { translation } = refs;
    const heightOf = (row: Element) => (row.textContent!.includes('hắnnn') ? 50 : 20);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const scroller = translation.current;
      if (!scroller.contains(this) || this === scroller) return new DOMRect(0, 0, 100, 100);
      let top = -scroller.scrollTop;
      for (const row of scroller.querySelectorAll('[data-index]')) {
        if (row === this) break;
        top += heightOf(row);
      }
      return new DOMRect(0, top, 100, heightOf(this));
    });
    return LONG;
  };

  it('shows by itself; the old text stays until then, and the highlight grows', async () => {
    await mount();
    await paste('他出现');
    await answerAll();
    fireEvent.click(entries('original')[1]);
    expect(lit('original')).toEqual(['出现']);

    await editDictionary();
    expect(shown('translation')).toEqual(['hắn xuất hiện']);
    expect(requests).toHaveLength(1);
    await answerAll(EDITED);
    expect(shown('translation')).toEqual(['hắn hiện ra']);
    expect(lit('original')).toEqual(['他出现']);
    expect(lit('characterOnly')).toEqual(['hắn', 'xuất', 'hiện']);
  });

  it('behind another tab waits until the tab is shown', async () => {
    const { show } = await mount();
    await paste('他出现');
    await answerAll();
    show(false);
    await editDictionary();
    expect(requests).toEqual([]);
    show(true);
    await answerAll(EDITED);
    expect(shown('translation')).toEqual(['hắn hiện ra']);
  });

  it('drops an answer made before it', async () => {
    await mount();
    await paste('他出现');
    const [old] = requests.splice(0);
    await editDictionary();
    await old.answer();
    expect(shown('translation')).toEqual(['他出现']);
    await answerAll(EDITED);
    expect(shown('translation')).toEqual(['hắn hiện ra']);
  });

  it('reaches the lines on screen first and keeps the top one in its place', async () => {
    await mount();
    const lines = Array.from({ length: 40 }, () => '他'.repeat(100));
    await paste(lines.join('\n'));
    await answerAll();

    const LONG = drawRows();
    const { translation } = refs;
    translation.current.scrollTop = 405;

    await editDictionary();
    const asked = requests[0].text.split('\n').length;
    expect(asked).toBeLessThan(40);
    await requests.shift()!.answer(LONG);
    expect(shown('translation')[20]).toContain('hắnnn');
    expect(shown('translation')[19]).not.toContain('hắnnn');

    await answerAll(LONG);
    expect(shown('translation')[0]).toContain('hắnnn');
    expect(translation.current.scrollTop).toBe(20 * 50 + 5);
  });
});

describe('scrolling while an edit restarts a run', () => {
  it('is not undone by the next landing', async () => {
    await mount();
    await paste(Array.from({ length: 60 }, () => '他'.repeat(100)).join('\n'));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const scroller = refs.translation.current;
      const at = Number(this.dataset.index ?? NaN);
      if (!scroller.contains(this) || Number.isNaN(at)) return new DOMRect(0, 0, 100, 100);
      return new DOMRect(0, at * 20 - scroller.scrollTop, 100, 20);
    });
    refs.translation.current.scrollTop = 405;
    await editDictionary();
    refs.translation.current.scrollTop = 805;
    await answerAll();
    expect(refs.translation.current.scrollTop).toBe(805);
  });
});

describe('a long text', () => {
  const long = Array.from({ length: 60 }, () => '他'.repeat(100)).join('\n');

  it('lands in parts, and a new text replaces it while it runs', async () => {
    await mount();
    await paste(long);
    refs.translation.current.scrollTop = 300;
    expect(requests[0].text.length).toBeLessThan(long.length);
    await requests.shift()!.answer();
    fireEvent.click(entries('original')[0]);
    expect(lit('original')).toEqual(['他']);
    await waitFor(() => expect(requests).toHaveLength(1));
    const [late] = requests.splice(0);
    await paste('出门');
    await late.answer();
    expect(shown('translation')).toEqual(['出门']);
    await answerAll();
    expect(shown('translation')).toEqual(['ra cửa']);
    expect(lit('original')).toEqual([]);
    expect(refs.translation.current.scrollTop).toBe(0);
  });

  it('can be stopped, and goes on when the same text is translated again', async () => {
    const { show } = await mount();
    await paste(long);
    const [late] = requests.splice(0);
    act(() => native.stop());
    show(false);
    show(true);
    expect(native.isTranslating).toBe(false);
    await late.answer();
    expect(shown('translation')[0]).toBe('他'.repeat(100));
    expect(requests).toEqual([]);
    expect(onTranslated).not.toHaveBeenCalled();

    act(() => native.translateAgain(long));
    await answerAll();
    expect(shown('translation')[59]).toContain('hắn');
  });
});

describe('adding from the text', () => {
  const select = (from: Node, to: Node): Range => {
    const range = document.createRange();
    range.setStart(from, 0);
    range.setEnd(to, to.textContent!.length);
    return range;
  };

  it('gives the Chinese of a selection and where it is, from both panels', async () => {
    await mount();
    await paste('在\n他出现在');
    await answerAll();
    const mapped = {
      kind: 'mapped',
      source: '出现',
      place: { text: '他出现在', start: 1, end: 3 },
    };
    const vietnamese = entries('translation')[2].firstChild!;
    expect(native.mapSelection(select(vietnamese, vietnamese))).toEqual(mapped);
    const chinese = entries('original')[2].firstChild!;
    expect(native.mapSelection(select(chinese, chinese))).toEqual(mapped);
  });

  it('previews with this engine, and asks again after an edit', async () => {
    await mount();
    const before = native.preview!;
    const preview = before('出门');
    await requests.shift()!.answer();
    expect(await preview).toBe('ra cửa');
    await editDictionary();
    expect(native.preview).not.toBe(before);
  });
});
