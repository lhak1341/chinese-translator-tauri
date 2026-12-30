import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import { anchorAtOffset, clampOffset, offsetForAnchor } from '../utils/reader/panels/PanelSync';
import type { RowMetrics } from '../utils/reader/panels/PanelSync';

/** Pixels of disagreement tolerated before a follower is written: a write too small to see still
 * costs a scroll event. */
const OFFSET_EPSILON_PX = 0.5;

/** Pixels a follower's own scroll event may differ from the offset it settled on after the last
 * write and still count as that write coming back. */
const ECHO_EPSILON_PX = 1;

export interface SyncPanel {
  scrollRef: React.RefObject<HTMLElement | null>;
  metrics: RowMetrics;
}

export interface UsePanelSyncOptions {
  master: SyncPanel;
  followers: readonly SyncPanel[];
  lineCount: number;
}

export interface PanelSyncHandle {
  onMasterScroll: () => void;
  onFollowerScroll: (index: number) => void;
  /** Re-align the followers without a scroll event: a row measured at a new height moves every row
   * below it in its own panel only. */
  resync: () => void;
}

/**
 * Keeps the line being read level across panels of different natural heights, one way:
 * the master drives, the followers are written.
 *
 * **Written once per animation frame**: a scroll event can fire many times per frame, and each
 * follower write is a layout read plus a layout write. The scroll handler drives it, not an
 * intersection observer, whose callbacks arrive late enough to show the followers lagging.
 *
 * **A follower never drives.** Writing its `scrollTop` fires its own scroll event, which is
 * recognized by its offset and ignored. Any other follower scroll (Tab focus into a row, a
 * selection drag, the browser clamping an offset after the content shrank) re-aligns the followers
 * from the master.
 */
export function usePanelSync({
  master,
  followers,
  lineCount,
}: UsePanelSyncOptions): PanelSyncHandle {
  // The callbacks below are stable, since they reach memoized panels, but must see this render's
  // panels and line count.
  const liveRef = useRef({ master, followers, lineCount });
  liveRef.current = { master, followers, lineCount };

  const frameRef = useRef<number | null>(null);
  /** Per follower, the offset its echo will report. */
  const writtenRef = useRef<Array<number | undefined>>([]);

  const writeFollowers = useCallback((): void => {
    const { master: driver, followers: current, lineCount: count } = liveRef.current;
    const driverEl = driver.scrollRef.current;
    if (!driverEl) return;

    const anchor = anchorAtOffset(driverEl.scrollTop, driver.metrics, count);
    if (!anchor) return;

    current.forEach((panel, index) => {
      const element = panel.scrollRef.current;
      if (!element) return;
      const target = clampOffset(
        offsetForAnchor(anchor, panel.metrics),
        element.scrollHeight,
        element.clientHeight
      );
      if (Math.abs(element.scrollTop - target) < OFFSET_EPSILON_PX) return;
      element.scrollTop = target;
      // Read back, not `target`: the echo reports the offset the browser settled on.
      writtenRef.current[index] = element.scrollTop;
    });
  }, []);

  const schedule = useCallback((): void => {
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      writeFollowers();
    });
  }, [writeFollowers]);

  const onFollowerScroll = useCallback(
    (index: number): void => {
      const element = liveRef.current.followers[index]?.scrollRef.current;
      if (!element) return;
      const written = writtenRef.current[index];
      if (written !== undefined && Math.abs(element.scrollTop - written) < ECHO_EPSILON_PX) {
        return;
      }
      schedule();
    },
    [schedule]
  );

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, []);

  return { onMasterScroll: schedule, onFollowerScroll, resync: schedule };
}
