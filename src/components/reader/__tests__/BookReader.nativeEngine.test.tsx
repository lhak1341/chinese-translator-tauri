/**
 * With `config.reader.nativeEngine` on, nothing the Reader does asks today's engine to translate
 * (#166): the chapter titles, the Candidate finder and the Add form are followed from `BookReader`
 * through the real `createReaderEngine` to the app's one native call, which is faked. The hooks
 * they go to are spies here, as in `BookReader.memoization.test.tsx`.
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { UseChaptersOptions } from '../../../hooks/useChapters';
import type { useCandidateReading } from '../../../hooks/useCandidateReading';
import type { UseReaderCommandsOptions } from '../../../hooks/useReaderCommands';
import type { SelectionMapper } from '../../../utils/highlighting/SelectionMapping';
import type { UseReadingAnchorOptions } from '../../../hooks/useReadingAnchor';

const seen = vi.hoisted(() => ({
  enginePhase: 'ready',
  chapters: null as unknown,
  candidates: null as unknown,
  commands: null as unknown,
  anchor: null as unknown,
  mapSelection: null as unknown,
  original: { current: null as HTMLElement | null },
}));
const chapters = (): UseChaptersOptions => seen.chapters as UseChaptersOptions;
const candidates = (): Parameters<typeof useCandidateReading>[0] =>
  seen.candidates as Parameters<typeof useCandidateReading>[0];
const commands = (): UseReaderCommandsOptions => seen.commands as UseReaderCommandsOptions;

const anchor = (): UseReadingAnchorOptions => seen.anchor as UseReadingAnchorOptions;

vi.mock(import('../../EngineContext'), () => ({
  useEngine: () => ({ enginePhase: seen.enginePhase, engineVersion: 1 }) as never,
}));
vi.mock(import('../../../hooks/useReaderPanels'), () => ({
  useReaderPanels: () => {
    const panel = { scrollRef: { current: null }, onScroll: () => {} };
    return {
      master: panel,
      panels: {
        translation: panel,
        original: { ...panel, scrollRef: seen.original },
        characterOnly: panel,
      },
    } as never;
  },
}));
vi.mock(import('../../../hooks/useBookLines'), () => ({ useBookLines: () => ({}) as never }));
vi.mock(import('../../../hooks/useWindowedTranslation'), () => ({
  useWindowedTranslation: () =>
    ({
      getRow: { original: () => ({ text: '他说张三', segments: [] }) },
      settle: 1,
      isSettledNow: () => true,
    }) as never,
}));
vi.mock(import('../../../hooks/useReadingAnchor'), () => ({
  useReadingAnchor: (options) => {
    seen.anchor = options;
    return { anchorLine: 0, scrollToLine: () => {} } as never;
  },
}));
vi.mock(import('../../../hooks/useCandidateFinder'), () => ({
  useCandidateFinder: () => ({}) as never,
}));
vi.mock(import('../../../hooks/useChapters'), () => ({
  useChapters: (options) => {
    seen.chapters = options;
    return { headers: [], current: null, canStep: () => false } as never;
  },
}));
vi.mock(import('../../../hooks/useCandidateReading'), () => ({
  useCandidateReading: (options) => {
    seen.candidates = options;
    return {} as never;
  },
}));
vi.mock(import('../../../hooks/useReaderCommands'), () => ({
  useReaderCommands: (options) => {
    seen.commands = options;
    return { actions: {}, palette: {} } as never;
  },
}));
vi.mock(import('../../../hooks/useSelectionMapper'), () => ({
  useSelectionMapper: (mapper) => {
    seen.mapSelection = mapper;
  },
}));
vi.mock(import('../../HotkeyHandler'), () => ({ default: () => null }));
vi.mock(import('../ReaderBinding'), () => ({
  BindingButton: () => null,
  BindingNotices: () => null,
  BookBindingDialog: () => null,
}));
vi.mock(import('../ChapterPanel'), () => ({ default: () => null }));
vi.mock(import('../LineJumpField'), () => ({ default: () => null }));
vi.mock(import('../ReaderEngineErrorBanner'), () => ({
  default: () => <p>Today's engine failed</p>,
}));
vi.mock(import('../ReaderPanel'), () => ({ default: (() => null) as never }));

import BookReader from '../BookReader';
import type { EngineAccess } from '../../../utils/EngineAccess';
import { createReaderEngine } from '../../../utils/reader/ReaderEngine';
import { fakeNativeEngine, WORDS } from '../../../utils/reader/__tests__/fakeNativeEngine';
import {
  getEngineIndexVersion,
  publishEngineIndexFailure,
  publishEngineIndexVersion,
} from '../../../utils/dictionary/EngineIndexVersion';

const todaysEngine = vi.fn(async () => ({ translatedText: 'today' }));
const translateWithIndex = vi.fn(async (text: string) => fakeNativeEngine(WORDS)(text));
const props = {
  book: { fingerprint: 'fp1', lineCount: 10, title: 'Book', fileName: 'book.txt' },
  encoding: { label: 'UTF-8', strictlyClean: true, overridden: false },
  record: { position: null, omissions: [], chapterOutline: null, manualChapterPattern: null },
  isActive: true,
  engine: createReaderEngine({ run: todaysEngine } as unknown as EngineAccess),
  isNativeEngineOn: true,
  shelf: {},
  rememberViewport: () => {},
} as unknown as React.ComponentProps<typeof BookReader>;

const editDictionary = (): void => publishEngineIndexVersion(getEngineIndexVersion() + 1);

beforeEach(() => {
  seen.enginePhase = 'ready';
  todaysEngine.mockClear();
  window.electronAPI = { translateWithIndex } as unknown as typeof window.electronAPI;
});

// First in the file: the version is the module's, and only rises.
describe('BookReader on the native engine, before the first index', () => {
  it('asks for no title and no reading before the first index', () => {
    render(<BookReader {...props} />);
    expect(chapters().titleGate.opening).toBeNull();
    expect(candidates().canTranslate).toBe(false);
    act(() => publishEngineIndexFailure());
    expect(screen.getByRole('alert').textContent).toContain('the text stays in Chinese');

    act(editDictionary);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(chapters().titleGate.opening).toBe(1);
    expect(candidates().canTranslate).toBe(true);
  });
});

describe('BookReader on the native engine', () => {
  beforeEach(editDictionary);

  it("says nothing of today's engine failing, which it does not read with", () => {
    const view = render(<BookReader {...props} />);
    expect(screen.queryByText("Today's engine failed")).toBeNull();
    view.rerender(<BookReader {...props} isNativeEngineOn={false} />);
    expect(screen.queryByText("Today's engine failed")).not.toBeNull();
  });

  it('says when a dictionary change could not be used, only while it reads with this engine', () => {
    const view = render(<BookReader {...props} />);
    expect(screen.queryByRole('alert')).toBeNull();
    act(() => publishEngineIndexFailure());
    expect(screen.getByRole('alert').textContent).toContain('not using your latest dictionaries');
    view.rerender(<BookReader {...props} isNativeEngineOn={false} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("titles, candidates and the Add form's preview use it, and today's engine is never asked", async () => {
    seen.enginePhase = 'error';
    render(<BookReader {...props} />);

    expect(chapters().titleGate.opening).toBe(1);
    expect(await chapters().translateBatch('张三', { mayStart: () => true })).toBe('Trương Tam');
    expect(candidates().canTranslate).toBe(true);
    expect((await candidates().glossCandidate('张三')).text).toBe('trương tam');
    expect(await commands().nativePreview?.('张三')).toBe('Trương Tam');
    expect(todaysEngine).not.toHaveBeenCalled();
  });

  it('an edit makes titles and readings stale, and an open Add form ask again', () => {
    render(<BookReader {...props} />);
    const before = [chapters(), candidates(), commands()] as const;

    act(editDictionary);

    expect(chapters().dictionaryVersion).not.toBe(before[0].dictionaryVersion);
    expect(candidates().dictionaryVersion).not.toBe(before[1].dictionaryVersion);
    expect(commands().nativePreview).not.toBe(before[2].nativePreview);
  });

  it('an edit holds the reader where they are while the lines change', () => {
    const view = render(<BookReader {...props} />);
    const before = anchor().translationVersion;
    view.rerender(<BookReader {...props} />);
    expect(anchor().translationVersion).toBe(before);
    act(editDictionary);
    expect(anchor().translationVersion).not.toBe(before);
  });

  it('text selected in the Original panel keeps its place for the message', () => {
    const panel = document.createElement('div');
    panel.innerHTML = '<div data-index="0"><p><span>他说张三</span></p></div>';
    seen.original.current = panel;
    render(<BookReader {...props} />);
    const text = panel.querySelector('span')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 2);
    range.setEnd(text, 4);
    expect((seen.mapSelection as SelectionMapper)(range)).toEqual({
      kind: 'mapped',
      source: '张三',
      place: { text: '他说张三', start: 2, end: 4 },
    });
    seen.original.current = null;
  });

  it('only on this engine is an added entry checked for being used', () => {
    const view = render(<BookReader {...props} />);
    expect(commands().whatWon).toBe(props.engine.native.whatWon);
    view.rerender(<BookReader {...props} isNativeEngineOn={false} />);
    expect(commands().whatWon).toBeUndefined();
  });

  it('a change of engine makes titles stale even when both engines count the same', () => {
    const view = render(<BookReader {...props} />);
    const native = chapters().dictionaryVersion;
    view.rerender(<BookReader {...props} isNativeEngineOn={false} />);
    expect(typeof chapters().dictionaryVersion).not.toBe(typeof native);
    expect(commands().nativePreview).toBeUndefined();
  });
});
