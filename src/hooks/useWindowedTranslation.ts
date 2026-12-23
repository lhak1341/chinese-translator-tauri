import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { NativeTranslation } from '../types/NativeEngineTypes';
import { shownRow } from '../utils/reader/NativeLines';
import { NativeWindowFiller } from '../utils/reader/NativeWindowFiller';
import type { Panel, PanelRow } from '../utils/reader/PanelRows';
import { WindowFiller } from '../utils/reader/WindowFiller';
import type { ChunkTranslationResult, GlossResult } from '../utils/reader/WindowedTranslationFill';
import { PACED, type PaceableCall } from '../utils/reader/ReaderEngine';
import type { TranslationChunkCache } from '../utils/reader/TranslationChunkCache';

export type { ChunkTranslationResult, GlossResult } from '../utils/reader/WindowedTranslationFill';

export interface UseWindowedTranslationOptions {
  lineCount: number;
  /** Topmost line touching the viewport — the same anchor the reading position uses. */
  anchorLine: number;
  viewportLines: number;
  overscanLines: number;
  /** Bumped by `useBookLines` whenever a page lands, so a plan blocked on unfetched lines re-runs. */
  linesVersion: number;
  getLine: (index: number) => string | undefined;
  /**
   * One engine call. Must be referentially stable, and must come from `createReaderEngine`
   * (`src/utils/reader/ReaderEngine.ts`) — the `EngineCall` brand is what makes wiring a
   * callback that bypasses the Reader's engine queue a compile error.
   */
  translateChunk: PaceableCall<ChunkTranslationResult>;
  /**
   * The same text through the engine's character-only pass, for the reference panel. Runs
   * *after* the chunk's full translation has already been published, so the gloss costs
   * the translation panel nothing but its own engine time. Must be referentially stable and
   * come from `createReaderEngine`, same as `translateChunk`.
   */
  translateGloss: PaceableCall<GlossResult>;
  /** Bumped on every engine reinitialization; a change invalidates the whole cache. */
  dictionaryVersion: number;
  /** Translation only runs while the engine is ready and the Reader is the visible tab. */
  isEnabled: boolean;
  /** The native engine, and whether the Reader reads with it (`config.reader.nativeEngine`). */
  native: {
    isOn: boolean;
    /** Must be stable: read once, when the filler is built. */
    translateWindow: (text: string) => Promise<NativeTranslation>;
    /** 0 while there is no index. A higher one than a line was made with translates it again. */
    indexVersion: number;
    isVisible: boolean;
  };
  /** A cache warmed before the mount (`ReaderWarmUp.ts`), taken over by the filler as its
   * starting cache. Read once, when the filler is built. */
  startingCache?: TranslationChunkCache | null;
}

export interface WindowedTranslation {
  /**
   * Each panel's row for a raw file line — see `PanelRow` and GLOSSARY.md's "Reader Panels".
   * Each getter is referentially stable until the Reader changes engine.
   */
  getRow: {
    translation: (index: number) => PanelRow;
    original: (index: number) => PanelRow;
    characterOnly: (index: number) => PanelRow;
  };
  /**
   * Changes whenever any row's content does — a page landing, a chunk landing, an eviction.
   *
   * The getters above read through refs and never change identity, which is what lets the
   * panels' `estimateSize` stay stable — but it means a memoized panel cannot tell from
   * them that there is new text to show. This is the value it watches instead.
   */
  contentVersion: number;
  /** True while a fill is in progress, for a quiet indicator rather than a blocking state. */
  isTranslating: boolean;
  /** The Window Filler's settle count while it is settled, `null` while it is not
   * (`WindowFillerSnapshot.isSettled`): each settle is a new value. */
  settle: number | null;
  /** Whether the filler is settled right now, read live rather than as of the last render. */
  isSettledNow: () => boolean;
}

/**
 * The Reader's Window Filler (`src/utils/reader/WindowFiller.ts`, GLOSSARY.md "Window
 * Filler"), adapted to React: one filler per book instance, re-planned from one effect
 * whenever an input changes, read through `useSyncExternalStore`, disposed on unmount. The
 * fill's rules — planning, the two staleness signals, the cache, when `isTranslating`
 * clears — are the filler's and are tested there, without `renderHook`.
 *
 * What stays here is display: the row getters, which hand the filler's rows to `rowAt`
 * (which decides blankness from the line), and `contentVersion`.
 *
 * `translateChunk`/`translateGloss` are read once, when the filler is built — they must be
 * stable, and `BookReader` remounts per book (ADR-050). The filler's calls pass `PACED`, so
 * each holds the frame budget at its engine turn; `fillPlan` sees plain `(text) => Promise`
 * functions (src/utils/reader/CLAUDE.md).
 *
 * **The switch between the two engines is here** (#165): one filler for each, and only the one in
 * use is asked for anything. A row it has not filled yet shows the other's, so changing the
 * setting never takes text off the screen. While the setting is off the native one stays empty.
 */
export function useWindowedTranslation({
  lineCount,
  anchorLine,
  viewportLines,
  overscanLines,
  linesVersion,
  getLine,
  translateChunk,
  translateGloss,
  dictionaryVersion,
  isEnabled,
  native,
  startingCache,
}: UseWindowedTranslationOptions): WindowedTranslation {
  const [filler] = useState(
    () =>
      new WindowFiller(
        {
          translateChunk: (text: string) => translateChunk(text, PACED),
          translateGloss: (text: string) => translateGloss(text, PACED),
        },
        startingCache ?? undefined
      )
  );
  const [nativeFiller] = useState(() => new NativeWindowFiller(native.translateWindow));
  const { isOn: isNativeOn, indexVersion } = native;
  const isNativeEnabled = isNativeOn && native.isVisible && indexVersion > 0;
  const todaySnapshot = useSyncExternalStore(filler.subscribe, filler.getSnapshot);
  const nativeSnapshot = useSyncExternalStore(nativeFiller.subscribe, nativeFiller.getSnapshot);
  const { isTranslating, isSettled } = isNativeOn ? nativeSnapshot : todaySnapshot;
  const isSettledNow = useCallback(
    (): boolean => (isNativeOn ? nativeFiller : filler).getSnapshot().isSettled,
    [filler, nativeFiller, isNativeOn]
  );

  useEffect(() => {
    filler.open();
    nativeFiller.open();
    return () => {
      filler.dispose();
      nativeFiller.dispose();
    };
  }, [filler, nativeFiller]);

  // `linesVersion` is an input only as a trigger: `getLine` reads through a ref, so a page
  // landing changes nothing the filler can see except that it is asked again.
  useEffect(() => {
    filler.update({
      lineCount,
      anchorLine,
      viewportLines,
      overscanLines,
      getLine,
      dictionaryVersion,
      isEnabled: isEnabled && !isNativeOn,
    });
    nativeFiller.update({
      lineCount,
      anchorLine,
      viewportLines,
      overscanLines,
      getLine,
      indexVersion,
      isEnabled: isNativeEnabled,
    });
  }, [
    nativeFiller,
    indexVersion,
    isNativeOn,
    isNativeEnabled,
    filler,
    anchorLine,
    dictionaryVersion,
    getLine,
    isEnabled,
    lineCount,
    linesVersion,
    overscanLines,
    viewportLines,
  ]);

  // Getters that read the fillers' latest rows, so they keep their identity while rows land;
  // `contentVersion` is what tells a memoized panel to look again.
  const getRow = useMemo(() => {
    const rowOf =
      (panel: Panel) =>
      (index: number): PanelRow =>
        shownRow(
          {
            isNativeOn,
            native: nativeFiller.getSnapshot().lines,
            today: filler.getSnapshot().rows,
          },
          panel,
          index,
          getLine(index)
        );
    return {
      translation: rowOf('translation'),
      original: rowOf('original'),
      characterOnly: rowOf('characterOnly'),
    };
  }, [filler, nativeFiller, getLine, isNativeOn]);

  // The counters only ever increase, so their sum changes whenever one does.
  return {
    getRow,
    contentVersion: linesVersion + todaySnapshot.version + nativeSnapshot.version,
    isTranslating,
    settle: isSettled ? todaySnapshot.settles + nativeSnapshot.settles : null,
    isSettledNow,
  };
}
