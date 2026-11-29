/**
 * The **cross-dictionary workspace** (GLOSSARY.md "Cross-dictionary workspace"): the Dictionary
 * tab's view over every phrase, proper-noun and pattern dictionary at once, one move family at a
 * time. This is its **Worklist**, a queue of duplicate groups shown one card at a time. It reads
 * and writes nothing on disk yet.
 *
 * A plain module over injected deps, like the Dictionary Store: one immutable snapshot that
 * React reads through `useSyncExternalStore`, and tests that run it without React over the fake
 * dictionary disk.
 *
 * Duplicate groups are rebuilt from the Dictionary Store's snapshot only while the workspace is
 * open, and only when the dictionaries, the family or the active list changed: building them
 * reads every entry of the family.
 */

import type { DictionaryEntryValue } from '../../types/DictionaryTypes';
import type { MoveFamily } from '../../utils/dictionary/DictionaryIdClassifier';
import { isActiveDictionary } from '../../utils/dictionary/QuickAddTarget';
import {
  buildDuplicateGroups,
  matchesWorklistQuery,
  passesWorklistFilter,
  WORKLIST_FILTERS,
  type DuplicateGroup,
  type WorklistFilter,
} from '../../utils/dictionary/DuplicateGroups';
import { createGlossCache } from '../../utils/dictionary/CharacterGloss';

type Dictionaries = Readonly<Record<string, Record<string, DictionaryEntryValue | string>>>;

/** The family switch's order: Cmd+] steps right, Cmd+[ left. *Names & phrases* first. */
export const MOVE_FAMILIES: readonly MoveFamily[] = ['lexical', 'patterns'];

export interface WorkspaceDeps {
  /** The Dictionary Store, read only. */
  dictionaries: {
    getSnapshot: () => { dictionaries: Dictionaries };
    subscribe: (listener: () => void) => () => void;
  };
}

export interface WorkspaceSnapshot {
  /** Whether the Dictionary tab shows the workspace instead of one dictionary's table. */
  isOpen: boolean;
  family: MoveFamily;
  filter: WorklistFilter;
  query: string;
  /** The groups the filter and the query keep, in queue order. */
  queue: readonly DuplicateGroup[];
  /** How many groups each filter would show under the current query. */
  counts: Readonly<Record<WorklistFilter, number>>;
  /** Index of the group on the card, or -1 for an empty queue. */
  cursor: number;
  current: DuplicateGroup | null;
  /** Keys of the groups skipped this session (S). A skipped group stays in the queue. */
  skipped: ReadonlySet<string>;
}

export interface CrossDictionaryWorkspace {
  getSnapshot: () => WorkspaceSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Starts following the Dictionary Store. Idempotent; a second call after `detach` resumes. */
  attach: () => void;
  detach: () => void;
  /** Shows the workspace, on its Worklist. */
  open: () => void;
  /** Back to one dictionary's table. Family, filter and skips are kept for the session. */
  leave: () => void;
  setFamily: (family: MoveFamily) => void;
  /** Cmd+[ (-1) and Cmd+] (+1). Stops at either end. */
  stepFamily: (delta: -1 | 1) => void;
  setFilter: (filter: WorklistFilter) => void;
  setQuery: (query: string) => void;
  /** J (+1) and K (-1). */
  moveCursor: (delta: number) => void;
  selectIndex: (index: number) => void;
  /** S: marks the card's group skipped and moves to the next group not skipped. */
  skip: () => void;
  /**
   * The active list, as the open book's binding implies it (`useActiveView`). `null` until
   * config has loaded: every dictionary then counts as active.
   */
  setActiveProperNouns: (activeProperNouns: readonly string[] | null) => void;
  /** The character-only gloss of `source`, cached until `characters` changes. */
  gloss: (source: string) => string;
}

const EMPTY_COUNTS: Record<WorklistFilter, number> = {
  differs: 0,
  same: 0,
  inactive: 0,
  perNovel: 0,
  all: 0,
};

export function createCrossDictionaryWorkspace(deps: WorkspaceDeps): CrossDictionaryWorkspace {
  const listeners = new Set<() => void>();
  const glossCache = createGlossCache();

  let isOpen = false;
  let family: MoveFamily = 'lexical';
  let filter: WorklistFilter = 'differs';
  let query = '';
  let activeProperNouns: readonly string[] | null = null;
  let skipped: ReadonlySet<string> = new Set();
  /** The card's group, by key, so it stays on the card when the queue is rebuilt around it. */
  let cursorKey: string | null = null;
  let cursorIndex = 0;

  // The last build, and what it was built from.
  let groups: DuplicateGroup[] = [];
  let builtFrom: {
    dictionaries: Dictionaries;
    family: MoveFamily;
    active: readonly string[] | null;
  } | null = null;

  let unsubscribe: (() => void) | null = null;
  let snapshot: WorkspaceSnapshot = derive();

  function currentGroups(): DuplicateGroup[] {
    if (!isOpen) return groups;
    const { dictionaries } = deps.dictionaries.getSnapshot();
    if (
      builtFrom?.dictionaries !== dictionaries ||
      builtFrom.family !== family ||
      builtFrom.active !== activeProperNouns
    ) {
      const active = activeProperNouns;
      groups = buildDuplicateGroups(dictionaries, family, (id) =>
        active === null ? true : isActiveDictionary(active, id)
      );
      builtFrom = { dictionaries, family, active };
    }
    return groups;
  }

  function derive(): WorkspaceSnapshot {
    const all = currentGroups();
    const narrowed = all.filter((group) => matchesWorklistQuery(group, query));
    const counts = { ...EMPTY_COUNTS };
    for (const group of narrowed) {
      for (const f of WORKLIST_FILTERS) if (passesWorklistFilter(group, f)) counts[f] += 1;
    }
    const queue = narrowed.filter((group) => passesWorklistFilter(group, filter));
    let cursor = -1;
    if (queue.length > 0) {
      const kept = cursorKey === null ? -1 : queue.findIndex((group) => group.key === cursorKey);
      cursor = kept !== -1 ? kept : Math.min(Math.max(cursorIndex, 0), queue.length - 1);
    }
    cursorIndex = Math.max(cursor, 0);
    cursorKey = cursor === -1 ? null : queue[cursor].key;
    return {
      isOpen,
      family,
      filter,
      query,
      queue,
      counts,
      cursor,
      current: cursor === -1 ? null : queue[cursor],
      skipped,
    };
  }

  function publish(): void {
    snapshot = derive();
    for (const listener of listeners) listener();
  }

  /** Puts the card back at the head of a queue that just changed shape. */
  function restartCursor(): void {
    cursorKey = null;
    cursorIndex = 0;
  }

  function setFamily(next: MoveFamily): void {
    if (next === family) return;
    family = next;
    restartCursor();
    publish();
  }

  function moveTo(index: number): void {
    const { queue } = snapshot;
    if (queue.length === 0) return;
    const clamped = Math.min(Math.max(index, 0), queue.length - 1);
    cursorIndex = clamped;
    cursorKey = queue[clamped].key;
    publish();
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    attach() {
      if (unsubscribe) return;
      unsubscribe = deps.dictionaries.subscribe(() => {
        if (isOpen) publish();
      });
      publish();
    },

    detach() {
      unsubscribe?.();
      unsubscribe = null;
    },

    open() {
      if (isOpen) return;
      isOpen = true;
      publish();
    },

    leave() {
      if (!isOpen) return;
      isOpen = false;
      publish();
    },

    setFamily,

    stepFamily(delta) {
      const index = MOVE_FAMILIES.indexOf(family) + delta;
      if (index < 0 || index >= MOVE_FAMILIES.length) return;
      setFamily(MOVE_FAMILIES[index]);
    },

    setFilter(next) {
      if (next === filter) return;
      filter = next;
      restartCursor();
      publish();
    },

    setQuery(next) {
      if (next === query) return;
      query = next;
      restartCursor();
      publish();
    },

    moveCursor(delta) {
      if (snapshot.cursor === -1) return;
      moveTo(snapshot.cursor + delta);
    },

    selectIndex(index) {
      moveTo(index);
    },

    skip() {
      const { current, queue, cursor } = snapshot;
      if (!current) return;
      const next = new Set(skipped);
      next.add(current.key);
      skipped = next;
      const after = queue.findIndex((group, i) => i > cursor && !next.has(group.key));
      if (after !== -1) {
        cursorIndex = after;
        cursorKey = queue[after].key;
      }
      publish();
    },

    setActiveProperNouns(next) {
      if (next === activeProperNouns) return;
      activeProperNouns = next;
      if (isOpen) publish();
    },

    gloss(source) {
      return glossCache(source, deps.dictionaries.getSnapshot().dictionaries.characters);
    },
  };
}
