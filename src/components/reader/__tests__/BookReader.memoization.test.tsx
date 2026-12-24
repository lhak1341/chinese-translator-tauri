/**
 * `BookReader` is memoized and reads nothing from the binding, so the reopen's config write
 * (`rememberReading`) and binding publishes, which re-render `ReaderTab`, stop re-rendering
 * it (#108, #116). Its own file: the children are spies here (`src/test/CLAUDE.md`,
 * "Count re-renders").
 *
 * A body render is counted by calls to `useReaderPanels`, which the body calls once per
 * render.
 */
import React, { useSyncExternalStore } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render } from '@testing-library/react';

const fixture = vi.hoisted(() => {
  const noop = (): void => {};
  const virtualizer = { scrollToIndex: noop, getVirtualItems: () => [] };
  const panel = {
    scrollRef: { current: null },
    virtualizer,
    rows: [],
    totalSize: 0,
    onScroll: noop,
  };
  const listeners = new Set<() => void>();
  let bindingVersion = 0;
  return {
    bodyRenders: 0,
    commandsOptions: null as null | { openBindingDialog?: unknown },
    binding: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => bindingVersion,
      publish: () => {
        bindingVersion += 1;
        listeners.forEach((listener) => listener());
      },
    },
    readerPanels: {
      master: { scrollRef: { current: null }, virtualizer },
      relayout: noop,
      panels: {
        translation: panel,
        original: { ...panel, isFollower: true, onWheel: noop },
        characterOnly: { ...panel, isFollower: true, onWheel: noop },
      },
      pageBy: noop,
    },
    bookLines: { getLine: () => '', linesVersion: 0, requestRange: noop, error: null },
    windowed: {
      getRow: { original: noop, characterOnly: noop, translation: noop },
      contentVersion: 0,
      isTranslating: false,
      settle: noop,
      isSettledNow: () => true,
    },
    chapters: {
      step: noop,
      canStep: () => false,
      current: null,
      headers: [],
      displayTitle: () => '',
      override: null,
    },
    finder: { cancel: noop, run: noop, snapshot: null },
    commands: {
      actions: {},
      paletteCommands: [],
      hotkeyProps: {},
      palette: { isOpen: false, close: noop },
      quickAddDialog: null,
    },
  };
});

vi.mock(import('../../../utils/reader/records/BookRecordsBackend'), () => ({
  setReadingPosition: () => Promise.resolve(),
}));
vi.mock(import('../../EngineContext'), () => ({
  useEngine: () => ({ enginePhase: 'ready', engineVersion: 1 }) as never,
}));
// A binding whose every publish re-renders its subscribers, as the real store does.
vi.mock(import('../../BookBindingContext'), () => ({
  useBookBindingActions: () => {
    useSyncExternalStore(fixture.binding.subscribe, fixture.binding.getSnapshot);
    return { openDialog: () => {} } as never;
  },
}));
vi.mock(import('../../../hooks/useReaderPanels'), () => ({
  useReaderPanels: () => {
    fixture.bodyRenders += 1;
    return fixture.readerPanels as never;
  },
}));
vi.mock(import('../../../hooks/useBookLines'), () => ({ useBookLines: () => fixture.bookLines }));
vi.mock(import('../../../hooks/useWindowedTranslation'), () => ({
  useWindowedTranslation: () => fixture.windowed as never,
}));
vi.mock(import('../../../hooks/useReaderHighlight'), () => ({
  useReaderHighlight: () => ({ highlight: null, toggleHighlight: () => {} }),
}));
vi.mock(import('../../../hooks/useReadingAnchor'), () => ({
  useReadingAnchor: () => ({ anchorLine: 0, scrollToLine: () => {} }) as never,
}));
vi.mock(import('../../../hooks/useChapters'), () => ({
  useChapters: () => fixture.chapters as never,
}));
vi.mock(import('../../../hooks/useCandidateFinder'), () => ({
  useCandidateFinder: () => fixture.finder as never,
}));
vi.mock(import('../../../hooks/useCandidateReading'), () => ({
  useCandidateReading: () => ({}) as never,
}));
vi.mock(import('../../../hooks/useReaderCommands'), () => ({
  useReaderCommands: (options: unknown) => {
    fixture.commandsOptions = options as { openBindingDialog?: unknown };
    return fixture.commands as never;
  },
}));
vi.mock(import('../../../hooks/useSelectionMapper'), () => ({ useSelectionMapper: () => {} }));
vi.mock(import('../../HotkeyHandler'), () => ({ default: () => null }));
vi.mock(import('../ReaderBinding'), () => ({
  BindingButton: () => null,
  BindingNotices: () => null,
  BookBindingDialog: () => null,
}));
vi.mock(import('../ChapterPanel'), () => ({ default: () => null }));
vi.mock(import('../CandidateFinderPanel'), () => ({ default: () => null }));
vi.mock(import('../CommandPalette'), () => ({ default: () => null }));
vi.mock(import('../OmissionsDialog'), () => ({ default: () => null }));
vi.mock(import('../LineJumpField'), () => ({ default: () => null }));
vi.mock(import('../ReaderEngineErrorBanner'), () => ({ default: () => null }));
vi.mock(import('../ReaderPanel'), () => ({ default: (() => null) as never }));

import BookReader from '../BookReader';
import {
  getEngineIndexVersion,
  publishEngineIndexVersion,
} from '../../../utils/dictionary/EngineIndexVersion';

const openDialog = vi.fn();
const props = {
  book: { fingerprint: 'fp1', lineCount: 75_000, title: 'Book', fileName: 'book.txt' },
  encoding: { label: 'UTF-8', strictlyClean: true, overridden: false },
  record: { position: null, omissions: [], chapterOutline: null, manualChapterPattern: null },
  isActive: true,
  engine: {
    translateChunk: vi.fn(),
    translateGloss: vi.fn(),
    translateOutlineBatch: vi.fn(),
    glossCandidate: vi.fn(),
    native: { translateWindow: vi.fn(), previewAt: vi.fn() },
  },
  isNativeEngineOn: false,
  shelf: {},
  onBack: vi.fn(),
  onOmissionsChange: vi.fn(),
  openBindingDialog: openDialog,
  warmCache: null,
  rememberViewport: vi.fn(),
} as unknown as React.ComponentProps<typeof BookReader>;

beforeEach(() => {
  fixture.bodyRenders = 0;
  fixture.commandsOptions = null;
});

describe('BookReader memoization', () => {
  it('does not render again when its parent re-renders with the same props', () => {
    const view = render(<BookReader {...props} />);
    const afterMount = fixture.bodyRenders;

    view.rerender(<BookReader {...props} />);

    expect(fixture.bodyRenders).toBe(afterMount);
  });

  it('does not render again on a binding publish', () => {
    render(<BookReader {...props} />);
    const afterMount = fixture.bodyRenders;

    act(() => fixture.binding.publish());

    expect(fixture.bodyRenders).toBe(afterMount);
  });

  it('renders again on a new engine index only while it reads with that engine', () => {
    const view = render(<BookReader {...props} />);
    const afterMount = fixture.bodyRenders;
    act(() => publishEngineIndexVersion(getEngineIndexVersion() + 1));
    expect(fixture.bodyRenders).toBe(afterMount);

    view.rerender(<BookReader {...props} isNativeEngineOn />);
    const afterSwitch = fixture.bodyRenders;
    act(() => publishEngineIndexVersion(getEngineIndexVersion() + 1));
    expect(fixture.bodyRenders).toBe(afterSwitch + 1);
  });

  it('opens the binding dialog through the opener it is given', () => {
    render(<BookReader {...props} />);
    expect(fixture.commandsOptions?.openBindingDialog).toBe(openDialog);
  });
});
