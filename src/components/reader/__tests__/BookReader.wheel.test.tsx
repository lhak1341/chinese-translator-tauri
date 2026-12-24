/**
 * A wheel anywhere over the three panels hands a running re-anchor back to the reader. The
 * Reader hears it through a React `onWheel` on the panels' common parent, never a `window`
 * listener (#90, `src/utils/reader/panels/CLAUDE.md`). The real `useReadingAnchor` runs here; the panels are stubs that
 * keep only what the wiring needs (a follower's own `onWheel`, which a wheel bubbles past).
 */
import React, { useSyncExternalStore } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const fixture = vi.hoisted(() => {
  const scrollElement = document.createElement('div');
  // jsdom has no layout; a zero-height element reads as "not laid out yet".
  Object.defineProperty(scrollElement, 'clientHeight', { value: 800, configurable: true });
  const virtualizer = {
    scrollToIndex: () => {},
    getVirtualItems: () => [
      { index: 4200, start: 0, size: 40 },
      { index: 4201, start: 40, size: 40 },
    ],
  };
  const scrollRef = { current: scrollElement };
  const noop = (): void => {};
  const engineListeners = new Set<() => void>();
  const follower = (): Record<string, unknown> => ({
    scrollRef: { current: null },
    virtualizer,
    rows: [],
    totalSize: 0,
    onScroll: noop,
    isFollower: true,
    // What the real `forwardWheelToMaster` is: the follower's own handler. The wheel must
    // still bubble past it.
    onWheel: noop,
  });
  return {
    scrollElement,
    engine: { enginePhase: 'ready', engineVersion: 1 },
    subscribeEngine: (listener: () => void) => {
      engineListeners.add(listener);
      return () => engineListeners.delete(listener);
    },
    notifyEngine: () => engineListeners.forEach((listener) => listener()),
    readerPanels: {
      master: { scrollRef, virtualizer },
      relayout: noop,
      panels: {
        translation: { scrollRef, virtualizer, rows: [], totalSize: 0, onScroll: noop },
        original: follower(),
        characterOnly: follower(),
      },
      pageBy: noop,
    },
    bookLines: { getLine: () => '', linesVersion: 0, requestRange: noop, error: null },
    windowed: {
      getRow: { original: noop, characterOnly: noop, translation: noop },
      contentVersion: 0,
      // A refill running is what keeps a reload's re-anchor going frame after frame.
      isTranslating: true,
      settle: noop,
      isSettledNow: () => false,
    },
    highlight: { highlight: null, toggleHighlight: noop },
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
// A context in the app: a new engine re-renders its consumers, memoized `BookReader` included.
vi.mock(import('../../EngineContext'), () => ({
  useEngine: () => {
    useSyncExternalStore(fixture.subscribeEngine, () => fixture.engine.engineVersion);
    return fixture.engine as never;
  },
}));
vi.mock(import('../../../hooks/useReaderPanels'), () => ({
  useReaderPanels: () => fixture.readerPanels as never,
}));
vi.mock(import('../../../hooks/useBookLines'), () => ({ useBookLines: () => fixture.bookLines }));
vi.mock(import('../../../hooks/useWindowedTranslation'), () => ({
  useWindowedTranslation: () => fixture.windowed as never,
}));
vi.mock(import('../../../hooks/useReaderHighlight'), () => ({
  useReaderHighlight: () => fixture.highlight,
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
  useReaderCommands: () => fixture.commands as never,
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
vi.mock(import('../ReaderPanel'), () => ({
  default: (({
    variant,
    onScroll,
    onWheel,
  }: {
    variant: string;
    onScroll?: () => void;
    onWheel?: () => void;
  }) => <div data-testid={variant} onScroll={onScroll} onWheel={onWheel} />) as never,
}));

import BookReader from '../BookReader';

const frames: FrameRequestCallback[] = [];

beforeEach(() => {
  frames.length = 0;
  fixture.engine.engineVersion = 1;
  fixture.scrollElement.scrollTop = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames.length = 0;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderReader() {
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
    openBindingDialog: vi.fn(),
    warmCache: null,
    rememberViewport: vi.fn(),
  } as unknown as React.ComponentProps<typeof BookReader>;
  render(<BookReader {...props} />);
  return { rerender: () => act(() => fixture.notifyEngine()) };
}

describe('BookReader wheel', () => {
  it('a wheel over a follower panel ends a running re-anchor', () => {
    const { rerender } = renderReader();
    fixture.scrollElement.scrollTop = 50;
    fireEvent.scroll(screen.getByTestId('translation'));
    fixture.scrollElement.scrollTop = 500;
    fixture.engine.engineVersion = 2;
    rerender();
    expect(frames.length).toBeGreaterThan(0);

    fireEvent.wheel(screen.getByTestId('original'));

    expect(frames).toHaveLength(0);
  });
});
