import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { NativeTranslation } from '../types/NativeEngineTypes';
import { NativeWindowFiller } from '../utils/reader/NativeWindowFiller';
import { rowAt } from '../utils/reader/PanelRows';
import type { Panel, PanelRow } from '../utils/reader/PanelRows';

export interface UseWindowedTranslationOptions {
  lineCount: number;
  /** Topmost line touching the viewport — the same anchor the reading position uses. */
  anchorLine: number;
  viewportLines: number;
  overscanLines: number;
  /** Bumped by `useBookLines` whenever a page lands, so a plan blocked on unfetched lines re-runs. */
  linesVersion: number;
  getLine: (index: number) => string | undefined;
  /** Must be stable: read once, when the filler is built. */
  translateWindow: (text: string) => Promise<NativeTranslation>;
  /** 0 while there is no index. A higher one than a line was made with translates it again. */
  indexVersion: number;
  /** Translation only runs while there is an index and the Reader is the visible tab. */
  isEnabled: boolean;
}

export interface WindowedTranslation {
  /**
   * Each panel's row for a raw file line — see `PanelRow` and GLOSSARY.md's "Reader Panels".
   * Each getter is referentially stable.
   */
  getRow: Readonly<Record<Panel, (index: number) => PanelRow>>;
  /**
   * Changes whenever any row's content does — a page landing, lines landing, an eviction.
   *
   * The getters above read the filler's latest lines and never change identity, which is what
   * lets the panels' `estimateSize` stay stable — but it means a memoized panel cannot tell from
   * them that there is new text to show. This is the value it watches instead.
   */
  contentVersion: number;
  /** True while a fill is in progress, for a quiet indicator rather than a blocking state. */
  isTranslating: boolean;
  /** The Window Filler's settle count while it is settled, `null` while it is not
   * (`NativeWindowSnapshot.isSettled`): each settle is a new value. */
  settle: number | null;
  /** Whether the filler is settled right now, read live rather than as of the last render. */
  isSettledNow: () => boolean;
}

/**
 * The Reader's Window Filler (`src/utils/reader/NativeWindowFiller.ts`, GLOSSARY.md "Window
 * Filler"), adapted to React: one filler per book instance (`BookReader` remounts per book,
 * ADR-050), re-planned from one effect whenever an input changes, read through
 * `useSyncExternalStore`, disposed on unmount. The fill's rules are the filler's and are tested
 * there, without `renderHook`. What stays here is display: the row getters and `contentVersion`.
 */
export function useWindowedTranslation({
  lineCount,
  anchorLine,
  viewportLines,
  overscanLines,
  linesVersion,
  getLine,
  translateWindow,
  indexVersion,
  isEnabled,
}: UseWindowedTranslationOptions): WindowedTranslation {
  const [filler] = useState(() => new NativeWindowFiller(translateWindow));
  const { version, isTranslating, isSettled, settles } = useSyncExternalStore(
    filler.subscribe,
    filler.getSnapshot
  );

  useEffect(() => {
    filler.open();
    return () => filler.dispose();
  }, [filler]);

  // `linesVersion` is an input only as a trigger: `getLine` reads through a ref, so a page
  // landing changes nothing the filler can see except that it is asked again.
  useEffect(() => {
    filler.update({
      lineCount,
      anchorLine,
      viewportLines,
      overscanLines,
      getLine,
      indexVersion,
      isEnabled,
    });
  }, [
    filler,
    anchorLine,
    getLine,
    indexVersion,
    isEnabled,
    lineCount,
    linesVersion,
    overscanLines,
    viewportLines,
  ]);

  // Getters that read the filler's latest lines, so they keep their identity while lines land;
  // `contentVersion` is what tells a memoized panel to look again.
  const stable = useMemo(() => {
    const rowOf =
      (panel: Panel) =>
      (index: number): PanelRow =>
        rowAt(filler.getSnapshot().lines.get(index), panel, getLine(index));
    return {
      getRow: {
        translation: rowOf('translation'),
        original: rowOf('original'),
        characterOnly: rowOf('characterOnly'),
      },
      isSettledNow: (): boolean => filler.getSnapshot().isSettled,
    };
  }, [filler, getLine]);

  return {
    ...stable,
    // Both counters only ever increase, so their sum changes whenever either does.
    contentVersion: linesVersion + version,
    isTranslating,
    settle: isSettled ? settles : null,
  };
}
