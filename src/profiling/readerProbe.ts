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
import type { OtherKind, SummarizedFields } from './ProbeEvents';
import type { EngineCallTiming, ReaderProbe } from './ProfilingHooks';
import readerStyles from '../styles/Reader.module.css';
import { textOnFill } from '../utils/ui/textOnFill';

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
  /**
   * `--forced-reads`: time every DOM read that can force style or layout (`instrumentForcedReads`)
   * and log each one that takes `FORCED_READ_MS` or more, with its stack.
   */
  forcedReads: boolean;
  /**
   * `--warm <panel[:lang],...>`: before the open and the reopen, style and lay out one
   * off-screen row per listed panel (`original`, `translation`, `characterOnly`), in that
   * panel's classes, with Chinese (`zh`, as a row is before its chunk lands) or Vietnamese
   * (`vi`) text. Tells whether the first text rows' style cost belongs to their content and
   * fonts or to the Reader's own rows. Empty: no warm-up.
   */
  warm: string[];
  /** `--warm-keep`: keep the warm-up rows attached until the step ends, rather than removing them before the click. */
  warmKeep: boolean;
  /** `--warm-rows <n>`: rows per `--warm` entry (1), to compare a batch the size of the mount's. */
  warmRows: number;
  /**
   * `--watch <groups>` with `--forced-reads`: which non-DOM changes to record at each read
   * (`sheets`, `fonts`, `events`, `state`; default all). Installing a watcher can change what
   * it watches (a FontFaceSet listener did), so each group can be left out.
   */
  watch: string[];
  /**
   * `--hold-wheel`: add a passive no-op `wheel` listener on `window` before the app's first
   * render and keep it, so the Reader's own `window` wheel listener (`useReadingAnchor`) is
   * never the first. Tests whether adding the first one is what restyles the whole document.
   */
  holdWheel: boolean;
}

type ProbeEvent = Record<string, unknown>;

const LONG_FRAME_MS = 34;

let step = 'boot';
const pending: string[] = [];

/** Kinds also marked on a Web Inspector Timeline, to line a recording up with the NDJSON. */
const MARKED_KINDS = new Set<string>(['click', 'mounted', 'longFrame', 'shown']);

function log<K extends keyof SummarizedFields>(kind: K, data: SummarizedFields[K]): void;
function log(kind: OtherKind, data?: ProbeEvent): void;
function log(kind: string, data: object = {}): void {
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

/** A forced read this long is logged with its stack: a clean read takes microseconds. */
const FORCED_READ_MS = 1;
/** Set while the probe's own frame tests read layout, so those reads are not logged. */
let probeReading = false;
/** Every timed read per step and API, logged or not: `[count, ms]`. */
const forcedReadTotals = new Map<string, [number, number]>();
/** DOM writes since the last timed read, taken at each read so a slow one names what dirtied it. */
let mutations: MutationObserver | null = null;
/**
 * Changes that can invalidate style without a DOM mutation (stylesheet edits through the
 * CSSOM, font loads, focus moves), recorded as they happen and taken at each timed read.
 */
const sideEffects: string[] = [];
let lastActive: Element | null = null;
let lastViewport = '';

function describeBrief(element: Element | null): string {
  return element ? describe(element) : 'null';
}

function watchStyleSideEffects(groups: string[]): void {
  watchGroups = groups;
  if (groups.includes('sheets')) watchSheets();
  if (groups.includes('fonts')) watchFonts();
  if (groups.includes('events')) watchEvents();
  if (groups.includes('insert')) watchInsertions();
  if (groups.includes('bisect')) watchBisect();
}

let watchGroups: string[] = [];

function watchSheets(): void {
  const sheet = CSSStyleSheet.prototype as unknown as Record<string, unknown>;
  for (const name of [
    'insertRule',
    'deleteRule',
    'replace',
    'replaceSync',
    'addRule',
    'removeRule',
  ]) {
    const native = sheet[name];
    if (typeof native !== 'function') continue;
    sheet[name] = function (this: CSSStyleSheet, ...args: unknown[]) {
      sideEffects.push(`sheet.${name} ${String(args[0]).slice(0, 60)}`);
      return (native as (...a: unknown[]) => unknown).apply(this, args);
    };
  }
  const adopted = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
  if (adopted?.set) {
    Object.defineProperty(Document.prototype, 'adoptedStyleSheets', {
      ...adopted,
      set(this: Document, value: CSSStyleSheet[]) {
        sideEffects.push(`adoptedStyleSheets = ${value.length}`);
        adopted.set?.call(this, value);
      },
    });
  }
}

function watchFonts(): void {
  // WebKit's events carry no `fontfaces`, so name the faces whose status moved.
  const faceStatus = new Map<FontFace, string>();
  const fontEvent = (kind: string) => () => {
    const moved: string[] = [];
    document.fonts.forEach((face) => {
      if (faceStatus.get(face) !== face.status)
        moved.push(`${face.family} ${face.weight} ${face.status}`);
      faceStatus.set(face, face.status);
    });
    sideEffects.push(`fonts ${kind}: ${moved.join('; ')}`);
  };
  document.fonts.addEventListener('loading', fontEvent('loading'));
  document.fonts.addEventListener('loadingdone', fontEvent('loadingdone'));
  document.fonts.addEventListener('loadingerror', fontEvent('loadingerror'));
}

/**
 * `--watch insert`: around each of a step's first Reader row insertions, time resolving the
 * root's style before and after the DOM call, so the insertion that leaves the root dirty is
 * named. It resolves style at each, so the open it measures is slower than a plain one.
 */
let rowInsertsThisStep = 0;
let insertStep = '';
function watchInsertions(): void {
  const proto = Node.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['insertBefore', 'appendChild']) {
    const native = proto[name];
    proto[name] = function (this: Node, ...args: unknown[]) {
      const node = args[0];
      const isRow =
        node instanceof Element &&
        String(node.className).includes(readerStyles.readerRowPositioner) &&
        this instanceof Element &&
        this.isConnected;
      if (step !== insertStep) {
        insertStep = step;
        rowInsertsThisStep = 0;
      }
      if (isRow) checkpoint('row insert');
      if (isRow && watchGroups.includes('bisect')) {
        rowInsertsThisStep++;
        bisectOpen = false;
        return native.apply(this, args);
      }
      if (!isRow || !styleOf || rowInsertsThisStep >= 4) return native.apply(this, args);
      rowInsertsThisStep++;
      const rootMs = () => {
        const started = performance.now();
        styleOf?.(document.documentElement).getPropertyValue('display');
        return round1(performance.now() - started);
      };
      const before = rootMs();
      const result = native.apply(this, args);
      const after = rootMs();
      log('rowInsert', {
        nth: rowInsertsThisStep,
        row: describe(node as Element),
        lang: (node as Element).querySelector('p')?.getAttribute('lang'),
        text: ((node as Element).textContent ?? '').slice(0, 20),
        before,
        after,
      });
      return result;
    };
  }
}

/**
 * `--watch bisect`: between a timed read and the step's first row insertion, check at many
 * checkpoints (listeners added, observers started, shadow roots attached, timers set, React
 * commits, panel renders) whether the root's style is dirty, and log the first checkpoint
 * that finds it so, with its stack, as a `forcedRead` with api `rootDirty@<checkpoint>`.
 * The dirtying call ran between that checkpoint and the one before (`previous`).
 */
let bisectOpen = false;
let lastCheckpoint = '';
function checkpoint(name: string): void {
  if (!bisectOpen || probeReading || !styleOf) return;
  probeReading = true;
  const started = performance.now();
  styleOf(document.documentElement).getPropertyValue('display');
  const ms = performance.now() - started;
  probeReading = false;
  if (ms >= 3) {
    log('forcedRead', {
      api: `rootDirty@${name}`,
      previous: lastCheckpoint,
      ms: round1(ms),
      styleMs: round1(ms),
      layoutMs: 0,
      nodes: document.getElementsByTagName('*').length,
      stack: (new Error().stack ?? '').split('\n').slice(2),
    });
    bisectOpen = false;
  }
  lastCheckpoint = name;
}

function watchBisect(): void {
  const wrapMethod = (proto: object, names: string[], label: string) => {
    const target = proto as Record<string, unknown>;
    for (const name of names) {
      const native = target[name];
      if (typeof native !== 'function') continue;
      target[name] = function (this: unknown, ...args: unknown[]) {
        checkpoint(`${label}.${name}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`);
        const result = (native as (...a: unknown[]) => unknown).apply(this, args);
        checkpoint(`after ${label}.${name}${typeof args[0] === 'string' ? ` ${args[0]}` : ''}`);
        return result;
      };
    }
  };
  wrapMethod(EventTarget.prototype, ['addEventListener', 'removeEventListener'], 'EventTarget');
  wrapMethod(ResizeObserver.prototype, ['observe', 'unobserve'], 'ResizeObserver');
  wrapMethod(NativeResizeObserver.prototype, ['observe', 'unobserve'], 'NativeResizeObserver');
  wrapMethod(MutationObserver.prototype, ['observe'], 'MutationObserver');
  wrapMethod(IntersectionObserver.prototype, ['observe'], 'IntersectionObserver');
  wrapMethod(Element.prototype, ['attachShadow', 'animate', 'setPointerCapture'], 'Element');
  wrapMethod(
    window,
    ['setTimeout', 'requestAnimationFrame', 'queueMicrotask', 'matchMedia'],
    'window'
  );
  const shadowAdopted = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'adoptedStyleSheets');
  if (shadowAdopted?.set) {
    Object.defineProperty(ShadowRoot.prototype, 'adoptedStyleSheets', {
      ...shadowAdopted,
      set(this: ShadowRoot, value: CSSStyleSheet[]) {
        checkpoint('ShadowRoot.adoptedStyleSheets=');
        shadowAdopted.set?.call(this, value);
        checkpoint('after ShadowRoot.adoptedStyleSheets=');
      },
    });
  }
  const registerProperty = CSS.registerProperty?.bind(CSS);
  if (registerProperty) {
    CSS.registerProperty = (definition: PropertyDefinition) => {
      checkpoint(`CSS.registerProperty ${definition.name}`);
      registerProperty(definition);
      checkpoint(`after CSS.registerProperty ${definition.name}`);
    };
  }
}

function watchEvents(): void {
  window.addEventListener('resize', () => sideEffects.push(`resize ${innerWidth}x${innerHeight}`));
  document.addEventListener(
    'focusin',
    (event) => sideEffects.push(`focusin ${describeBrief(event.target as Element)}`),
    true
  );
  document.addEventListener(
    'focusout',
    (event) => sideEffects.push(`focusout ${describeBrief(event.target as Element)}`),
    true
  );
  document.addEventListener(
    'mouseover',
    (event) => sideEffects.push(`mouseover ${describeBrief(event.target as Element)}`),
    true
  );
}

/** What changed outside the DOM since the last timed read. */
function takeSideEffects(): ProbeEvent {
  if (!watchGroups.includes('state')) return { events: sideEffects.splice(0) };
  const active = document.activeElement;
  // innerWidth/innerHeight only: `clientWidth` is wrapped (it would recurse into the read
  // timing) and can lay out, and `getAnimations()` resolves style, which would charge this
  // read's pending style to the probe.
  const viewport = `${innerWidth}x${innerHeight}`;
  const result: ProbeEvent = {
    events: sideEffects.splice(0),
  };
  if (active !== lastActive)
    result.active = `${describeBrief(lastActive)} -> ${describeBrief(active)}`;
  if (viewport !== lastViewport) result.viewport = `${lastViewport} -> ${viewport}`;
  lastActive = active;
  lastViewport = viewport;
  return result;
}

/** Writes the observer delivered on its own since the last timed read. */
const deliveredWrites: MutationRecord[] = [];

/**
 * For a read after a large insertion: resolve style from the root down, one element at a
 * time, so the cost lands on the first level that was itself dirty. `getComputedStyle`
 * resolves pending style only when the element or an ancestor needs it, so a stage that is
 * clean costs nothing.
 */
function stagedStyle(target: Element): Record<string, number> {
  const stages: [string, Element | null][] = [
    ['html', document.documentElement],
    ['body', document.body],
    ['section', target.closest('section')],
    ['scroller', target.closest('section')?.querySelector('header + div') ?? null],
    ['target', target],
  ];
  const result: Record<string, number> = {};
  for (const [name, element] of stages) {
    if (!element || !styleOf) continue;
    const started = performance.now();
    styleOf(element).getPropertyValue('display');
    result[name] = round1(performance.now() - started);
  }
  return result;
}

function describe(node: Node): string {
  if (!(node instanceof Element)) return node.nodeName.toLowerCase();
  const index = node.getAttribute('data-index');
  return `${node.tagName.toLowerCase()}.${String(node.className).slice(0, 40)}${index === null ? '' : `[${index}]`}`;
}

/** The writes a slow read paid for, grouped: attribute changes with old and new values, node insertions by parent. */
function summarizeMutations(records: MutationRecord[]): ProbeEvent {
  const attributes = new Map<string, { count: number; example: string }>();
  const inserted = new Map<string, { records: number; nodes: number }>();
  let removed = 0;
  let text = 0;
  for (const record of records) {
    if (record.type === 'attributes') {
      const key = `${describe(record.target)} @${record.attributeName}`;
      const entry = attributes.get(key) ?? { count: 0, example: '' };
      entry.count++;
      const now = (record.target as Element).getAttribute(record.attributeName ?? '') ?? '';
      entry.example = `${String(record.oldValue).slice(0, 80)} -> ${now.slice(0, 80)}`;
      attributes.set(key, entry);
    } else if (record.type === 'childList') {
      removed += record.removedNodes.length;
      if (record.addedNodes.length > 0) {
        const key = `${describe(record.target)} ${panelOf(record.target as Element) ?? ''}`.trim();
        const entry = inserted.get(key) ?? { records: 0, nodes: 0 };
        entry.records++;
        for (const node of Array.from(record.addedNodes)) {
          entry.nodes += 1 + (node instanceof Element ? node.getElementsByTagName('*').length : 0);
        }
        inserted.set(key, entry);
      }
    } else {
      text++;
    }
  }
  const top = <T>(map: Map<string, T>, by: (value: T) => number) =>
    Object.fromEntries([...map].sort((a, b) => by(b[1]) - by(a[1])).slice(0, 12));
  return {
    records: records.length,
    attributes: top(attributes, (value) => value.count),
    inserted: top(inserted, (value) => value.nodes),
    removed,
    text,
  };
}

/** The unwrapped `getComputedStyle`, so a read can resolve style alone before it lays out. */
let styleOf: ((element: Element) => CSSStyleDeclaration) | null = null;

function timedRead<T>(api: string, read: () => T, target?: unknown): T {
  if (probeReading) return read();
  const writes = [...deliveredWrites.splice(0), ...(mutations?.takeRecords() ?? [])];
  const sideStarted = performance.now();
  const side = takeSideEffects();
  side.ms = round1(performance.now() - sideStarted);
  const insertedNodes = writes.reduce(
    (sum, record) => sum + (record.type === 'childList' ? record.addedNodes.length : 0),
    0
  );
  const staged =
    insertedNodes >= 50 && target instanceof Element && target.isConnected
      ? stagedStyle(target)
      : undefined;
  const started = performance.now();
  // Resolve pending style first, so what is left of the read is layout.
  if (styleOf && target instanceof Element && target.isConnected && api !== 'getComputedStyle') {
    styleOf(target).getPropertyValue('display');
  }
  const styled = performance.now();
  try {
    return read();
  } finally {
    const ms = performance.now() - started;
    const styleMs = styled - started;
    // Is the root dirty straight after this read? Then the read's own layout left it so.
    let rootAfterMs: number | undefined;
    if (ms >= 2 && styleOf && watchGroups.includes('after')) {
      const afterStarted = performance.now();
      styleOf(document.documentElement).getPropertyValue('display');
      rootAfterMs = round1(performance.now() - afterStarted);
    }
    const key = `${step} ${api}`;
    const total = forcedReadTotals.get(key) ?? [0, 0];
    total[0]++;
    total[1] += ms;
    forcedReadTotals.set(key, total);
    const stagedMs = staged ? Object.values(staged).reduce((a, b) => a + b, 0) : 0;
    if (watchGroups.includes('bisect') && /^(boot|openVia|open|reopen)$/.test(step)) {
      if (insertStep !== step) {
        insertStep = step;
        rowInsertsThisStep = 0;
      }
      bisectOpen = rowInsertsThisStep === 0;
      lastCheckpoint = `after ${api}`;
    }
    if (ms + stagedMs >= FORCED_READ_MS || insertedNodes >= 10) {
      // JavaScriptCore frames are `name@url:line:column`; the driver maps them to sources.
      const stack = (new Error().stack ?? '').split('\n').slice(2);
      const element = target instanceof Element ? target : undefined;
      log('forcedRead', {
        api,
        ms: round1(ms + stagedMs),
        styleMs: round1(styleMs + stagedMs),
        staged,
        side,
        rootAfterMs,
        layoutMs: round1(ms - styleMs),
        // What was read, and how much DOM the recalculation may have covered.
        target: element
          ? `${element.tagName.toLowerCase()}.${String(element.className).slice(0, 40)}${element.getAttribute('data-index') === null ? '' : `[${element.getAttribute('data-index')}]`}`
          : undefined,
        panel: element ? panelOf(element) : undefined,
        nodes: document.getElementsByTagName('*').length,
        writes: summarizeMutations(writes),
        stack,
      });
    }
  }
}

/**
 * Wraps the DOM reads that can force a style recalculation or layout, so the one that pays
 * for a pending recalculation shows up as a slow call with its caller's stack. A read with
 * nothing pending is microseconds. `getComputedStyle` resolves nothing until a property is
 * read, so its wrapper reads `display` at once: a caller reads it right after anyway, and
 * this charges the recalculation to the call that asked for the style.
 */
function instrumentForcedReads(watch: string[]): void {
  watchStyleSideEffects(watch);
  mutations = new MutationObserver((records) => {
    // Delivered between reads (a microtask checkpoint passed): kept for the next read.
    deliveredWrites.push(...records);
  });
  mutations.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    characterData: true,
  });
  const getters: [object, string[]][] = [
    [
      HTMLElement.prototype,
      ['offsetHeight', 'offsetWidth', 'offsetTop', 'offsetLeft', 'offsetParent', 'innerText'],
    ],
    [
      Element.prototype,
      [
        'scrollHeight',
        'scrollWidth',
        'scrollTop',
        'scrollLeft',
        'clientHeight',
        'clientWidth',
        'clientTop',
        'clientLeft',
      ],
    ],
  ];
  for (const [proto, names] of getters) {
    for (const name of names) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (!descriptor?.get) continue;
      const { get, set } = descriptor;
      Object.defineProperty(proto, name, {
        ...descriptor,
        get(this: Element) {
          return timedRead(name, () => get.call(this), this);
        },
        ...(set
          ? {
              set(this: Element, value: unknown) {
                timedRead(`set ${name}`, () => set.call(this, value), this);
              },
            }
          : {}),
      });
    }
  }
  const methods: [object, string[]][] = [
    [
      Element.prototype,
      [
        'getBoundingClientRect',
        'getClientRects',
        'scrollTo',
        'scroll',
        'scrollBy',
        'scrollIntoView',
      ],
    ],
    [HTMLElement.prototype, ['focus']],
    [Window.prototype, ['scrollTo', 'scrollBy']],
  ];
  for (const [proto, names] of methods) {
    const target = proto as Record<string, unknown>;
    for (const name of names) {
      const native = target[name];
      if (typeof native !== 'function') continue;
      target[name] = function (this: unknown, ...args: unknown[]) {
        return timedRead(
          name,
          () => (native as (...a: unknown[]) => unknown).apply(this, args),
          this
        );
      };
    }
  }
  const nativeGetComputedStyle = window.getComputedStyle.bind(window);
  styleOf = (element) => nativeGetComputedStyle(element);
  window.getComputedStyle = (element: Element, pseudo?: string | null) =>
    timedRead(
      'getComputedStyle',
      () => {
        const style = nativeGetComputedStyle(element, pseudo);
        style.getPropertyValue('display');
        return style;
      },
      element
    );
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
  commit: (id, phase, actualMs) => {
    checkpoint(`commit ${id} ${phase}`);
    log('commit', { id, phase, ms: round1(actualMs) });
  },
  virtualizer: (panel, instance) => {
    checkpoint(`render ${panel}`);
    instrumentVirtualizer(panel, instance);
  },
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
      probeReading = true;
      let held: boolean;
      try {
        held = test();
      } finally {
        probeReading = false;
      }
      if (held) {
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
  const fill = 'var(--lk-warning)';
  element.setAttribute(
    'style',
    'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:99999;' +
      `padding:10px 16px;font:600 14px system-ui;background:${fill};color:${textOnFill(fill)};` +
      'border:0;border-radius:8px;box-shadow:var(--lk-shadow-l)'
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

const WARM_TEXT = {
  zh: '第一卷 第一章 扬州城外，大江之畔，寇仲与徐子陵相视一笑，转身便走。',
  vi: 'Chương một: ngoài thành Dương Châu, bên bờ Đại Giang, Khấu Trọng cùng Từ Tử Lăng nhìn nhau cười.',
};
const WARM_PANEL_CLASS: Record<string, string> = {
  original: readerStyles.paneOriginal,
  translation: readerStyles.paneTranslation,
  characterOnly: readerStyles.paneCharacterOnly,
};

/**
 * Styles and lays out one off-screen Reader row per `panel[:lang]` in `specs`, built as
 * `ReaderPanel` builds a row (a row before its chunk lands is `lang="zh"`, pending outside
 * the Original panel), and logs what that cost. Returns the container.
 */
function warmUp(specs: string[], rowsPerSpec: number): HTMLElement {
  probeReading = true;
  const preStarted = performance.now();
  void document.body.offsetHeight; // settle what the shelf left pending, so it is not charged here
  const preMs = performance.now() - preStarted;
  const container = document.createElement('div');
  container.setAttribute('style', 'position:fixed;left:-10000px;top:0;width:600px;height:400px');
  const lines: HTMLElement[] = [];
  for (const spec of specs) {
    const [panel, lang = 'zh'] = spec.split(':');
    const paneClass = WARM_PANEL_CLASS[panel];
    if (!paneClass || (lang !== 'zh' && lang !== 'vi')) throw new Error(`Bad --warm entry ${spec}`);
    const scroller = document.createElement('div');
    scroller.className = `${readerStyles.readerScroll} ${paneClass}`;
    scroller.style.height = '100px';
    const canvas = document.createElement('div');
    canvas.className = readerStyles.readerCanvas;
    for (let i = 0; i < rowsPerSpec; i++) {
      const row = document.createElement('div');
      row.className = readerStyles.readerRowPositioner;
      row.style.transform = `translateY(${i * 40}px)`;
      const line = document.createElement('p');
      const pending = lang === 'zh' && panel !== 'original';
      line.className = `${readerStyles.readerLine} ${pending ? readerStyles.pending : ''}`;
      line.setAttribute('lang', lang);
      line.textContent = WARM_TEXT[lang];
      row.append(line);
      canvas.append(row);
      lines.push(line);
    }
    scroller.append(canvas);
    container.append(scroller);
  }
  document.body.append(container);
  const started = performance.now();
  getComputedStyle(lines[0]).getPropertyValue('display');
  const styled = performance.now();
  void container.offsetHeight;
  const ms = performance.now() - started;
  // The warm-up's own insertion is not a write the next timed read paid for.
  mutations?.takeRecords();
  deliveredWrites.length = 0;
  probeReading = false;
  log('warm', {
    specs,
    rowsPerSpec,
    preMs: round1(preMs),
    styleMs: round1(styled - started),
    layoutMs: round1(ms - (styled - started)),
  });
  return container;
}

async function openFromShelf(label: string, chineseTitle: string, config: ProfileConfig) {
  if (backButton()) await back(label);
  if (config.timeline && label === 'open') await waitForRecording(chineseTitle);
  let warmed: HTMLElement | null = null;
  if (config.warm.length > 0 && label !== 'openVia') {
    step = label;
    warmed = warmUp(config.warm, config.warmRows);
    if (!config.warmKeep) {
      warmed.remove();
      warmed = null;
    }
    await sleep(300);
  }
  const button = shelfButton(chineseTitle);
  if (!button) throw new Error(`No shelf entry titled ${chineseTitle}`);
  step = label;
  const clickedAt = performance.now();
  log('click', { label, book: chineseTitle });
  button.click();
  const mountedAt = await untilFrame(() => isOpen(chineseTitle), 10_000);
  log('mounted', { ms: mountedAt === null ? null : Math.round(mountedAt - clickedAt) });
  await measure(label, clickedAt, config);
  warmed?.remove();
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
  if (config.holdWheel) window.addEventListener('wheel', () => {}, { passive: true });
  window.addEventListener('error', (event) =>
    log('pageError', { message: event.message, source: `${event.filename}:${event.lineno}` })
  );
  window.addEventListener('unhandledrejection', (event) =>
    log('pageError', { message: String(event.reason?.stack ?? event.reason).slice(0, 600) })
  );
  if (config.forcedReads) {
    instrumentForcedReads(config.watch);
    setInterval(() => {
      for (const [key, [count, ms]] of forcedReadTotals) {
        const [label, api] = key.split(' ');
        log('forcedReadTotal', { label, api, count, ms: round1(ms) });
      }
      forcedReadTotals.clear();
    }, 1000);
  }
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
