/**
 * The **cross-dictionary workspace** (GLOSSARY.md "Cross-dictionary workspace"): the Dictionary
 * tab's view over every phrase, proper-noun and pattern dictionary at once, one move family at a
 * time. This is its **Worklist**, a queue of duplicate groups shown one card at a time, where a
 * group is consolidated (GLOSSARY.md "Consolidation"): the ticked copies become one survivor in
 * one dictionary, as one Dictionary Edit committed through the Dictionary Store, so one undo
 * restores every copy.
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
import {
  getMoveFamily,
  inDisplayOrder,
  tierOf,
  type MoveFamily,
} from '../../utils/dictionary/DictionaryIdClassifier';
import {
  isInvalidPlan,
  movedValue,
  planGather,
  type Dictionaries as EditDictionaries,
  type PlanResult,
} from '../../utils/dictionary/DictionaryEdit';
import {
  applyEntryPatch,
  buildEntryMetadata,
  entryFields,
  type EntryFields,
  type EntryPatch,
} from '../../utils/dictionary/EntryValue';
import type { CommitResult } from './EditCommitter';
import { isActiveDictionary } from '../../utils/dictionary/QuickAddTarget';
import {
  buildDuplicateGroups,
  differingFields,
  matchesWorklistQuery,
  passesWorklistFilter,
  WORKLIST_FILTERS,
  type ComparedField,
  type DuplicateCopy,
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
  /**
   * The Dictionary Store's commit, recording the edit in the dictionary history on success
   * (one Cmd+Z undoes a consolidation). Optional: without it the card cannot consolidate.
   */
  commit?: (plan: (dicts: EditDictionaries) => PlanResult) => Promise<CommitResult>;
}

/** One copy on the card. */
export interface CardCopy extends DuplicateCopy {
  /** Ticked: consolidated into the survivor. An unticked copy stays where it is. */
  included: boolean;
  /** The home dictionary's own copy: always included (`toggleInclude` and `pickTarget` keep
   * it ticked), since the survivor replaces it. */
  locked: boolean;
}

/**
 * The card's consolidation, as the user has set it up. Every value is derived from what they
 * did (ticks, survivor pick, edits, home) and the group as the store holds it now.
 */
export interface WorklistCard {
  copies: readonly CardCopy[];
  /** The ticked copy whose fields the survivor starts from. */
  survivorId: string | null;
  /** The dictionary the survivor will live in ("keep in"). */
  targetId: string;
  /** What the home was before the user picked one: a generic, else a base, ticked copy. */
  suggestedTargetId: string;
  /** Every dictionary of the family in memory, in display order: where it may live. */
  targets: readonly string[];
  /** What will be written, as the home's kind treats it, with the user's edits. */
  fields: EntryFields;
  /** Fields that differ between the ticked copies. */
  differs: ReadonlySet<ComparedField>;
  /** Why the consolidation cannot be planned (an invalid survivor), or `null`. */
  problem: string | null;
  /** Something to commit, nothing in flight, and a commit to commit through. */
  canConsolidate: boolean;
  consolidating: boolean;
}

/** What a consolidation's commit came to (`describeConsolidation` words it). */
export interface ConsolidationResult {
  result: CommitResult;
  /** Unticked copies left where they are. */
  left: number;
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
  /** The card's consolidation, for the group under the cursor. */
  card: WorklistCard | null;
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
  /** Ticks or unticks a copy on the card. The home's own copy stays ticked. */
  toggleInclude: (dictionaryId: string) => void;
  /** Takes a ticked copy's translation and metadata as the survivor's; drops edits. */
  pickSurvivor: (dictionaryId: string) => void;
  /** Edits the survivor's fields. */
  editSurvivor: (patch: EntryPatch) => void;
  /** Picks the dictionary the survivor lives in. */
  pickTarget: (dictionaryId: string) => void;
  /**
   * Enter: commits the card as one Dictionary Edit, planned against the dictionaries the card
   * shows, so an entry changed since is refused with its key named. `null` when there was
   * nothing to commit.
   */
  consolidate: () => Promise<ConsolidationResult | null>;
}

/** The card's own state: what the user did on it. Dropped when the card's group changes. */
interface CardState {
  key: string;
  excluded: ReadonlySet<string>;
  survivorId: string | null;
  targetId: string | null;
  edits: EntryPatch;
}

/** The home a card suggests: a generic copy, else a base one, else the first ticked copy. */
function suggestTarget(included: readonly DuplicateCopy[], fallback: string): string {
  return (
    included.find((copy) => tierOf(copy.dictionaryId) === 'generic')?.dictionaryId ??
    included.find((copy) => tierOf(copy.dictionaryId) === 'root')?.dictionaryId ??
    included[0]?.dictionaryId ??
    fallback
  );
}

function asValue(fields: EntryFields): DictionaryEntryValue {
  return { translation: fields.translation, ...buildEntryMetadata(fields) };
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

  // The card's consolidation: what the user did on it, and the plan it comes to.
  let cardState: CardState | null = null;
  let cardPlan: PlanResult | null = null;
  let consolidating = false;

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

  function freshCard(key: string): CardState {
    return { key, excluded: new Set(), survivorId: null, targetId: null, edits: {} };
  }

  function deriveCard(group: DuplicateGroup | null): WorklistCard | null {
    cardPlan = null;
    if (!group || !isOpen || !builtFrom) return null;
    if (cardState?.key !== group.key) cardState = null;
    const state = cardState ?? freshCard(group.key);
    // Planned against the dictionaries the card shows, so a commit queued behind an edit to one
    // of its copies is refused rather than overwriting that edit.
    const dictionaries = builtFrom.dictionaries as EditDictionaries;

    const ticked = group.copies.filter((copy) => !state.excluded.has(copy.dictionaryId));
    const suggestedTargetId = suggestTarget(ticked, group.copies[0].dictionaryId);
    const targetId = state.targetId ?? suggestedTargetId;
    const cardCopies: CardCopy[] = group.copies.map((copy) => {
      const locked = copy.dictionaryId === targetId;
      return { ...copy, locked, included: !state.excluded.has(copy.dictionaryId) };
    });
    const included = cardCopies.filter((copy) => copy.included);
    const survivor =
      included.find((copy) => copy.dictionaryId === state.survivorId) ??
      included.find((copy) => copy.dictionaryId === targetId) ??
      included[0] ??
      null;
    // The survivor as the home's kind will hold it (`movedValue`: a proper noun kept in
    // `phrases` gets VAR on), then the user's edits.
    const base = survivor
      ? entryFields(movedValue(survivor.dictionaryId, targetId, asValue(survivor.fields)))
      : group.copies[0].fields;
    const fields = applyEntryPatch(base, state.edits);

    cardPlan =
      included.length === 0
        ? null
        : planGather(
            dictionaries,
            included.map((copy) => ({ dictionaryId: copy.dictionaryId, key: group.source })),
            targetId,
            {
              [group.source]: {
                kind: 'write',
                translation: fields.translation,
                metadata: buildEntryMetadata(fields),
              },
            }
          );
    const problem = cardPlan && isInvalidPlan(cardPlan) ? cardPlan.invalid : null;
    const hasChanges = cardPlan !== null && !isInvalidPlan(cardPlan) && cardPlan.changes.length > 0;

    return {
      copies: cardCopies,
      survivorId: survivor?.dictionaryId ?? null,
      targetId,
      suggestedTargetId,
      targets: inDisplayOrder(
        Object.keys(dictionaries).filter((id) => getMoveFamily(id) === group.family)
      ),
      fields,
      differs: differingFields(included),
      problem,
      canConsolidate: hasChanges && !consolidating && deps.commit !== undefined,
      consolidating,
    };
  }

  /** Applies `change` to the card of the group under the cursor. */
  function updateCard(change: (state: CardState, card: WorklistCard) => CardState): void {
    const group = snapshot.current;
    const card = snapshot.card;
    if (!group || !card) return;
    const state = cardState?.key === group.key ? cardState : freshCard(group.key);
    cardState = change(state, card);
    publish();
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
    const current = cursor === -1 ? null : queue[cursor];
    return {
      isOpen,
      family,
      filter,
      query,
      queue,
      counts,
      cursor,
      current,
      skipped,
      card: deriveCard(current),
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

    toggleInclude(dictionaryId) {
      updateCard((state, card) => {
        if (dictionaryId === card.targetId) return state;
        const excluded = new Set(state.excluded);
        if (excluded.has(dictionaryId)) excluded.delete(dictionaryId);
        else excluded.add(dictionaryId);
        return { ...state, excluded };
      });
    },

    pickSurvivor(dictionaryId) {
      updateCard((state, card) =>
        card.copies.some((copy) => copy.dictionaryId === dictionaryId && copy.included)
          ? { ...state, survivorId: dictionaryId, edits: {} }
          : state
      );
    },

    editSurvivor(patch) {
      updateCard((state) => ({ ...state, edits: { ...state.edits, ...patch } }));
    },

    pickTarget(dictionaryId) {
      updateCard((state) => {
        const excluded = new Set(state.excluded);
        excluded.delete(dictionaryId);
        return { ...state, targetId: dictionaryId, excluded };
      });
    },

    async consolidate() {
      const { card, current: group } = snapshot;
      const plan = cardPlan;
      const commit = deps.commit;
      if (!card?.canConsolidate || !group || !plan || isInvalidPlan(plan) || !commit) return null;
      const left = card.copies.filter((copy) => !copy.included).length;
      consolidating = true;
      publish();
      let result: CommitResult;
      try {
        result = await commit(() => plan);
      } catch (error) {
        consolidating = false;
        publish();
        throw error;
      }
      consolidating = false;
      // A partly consolidated group stays in the queue; its card starts over.
      if (result.status === 'ok' && cardState?.key === group.key) cardState = null;
      publish();
      return { result, left };
    },
  };
}
