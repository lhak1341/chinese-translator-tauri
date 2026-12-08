/**
 * The in-app half of `bun run profile:reader` (`scripts/profile-reader.mjs`, which builds
 * and launches the app and reads what this sends).
 *
 * Imported by `main.jsx` only when `import.meta.env.MODE === 'profile'`, so no other build
 * contains it. It installs `globalThis.__readerProbe` (the target of
 * `ProfilingHooks.ts`), records every frame over 34 ms, drives the Reader through the
 * scenario the driver serves at `/__profile/config`, and posts NDJSON events to
 * `/__profile/log`. Both endpoints exist only on the profile build's `vite preview`.
 *
 * It also wraps each Reader panel's virtualizer (`reportVirtualizer`) to log every rebuild of
 * its row positions (`getMeasurements` recomputing: the rows it walked, from the first changed
 * row to the end of the book), and replaces `ResizeObserver` before the app starts so each
 * delivery to a panel is timed, with the rebuilds that ran inside it.
 *
 * "Translated text shown" is the first frame in which the Translation panel's visible rows
 * hold Vietnamese and none of them still holds Chinese (`lang="zh"` with text).
 */
import type { EngineCallTiming, ReaderProbe } from './ProfilingHooks';

export interface ProfileConfig {
  scenario: 'boot' | 'open' | 'scroll';
  /** The Chinese title of the book measured, as the shelf shows it. */
  book: string;
  /** The Chinese title of the book opened first in `open`, so the measured book's open is not the first. */
  via: string;
  /** Pixels per second for `scroll`. */
  scrollSpeed: number;
  scrollMs: number;
  /** How long each step keeps recording after its text is shown. */
  afterMs: number;
  /** Longest a step may wait for its text before it is recorded as timed out. */
  stepTimeoutMs: number;
  /**
   * `--timeline`: before the measured open, wait for a click on a button the probe shows, so
   * a person can start a Web Inspector Timeline recording first; show when the run is done.
   */
  timeline: boolean;
}

type ProbeEvent = Record<string, unknown>;

const LONG_FRAME_MS = 34;

let step = 'boot';
const pending: string[] = [];

/** Kinds also marked on a Web Inspector Timeline, to line a recording up with the NDJSON. */
const MARKED_KINDS = new Set(['click', 'mounted', 'longFrame', 'shown']);

function log(kind: string, data: ProbeEvent = {}): void {
  // A no-op unless a Timeline is recording.
  if (MARKED_KINDS.has(kind)) console.timeStamp(`${step}:${kind}`);
  pending.push(JSON.stringify({ t: Math.round(performance.now()), step, kind, ...data }));
}

async function flush(): Promise<void> {
  if (pending.length === 0) return;
  const body = pending.splice(0).join('\n');
  try {
    await fetch('/__profile/log', { method: 'POST', body });
  } catch {
    // The driver reads what arrived; a lost batch shows up as a gap, not a crash.
  }
}

const round1 = (ms: number): number => Math.round(ms * 10) / 10;

/**
 * The parts of a `@tanstack/virtual-core` Virtualizer the probe reads. `getMeasurements` and
 * `pendingMin` are private in its types; `getMeasurements` is a memo, so a result that is a
 * new array is a rebuild, and `pendingMin` is the first row it rebuilds from.
 */
interface ProbedVirtualizer {
  getMeasurements: () => unknown;
  options: { count: number };
  pendingMin?: number | null;
  scrollElement: Element | null;
}

/** Every panel virtualizer seen, by panel name. A reopened book adds a new set. */
const virtualizers = new Map<ProbedVirtualizer, string>();

/** The rebuilds inside the ResizeObserver delivery running now, if one is. */
let delivery: { rebuilds: number; rows: number; ms: number } | null = null;

function instrumentVirtualizer(panel: string, instance: object): void {
  const virtualizer = instance as ProbedVirtualizer;
  if (virtualizers.has(virtualizer)) return;
  virtualizers.set(virtualizer, panel);
  const inner = virtualizer.getMeasurements;
  let last: unknown;
  // Its own callers reach it as `this.getMeasurements()`, so replacing the property sees them.
  virtualizer.getMeasurements = () => {
    const from = virtualizer.pendingMin ?? 0;
    const count = virtualizer.options.count;
    const started = performance.now();
    const result = inner();
    if (result === last) return result;
    last = result;
    const ms = performance.now() - started;
    const rows = Math.max(0, count - from);
    if (delivery) {
      delivery.rebuilds++;
      delivery.rows += rows;
      delivery.ms += ms;
    }
    log('rebuild', { panel, rows, from, count, ms: round1(ms), inResize: delivery !== null });
    return result;
  };
}

/** The panel whose scroller holds `target`, or null outside the Reader's panels. */
function panelOf(target: Element | undefined): string | null {
  if (!target) return null;
  for (const [virtualizer, panel] of virtualizers) {
    if (virtualizer.scrollElement?.isConnected && virtualizer.scrollElement.contains(target)) {
      return panel;
    }
  }
  return null;
}

const NativeResizeObserver = globalThis.ResizeObserver;
class TimedResizeObserver extends NativeResizeObserver {
  constructor(callback: ResizeObserverCallback) {
    super((entries, observer) => {
      // Read before the callback, which can unmount rows, and from a row still mounted: a
      // delivery also reports rows already removed, which no scroller contains.
      const target = (entries.find((entry) => entry.target.isConnected) ?? entries[0])?.target;
      const panel = panelOf(target);
      const outer = delivery;
      const mine = { rebuilds: 0, rows: 0, ms: 0 };
      delivery = mine;
      const started = performance.now();
      try {
        callback(entries, observer);
      } finally {
        const ms = performance.now() - started;
        delivery = outer;
        // Deliveries outside the panels are logged only when they cost something.
        if (panel !== null || ms >= 2) {
          log('resize', {
            panel: panel ?? 'other',
            // What an unattributed delivery observed, to tell which code owns it.
            ...(panel === null && target
              ? {
                  target: `${target.tagName.toLowerCase()}.${String(target.className).slice(0, 60)}`,
                }
              : {}),
            entries: entries.length,
            ms: round1(ms),
            rebuilds: mine.rebuilds,
            rebuildRows: mine.rows,
            rebuildMs: round1(mine.ms),
          });
        }
      }
    });
  }
}
globalThis.ResizeObserver = TimedResizeObserver;

const probe: ReaderProbe = {
  engineCall: (timing: EngineCallTiming) =>
    log(timing.kind, {
      chars: timing.chars,
      waitMs: Math.round(timing.waitMs),
      runMs: round1(timing.runMs),
    }),
  commit: (id, phase, actualMs) => log('commit', { id, phase, ms: round1(actualMs) }),
  virtualizer: instrumentVirtualizer,
};
(globalThis as { __readerProbe?: ReaderProbe }).__readerProbe = probe;

const frameListeners = new Set<(now: number) => void>();
let lastFrame = performance.now();
function onFrame(now: number): void {
  const gap = now - lastFrame;
  if (gap > LONG_FRAME_MS) log('longFrame', { ms: Math.round(gap) });
  lastFrame = now;
  for (const listener of frameListeners) listener(now);
  requestAnimationFrame(onFrame);
}
requestAnimationFrame(onFrame);
setInterval(() => void flush(), 250);

/** Resolves with the time of the first frame in which `test` holds, or null past `timeoutMs`. */
function untilFrame(test: () => boolean, timeoutMs: number): Promise<number | null> {
  const started = performance.now();
  return new Promise((resolve) => {
    const listener = (now: number): void => {
      if (test()) {
        frameListeners.delete(listener);
        resolve(now);
      } else if (now - started > timeoutMs) {
        frameListeners.delete(listener);
        resolve(null);
      }
    };
    frameListeners.add(listener);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function backButton(): HTMLButtonElement | null {
  return (
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Back'
    ) ?? null
  );
}

/** The open book's file name, from the reader header, or null on the shelf. */
function openFileName(): string | null {
  const back = backButton();
  const title = back?.parentElement?.querySelector('span[title]');
  return title?.getAttribute('title') ?? null;
}

function isOpen(chineseTitle: string): boolean {
  const name = openFileName();
  return name !== null && name.replace(/\.[^.]+$/, '').endsWith(chineseTitle);
}

function shelfButton(chineseTitle: string): HTMLButtonElement | null {
  const label = Array.from(document.querySelectorAll('[title]')).find(
    (element) => element.getAttribute('title') === chineseTitle && element.closest('button')
  );
  return label?.closest('button') ?? null;
}

function translationScroller(): HTMLElement | null {
  const header = Array.from(document.querySelectorAll('section > header')).find(
    (element) => element.textContent?.trim() === 'Translation'
  );
  return (header?.nextElementSibling as HTMLElement | null) ?? null;
}

/** Whether the Translation panel shows Vietnamese in every visible row that has text. */
function translatedTextShown(): boolean {
  const scroller = translationScroller();
  if (!scroller) return false;
  const view = scroller.getBoundingClientRect();
  if (view.height === 0) return false;
  let vietnamese = 0;
  for (const row of Array.from(scroller.querySelectorAll<HTMLElement>('[data-index]'))) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= view.top || box.top >= view.bottom) continue;
    const line = row.querySelector('p');
    if (!line || (line.textContent ?? '').trim() === '') continue;
    if (line.getAttribute('lang') === 'zh' || line.querySelector('[lang="zh"]')) return false;
    vietnamese++;
  }
  return vietnamese > 0;
}

async function measure(label: string, startedAt: number, config: ProfileConfig): Promise<void> {
  step = label;
  const shownAt = await untilFrame(translatedTextShown, config.stepTimeoutMs);
  log('shown', {
    label,
    ms: shownAt === null ? null : Math.round(shownAt - startedAt),
    timedOut: shownAt === null,
  });
  step = `${label}-after`;
  await sleep(config.afterMs);
}

async function back(label: string): Promise<void> {
  step = `${label}-back`;
  backButton()?.click();
  await untilFrame(() => backButton() === null, 10_000);
  // Let the shelf settle so its own frames are not charged to the open.
  await sleep(1_500);
}

/** A fixed banner; with `onClick`, resolves when it is clicked and removes itself. */
function banner(text: string, onClick?: () => void): HTMLElement {
  const element = document.createElement(onClick ? 'button' : 'div');
  element.textContent = text;
  element.setAttribute(
    'style',
    'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;' +
      'padding:10px 16px;font:600 14px system-ui;background:#c2410c;color:#fff;' +
      'border:0;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3)'
  );
  if (onClick) element.addEventListener('click', onClick, { once: true });
  document.body.append(element);
  return element;
}

/** Waits for a click on the banner, then lets that click's own frames pass. */
async function waitForRecording(chineseTitle: string): Promise<void> {
  step = 'waitForRecording';
  await new Promise<void>((resolve) => {
    const element = banner(
      `Start the Timeline recording, then click here to open ${chineseTitle}`,
      () => {
        element.remove();
        resolve();
      }
    );
  });
  await sleep(1_500);
}

async function openFromShelf(label: string, chineseTitle: string, config: ProfileConfig) {
  if (backButton()) await back(label);
  if (config.timeline && label === 'open') await waitForRecording(chineseTitle);
  const button = shelfButton(chineseTitle);
  if (!button) throw new Error(`No shelf entry titled ${chineseTitle}`);
  step = label;
  const clickedAt = performance.now();
  log('click', { label, book: chineseTitle });
  button.click();
  const mountedAt = await untilFrame(() => isOpen(chineseTitle), 10_000);
  log('mounted', { ms: mountedAt === null ? null : Math.round(mountedAt - clickedAt) });
  await measure(label, clickedAt, config);
}

async function scrollMaster(label: string, config: ProfileConfig): Promise<void> {
  const scroller = translationScroller();
  if (!scroller) throw new Error('No Translation panel to scroll');
  step = label;
  const startTop = scroller.scrollTop;
  const startedAt = performance.now();
  let pendingFrames = 0;
  let frames = 0;
  await untilFrame(() => {
    const elapsed = performance.now() - startedAt;
    scroller.scrollTop = startTop + (config.scrollSpeed * elapsed) / 1000;
    frames++;
    if (!translatedTextShown()) pendingFrames++;
    return elapsed >= config.scrollMs;
  }, config.scrollMs + 5_000);
  log('scrolled', {
    px: Math.round(scroller.scrollTop - startTop),
    frames,
    pendingFrames,
  });
  await measure(`${label}-catchUp`, performance.now(), config);
}

async function run(config: ProfileConfig): Promise<void> {
  log('config', { ...config });
  // Boot: the book the app reopened at launch, timed from page load.
  // The shelf renders first and the resume opens the book after it, so wait for a book.
  const opened = await untilFrame(() => openFileName() !== null, 20_000);
  if (opened !== null && isOpen(config.book)) {
    await measure('boot', 0, config);
  } else {
    log('bootSkipped', { reason: `launch did not reopen ${config.book}`, open: openFileName() });
  }

  if (config.scenario === 'open') {
    await openFromShelf('openVia', config.via, config);
    await openFromShelf('open', config.book, config);
    await openFromShelf('reopen', config.book, config);
  } else if (config.scenario === 'scroll') {
    if (!isOpen(config.book)) await openFromShelf('open', config.book, config);
    await scrollMaster('scroll', config);
  }
  step = 'end';
  log('done');
  await flush();
  if (config.timeline) banner('Done: stop the recording, export it, then quit the app (Cmd-Q)');
}

void (async () => {
  try {
    const response = await fetch('/__profile/config');
    await run((await response.json()) as ProfileConfig);
  } catch (error) {
    log('error', { message: error instanceof Error ? error.message : String(error) });
    log('done');
    await flush();
  }
})();
