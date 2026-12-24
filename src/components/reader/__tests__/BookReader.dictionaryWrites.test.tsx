/**
 * A Dictionary Store write does not re-render `BookReader`'s body (ADR-117 addendum): the
 * Reader stays mounted behind the Dictionary tab, so every edit made there would otherwise
 * render it again. Its two dictionary readers run for real here, under the real
 * `DictionaryProvider`: `useCandidateFinder` (the finder's store) and `useReaderCommands`
 * (the quick-add openers). With the Candidate finder open, the write re-renders the panel
 * alone, which reads the dictionaries itself.
 *
 * A body render is counted by calls to `useReaderPanels`, which the body calls once per
 * render. Its own file: the children are spies here (`src/test/CLAUDE.md`, "Count re-renders").
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DictionaryProvider, useDictionary } from '../../dictionary/DictionaryContext';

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
  return {
    bodyRenders: 0,
    panelRenders: 0,
    probeRenders: 0,
    addEntry: null as null | ((id: string, source: string, translation: string) => Promise<void>),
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
  };
});

// The provider's own dependencies, as `DictionaryContext.unread.test.tsx` fakes them.
vi.mock(import('../../dictionary/DictionaryTypes'), () => ({
  getDictionaryTypes: vi.fn().mockResolvedValue({ properNouns: {}, phrases: {} }),
}));
vi.mock(import('../../../utils/appConfig'), () => ({
  loadAppConfig: vi.fn().mockResolvedValue({ session: { lastSelectedDictionary: null } }) as never,
  saveAppConfig: vi.fn().mockResolvedValue(undefined) as never,
}));
vi.mock(import('../../../utils/toast'), () => ({
  default: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  }) as never,
}));

vi.mock(import('../../../utils/reader/records/BookRecordsBackend'), async (importOriginal) => ({
  ...(await importOriginal()),
  setReadingPosition: () => Promise.resolve(),
}));
vi.mock(import('../../EngineContext'), () => ({
  useEngine: () => ({ enginePhase: 'ready', engineVersion: 1, engineAccess: {} }) as never,
}));
vi.mock(import('../../BookBindingContext'), () => ({
  useBookBindingActions: () =>
    ({ openDialog: () => {}, loadQuickAddView: () => Promise.resolve(null) }) as never,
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
vi.mock(import('../../../hooks/useCandidateReading'), () => ({
  useCandidateReading: () => ({}) as never,
}));
vi.mock(import('../../../hooks/useSelectionMapper'), () => ({ useSelectionMapper: () => {} }));
vi.mock(import('../../HotkeyHandler'), () => ({ default: () => null }));
vi.mock(import('../ReaderBinding'), () => ({
  BindingButton: () => null,
  BindingNotices: () => null,
  BookBindingDialog: () => null,
}));
vi.mock(import('../ChapterPanel'), () => ({ default: () => null }));
// The real panel reads the Dictionary Store; this one does too, and counts.
vi.mock(import('../CandidateFinderPanel'), () => ({
  default: (() => {
    useDictionary();
    fixture.panelRenders += 1;
    return null;
  }) as never,
}));
vi.mock(import('../CommandPalette'), () => ({ default: () => null }));
vi.mock(import('../OmissionsDialog'), () => ({ default: () => null }));
vi.mock(import('../LineJumpField'), () => ({ default: () => null }));
vi.mock(import('../ReaderEngineErrorBanner'), () => ({ default: () => null }));
vi.mock(import('../ReaderPanel'), () => ({ default: (() => null) as never }));

import BookReader from '../BookReader';

/** A sibling consumer of the whole context: it re-rendering shows the write was published. */
const Probe: React.FC = () => {
  const { addEntry } = useDictionary();
  fixture.addEntry = addEntry;
  fixture.probeRenders += 1;
  return null;
};

const noop = (): void => {};
const props = {
  book: { fingerprint: 'fp1', lineCount: 75_000, title: 'Book', fileName: 'book.txt' },
  encoding: { label: 'UTF-8', strictlyClean: true, overridden: false },
  record: { position: null, omissions: [], chapterOutline: null, manualChapterPattern: null },
  isActive: false,
  engine: {
    translateChunk: vi.fn(),
    translateGloss: vi.fn(),
    translateOutlineBatch: vi.fn(),
    glossCandidate: vi.fn(),
    native: { translateWindow: vi.fn(), previewAt: vi.fn() },
  },
  isNativeEngineOn: false,
  shelf: { books: [], switchBook: noop, reopenWithEncoding: noop },
  onBack: vi.fn(),
  onOmissionsChange: vi.fn(),
  openBindingDialog: vi.fn(),
  warmCache: null,
  rememberViewport: vi.fn(),
} as unknown as React.ComponentProps<typeof BookReader>;

beforeEach(() => {
  fixture.bodyRenders = 0;
  fixture.panelRenders = 0;
  fixture.probeRenders = 0;
  fixture.addEntry = null;
  (window as unknown as { electronAPI: unknown }).electronAPI = {
    loadDictionariesParallel: vi.fn(async (ids: string[]) => ({
      total: ids.length,
      successful: ids.length,
      failed: 0,
      results: ids.map((id) => ({ dictionary_id: id, success: true, data: {} })),
    })),
    loadDictionary: vi.fn(async () => ({ success: true, data: {} })),
    saveDictionary: vi.fn(async () => ({ success: true })),
  };
});

async function renderLoaded(): Promise<void> {
  render(
    <DictionaryProvider>
      <Probe />
      <BookReader {...props} />
    </DictionaryProvider>
  );
  // Settled once the startup load has published: an Add waits behind it otherwise.
  await waitFor(() => expect(fixture.addEntry).not.toBeNull());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function addAnEntry(): Promise<void> {
  await act(async () => {
    await fixture.addEntry!('properNouns', '李四', 'Lý Tứ');
  });
}

describe('BookReader and Dictionary Store writes', () => {
  it('a write does not render the body again, with the finder closed', async () => {
    await renderLoaded();
    const body = fixture.bodyRenders;
    const probe = fixture.probeRenders;

    await addAnEntry();

    expect(fixture.probeRenders).toBeGreaterThan(probe);
    expect(fixture.bodyRenders).toBe(body);
  });

  it('with the finder open, a write renders the panel again and not the body', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByTitle('Find proper nouns missing from the dictionaries'));
    expect(fixture.panelRenders).toBeGreaterThan(0);
    const body = fixture.bodyRenders;
    const panel = fixture.panelRenders;

    await addAnEntry();

    expect(fixture.panelRenders).toBeGreaterThan(panel);
    expect(fixture.bodyRenders).toBe(body);
  });
});
