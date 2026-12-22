/**
 * The **cross-dictionary workspace** (GLOSSARY.md "Cross-dictionary workspace"): the Dictionary
 * tab's view over every phrase, proper-noun and pattern dictionary at once, one move family at a
 * time, in two modes (Tab switches them):
 *
 * - its **Worklist**, a queue of duplicate groups shown one card at a time, where a group is
 *   consolidated (GLOSSARY.md "Consolidation"): the ticked copies become one survivor in one
 *   dictionary, as one Dictionary Edit committed through the Dictionary Store, so one undo
 *   restores every copy;
 * - its **Basket** (GLOSSARY.md "Basket"), a live search over the family (`BasketSearch.ts`)
 *   from which copies and whole groups are added to a basket that lasts across searches, one
 *   per family for the session. Building it writes nothing; a **Gather** moves it into the
 *   family's target as one Dictionary Edit, once every collision is resolved.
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
  isProperNounsDict,
  renamedId,
  tierOf,
  toPatternsId,
  type DictionaryRename,
  type MoveFamily,
} from '../../utils/dictionary/DictionaryIdClassifier';
import type { BookRecords } from '../../types/ReaderTypes';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  entryRefKey,
  type EntryRef,
  type GatherResolution,
} from '../../utils/dictionary/DictionaryEdit';
import {
  buildEntryMetadata,
  entryFields,
  type EntryFields,
  type EntryPatch,
} from '../../utils/dictionary/EntryValue';
import {
  createCommitPoint,
  sameMove,
  type CommitImpact,
  type CommitPointDeps,
  type MarkOutcome,
  type MoveOutcome,
  type MovePreview,
} from './CommitPoint';
import type { DictionaryCreateResult } from '../../types/ElectronTypes';
import { isActiveDictionary } from '../../utils/dictionary/QuickAddTarget';
import {
  choiceAfterRename,
  deriveSurvivor,
  editChoice,
  pickCopy,
  toggleCopy,
  type CardCopy,
  type SurvivorChoice,
} from '../../utils/dictionary/SurvivorChoice';
import {
  buildDuplicateGroups,
  differingFields,
  matchesWorklistQuery,
  passesWorklistFilter,
  WORKLIST_FILTERS,
  type ComparedField,
  type DuplicateGroup,
  type WorklistFilter,
} from '../../utils/dictionary/DuplicateGroups';
import {
  buildFamilyIndex,
  type FamilyCopy,
  type FamilyIndex,
} from '../../utils/dictionary/FamilyIndex';
import { createGlossCache } from '../../utils/dictionary/CharacterGloss';
import {
  copySetKey,
  EMPTY_FAMILY_BASKET,
  filtersCleared,
  FRESH_CONFLICT,
  landed,
  renamed,
  retargeted,
  type ConflictState,
  type FamilyBasket,
} from './FamilyBasket';
import { CURSOR_AT_START, cursorAt, settle, type KeyedCursor } from './KeyedCursor';
import {
  buildSearchIndex,
  isFiltering,
  searchBasket,
  type BasketFilters,
  type SearchGroup,
  type SearchIndex,
  type SearchResult,
} from '../../utils/dictionary/BasketSearch';
import type { AppFileReadable } from '../../utils/appFile';
import {
  intentionalMark,
  intentionalMarkKey,
  type IntentionalMark,
  type IntentionalMarks,
} from '../../utils/dictionary/IntentionalMarks';
import { extractErrorMessage } from '../../utils/errorHelpers';
import { logger } from '../../utils/logger';
import type { HistoryEffects } from './useDictionaryHistory';

type Dictionaries = Readonly<Record<string, Record<string, DictionaryEntryValue | string>>>;

/** The family switch's order: Cmd+] steps right, Cmd+[ left. *Names & phrases* first. */
export const MOVE_FAMILIES: readonly MoveFamily[] = ['lexical', 'patterns'];

/** The commit point's own deps (`commit`, `keepReading`, `notify`) are passed on to it; the
 * records it reads come from `books`. */
export interface WorkspaceDeps extends Omit<CommitPointDeps, 'records'> {
  /** The Dictionary Store, read only. */
  dictionaries: {
    getSnapshot: () => { dictionaries: Dictionaries };
    subscribe: (listener: () => void) => () => void;
    /** Heard before `subscribe`'s listeners, so the next publish reads the new ids. */
    onRename: (listener: (renames: readonly DictionaryRename[]) => void) => () => void;
  };
  /** The intentional marks (`IntentionalMarksBackend.ts`). Optional: without them no group
   * is intentional and I does nothing. */
  marks?: WorkspaceMarks;
  /**
   * Creates a proper-nouns dictionary (the pair, for a generic one), inactive and bound to no
   * book, and loads every half into the Dictionary Store: the Book Binding Store's create,
   * the Configuration tab's path. Optional: without it a pending target cannot be gathered.
   */
  createDictionary?: (properNounsId: string) => Promise<DictionaryCreateResult>;
  /** The book records (`books.json`), read for each dictionary's Reach. Optional: without
   * them no move has an impact. */
  books?: AppFileReadable<BookRecords>;
}

/** The marks file as the workspace reads and writes it. Each write rejects while it is unread. */
export interface WorkspaceMarks {
  file: AppFileReadable<IntentionalMarks>;
  mark: (mark: IntentionalMark) => Promise<void>;
  unmark: (mark: IntentionalMark) => Promise<void>;
}

export type { CardCopy } from '../../utils/dictionary/SurvivorChoice';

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
  /** The books the consolidation changes, and the "keep them" tick. */
  impact: CommitImpact;
  /** Something to commit, nothing in flight, and a commit to commit through. */
  canConsolidate: boolean;
  consolidating: boolean;
}

/** The workspace's two modes: housekeeping and gathering. */
export type WorkspaceMode = 'worklist' | 'basket';

/** One entry in the basket, as the Dictionary Store holds it now. */
export interface BasketEntry {
  ref: EntryRef;
  fields: EntryFields;
}

/**
 * How one collision of a gather stands. `open` waits for the user and blocks Gather;
 * `merged` is a collision whose copies (the target's included) agree in every field, landed
 * without asking; `resolved` is one the user decided on its card.
 */
export type ConflictStatus = 'open' | 'resolved' | 'merged';

/** A source the gather collides on: two basket copies of it, or one the target already holds. */
export interface GatherConflict {
  source: string;
  status: ConflictStatus;
  /** The target's own copy first (locked: it is always a choice), then the basket's. */
  copies: readonly CardCopy[];
}

/** The survivor card of the conflict that is open (GLOSSARY.md "Survivor card"). */
export interface GatherCard {
  source: string;
  status: ConflictStatus;
  copies: readonly CardCopy[];
  /** The copy whose fields the survivor starts from; the target's own means "keep it". */
  survivorId: string | null;
  /** What will be written, as the target's kind treats it, with the user's edits. */
  fields: EntryFields;
  /** Fields that differ between the ticked copies (the target's included). */
  differs: ReadonlySet<ComparedField>;
}

/** The target's end state, shown once a target is chosen. */
export interface GatherView {
  targetId: string;
  /** Picked through "Create …": not created yet. Gather creates it first. */
  pending: boolean;
  /** Every collision, in basket order. */
  conflicts: readonly GatherConflict[];
  /** How many conflicts merged on their own ("N identical, merged"). */
  merged: number;
  /** How many conflicts still wait for the user: Gather is unavailable while any does. */
  open: number;
  /** The rest of the basket: lands in the target as it is. */
  incoming: readonly BasketEntry[];
  /** The target's own entries the search matches ("Already in target"). */
  inTarget: readonly BasketEntry[];
  /** The conflict whose card is open, or `null`. */
  card: GatherCard | null;
  /** Why the gather cannot be planned (an invalid survivor), or `null`. */
  problem: string | null;
  /** The books the gather changes, and the "keep them" tick. */
  impact: CommitImpact;
  /** Nothing open, something to commit, nothing in flight, and a commit to commit through. */
  canGather: boolean;
  gathering: boolean;
}

/** One copy of a result group, as the snapshot it came with saw it. */
export interface CopyFlags {
  /** In the family's basket. */
  added: boolean;
  /** Lives in the target. */
  isTarget: boolean;
  /** A click adds it: neither in the basket nor in the target (a target's copy is never
   * gathered onto itself). */
  addable: boolean;
}

/** What a result group's rows show (GLOSSARY.md "Basket"). */
export interface ResultFlags {
  /** The target holds the group's source (the "in target" tag). */
  inTarget: boolean;
  /** Every copy is in the basket or lives in the target: the group's Add has nothing to add. */
  allAdded: boolean;
  /** Per copy, in the group's order. */
  copies: readonly CopyFlags[];
}

/** The Basket mode: the search over the current family, and that family's basket. */
export interface BasketSnapshot {
  /** The query the results are for (the search box's text, after its debounce). */
  query: string;
  /** The current family's filters (each family keeps its own). */
  filters: BasketFilters;
  /** Ranked groups; empty outside the Basket mode, where nothing is searched. */
  results: readonly SearchGroup[];
  /** Matching copies per dictionary of the family, in display order: the chips' counts. */
  dictionaryCounts: ReadonlyMap<string, number>;
  /** Index of the result group under the cursor, or -1 with no results. */
  cursor: number;
  current: SearchGroup | null;
  /** The current family's basket, in the order entries were added. An entry deleted since
   * it was added is left out. */
  entries: readonly BasketEntry[];
  /** The current family's target, or `null` before one is picked. */
  targetId: string | null;
  /** The target picker is open (T). */
  choosingTarget: boolean;
  /** What the picker offers: every dictionary of the family in memory, in display order. */
  targets: readonly string[];
  /** The "Not in target" filter: results whose source the target holds are hidden. */
  notInTarget: boolean;
  /** Any filter is on, "Not in target" included (the filter button's mark, Clear filters). */
  filtering: boolean;
  /** A result group's flags, read off this snapshot's basket and target, never the live
   * module's: only the rows on screen ask, so an empty query over every source costs nothing. */
  flagsOf: (group: SearchGroup) => ResultFlags;
  /** The target's end state; `null` with no target (or one no longer in memory). */
  gather: GatherView | null;
}

/** Whether `properNounsId` names a dictionary the picker may offer to create: a generic or a
 * custom proper-nouns dictionary (the pattern family only a generic one, whose patterns half
 * is the target). */
function creatableTarget(properNounsId: string, family: MoveFamily): string | null {
  if (!isProperNounsDict(properNounsId)) return null;
  return CREATED_TARGET[family](properNounsId, tierOf(properNounsId));
}

const CREATED_TARGET: Record<
  MoveFamily,
  (properNounsId: string, tier: ReturnType<typeof tierOf>) => string | null
> = {
  lexical: (id, tier) => (tier === 'generic' || tier === 'custom' ? id : null),
  patterns: (id, tier) => (tier === 'generic' ? toPatternsId(id) : null),
};

export interface WorkspaceSnapshot {
  /** Whether the Dictionary tab shows the workspace instead of one dictionary's table. */
  isOpen: boolean;
  mode: WorkspaceMode;
  family: MoveFamily;
  /** Each family's basket size, for the family switch ("Names & phrases · 34"). */
  basketCounts: Readonly<Record<MoveFamily, number>>;
  basket: BasketSnapshot;
  filter: WorklistFilter;
  query: string;
  /** The groups the filter and the query keep, in queue order. */
  queue: readonly DuplicateGroup[];
  /** How many groups each filter would show under the current query. */
  counts: Readonly<Record<WorklistFilter, number>>;
  /** Whether the group on the card is marked intentional (I then unmarks it). */
  currentIntentional: boolean;
  /** Index of the group on the card, or -1 for an empty queue. */
  cursor: number;
  current: DuplicateGroup | null;
  /** Keys of the groups skipped this session (S). A skipped group stays in the queue. */
  skipped: ReadonlySet<string>;
  /** The card's consolidation, for the group under the cursor. */
  card: WorklistCard | null;
  /** The character-only gloss of `source` (GLOSSARY.md "Gloss"), read off the `characters`
   * this snapshot was derived from, so a view calls it while rendering, as it does `flagsOf`. */
  gloss: (source: string) => string;
}

export interface CrossDictionaryWorkspace {
  getSnapshot: () => WorkspaceSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Starts following the Dictionary Store. Idempotent; a second call after `detach` resumes. */
  attach: () => void;
  detach: () => void;
  /** Shows the workspace, on its Worklist. */
  open: () => void;
  /** Tab: Worklist to Basket and back. */
  toggleMode: () => void;
  setMode: (mode: WorkspaceMode) => void;
  /** The Basket's search, already debounced by the caller. */
  setSearchQuery: (query: string) => void;
  /** Changes the current family's Basket filters. */
  setBasketFilters: (patch: Partial<BasketFilters>) => void;
  /** Clear filters: every filter of the current family off, "Not in target" included. */
  clearBasketFilters: () => void;
  /** J (+1) and K (-1) in the Basket's results. */
  moveResultCursor: (delta: number) => void;
  selectResult: (index: number) => void;
  /** A: every copy of the result group under the cursor goes into the basket. */
  addCurrentGroup: () => void;
  /** Shift+A: its first copy only. */
  addCurrentFirstCopy: () => void;
  /** Every copy of `group` (a click on a group's Add). */
  addGroup: (group: SearchGroup) => void;
  /** One copy. A copy already in the basket stays where it is. */
  addCopy: (ref: EntryRef) => void;
  removeFromBasket: (ref: EntryRef) => void;
  /** T opens the target picker; picking or Escape closes it. */
  setChoosingTarget: (open: boolean) => void;
  /**
   * Picks the current family's target. Every conflict decision is dropped (one made for
   * another target means nothing here), the first open conflict's card opens, and a target
   * other than the current one turns "Not in target" on.
   */
  pickBasketTarget: (dictionaryId: string) => void;
  /**
   * Picks a dictionary that does not exist yet as the current family's target ("Create
   * generic `_X`", "Create custom `X`"), named by its proper-nouns id. It stays pending and
   * writes nothing; Gather creates it. In the pattern family the target is a generic pair's
   * patterns half, and a custom name is refused. One that exists by now is picked as it is.
   */
  pickNewBasketTarget: (properNounsId: string) => void;
  /** The "Not in target" filter, once a target is picked. */
  setNotInTarget: (on: boolean) => void;
  /** Opens a conflict's survivor card, or closes it with `null`. */
  openConflict: (source: string | null) => void;
  /** Enter on the open card: decides it as shown, and opens the next open conflict. */
  acceptConflict: () => void;
  /**
   * Gather (button or Cmd+Enter): commits the basket into the target as one Dictionary Edit,
   * planned against the dictionaries the view shows, so an entry changed since is refused
   * with its key named. On success the moved entries leave the basket. `null` when Gather
   * was unavailable.
   */
  gather: () => Promise<MoveOutcome | null>;
  /** The Gather's "keep them" tick. Back on whenever the target changes. */
  setGatherKeepReading: (on: boolean) => void;
  /** The Worklist card's "keep them" tick. Back on for each group. */
  setCardKeepReading: (on: boolean) => void;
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
   * I: marks the card's group intentional, or unmarks it when it is (under *Intentional*).
   * Not recorded in history. `null` with no card or no marks; rejects while the marks file
   * is unread, saving nothing.
   */
  toggleIntentional: () => Promise<{ marked: boolean } | null>;
  /**
   * The active list, as the open book's binding implies it (`useActiveView`). `null` until
   * config has loaded: every dictionary then counts as active.
   */
  setActiveProperNouns: (activeProperNouns: readonly string[] | null) => void;
  /** On the mode's survivor card (the Worklist card, or the Basket's open conflict): ticks or
   * unticks a copy. The target's own copy stays ticked; an unticked copy stays where it is. */
  toggleInclude: (dictionaryId: string) => void;
  /** On the mode's survivor card: starts the survivor from a ticked copy, dropping edits. On a
   * conflict this decides it; picking the target's own keeps it and writes nothing. */
  pickSurvivor: (dictionaryId: string) => void;
  /** On the mode's survivor card: edits the survivor's fields. */
  editSurvivor: (patch: EntryPatch) => void;
  /** Picks the dictionary the survivor lives in. */
  pickTarget: (dictionaryId: string) => void;
  /**
   * Enter: commits the card as one Dictionary Edit, planned against the dictionaries the card
   * shows, so an entry changed since is refused with its key named. `null` when there was
   * nothing to commit.
   */
  consolidate: () => Promise<MoveOutcome | null>;
}

/** The card's own state: what the user did on it. Dropped when the card's group changes.
 * Unlike a conflict it records no `decidedOver`: a conflict's decision lets Gather commit
 * without the card showing, so a copy added since must reopen it, while Enter commits this
 * card as shown, a copy added since included. */
interface CardState extends SurvivorChoice {
  key: string;
  targetId: string | null;
  /** The "keep them" tick. */
  keep: boolean;
}

/** The home a card suggests: a generic copy, else a base one, else the first ticked copy. */
function suggestTarget(included: readonly FamilyCopy[], fallback: string): string {
  return (
    included.find((copy) => tierOf(copy.dictionaryId) === 'generic')?.dictionaryId ??
    included.find((copy) => tierOf(copy.dictionaryId) === 'root')?.dictionaryId ??
    included[0]?.dictionaryId ??
    fallback
  );
}

const EMPTY_COUNTS: Record<WorklistFilter, number> = {
  differs: 0,
  same: 0,
  inactive: 0,
  perNovel: 0,
  all: 0,
  intentional: 0,
};

/** The mark naming `group` as it is now. */
function markOf(group: DuplicateGroup): IntentionalMark {
  return intentionalMark(
    group.family,
    group.source,
    group.copies.map((copy) => copy.dictionaryId)
  );
}

/** A gather that stopped before its commit: nothing moved, so nothing else happened. */
function notMoved(reason: string): MoveOutcome {
  return { result: { status: 'invalid', reason }, keep: null, left: 0, mark: null };
}

/** A partial consolidation's mark: a failure is reported with the commit, which stands. */
async function writeMark(marks: WorkspaceMarks, mark: IntentionalMark): Promise<MarkOutcome> {
  try {
    await marks.mark(mark);
    return { error: null };
  } catch (error) {
    return { error: extractErrorMessage(error) };
  }
}

/** A history effect's marks write: nothing awaits it, so a failure is logged, never thrown
 * into the replay that runs it. */
function quietly(write: () => Promise<void>, what: string): () => void {
  return () => {
    void (async () => {
      try {
        await write();
      } catch (error) {
        logger.error(`Could not ${what} an intentional mark:`, error);
      }
    })();
  };
}

/** A result group's flags over a basket's keys (`entryRefKey`) and the target's entries. */
function resultFlags(
  group: SearchGroup,
  added: ReadonlySet<string>,
  targetId: string | null,
  targetEntries: Dictionaries[string] | undefined
): ResultFlags {
  const copies = group.copies.map((copy): CopyFlags => {
    const isAdded = added.has(entryRefKey({ dictionaryId: copy.dictionaryId, key: group.source }));
    const isTarget = copy.dictionaryId === targetId;
    return { added: isAdded, isTarget, addable: !isAdded && !isTarget };
  });
  return {
    inTarget: targetEntries?.[group.source] !== undefined,
    allAdded: copies.every((copy) => copy.added || copy.isTarget),
    copies,
  };
}

export function createCrossDictionaryWorkspace(deps: WorkspaceDeps): CrossDictionaryWorkspace {
  const listeners = new Set<() => void>();
  const glossCache = createGlossCache();

  let isOpen = false;
  let mode: WorkspaceMode = 'worklist';
  let family: MoveFamily = 'lexical';
  let filter: WorklistFilter = 'differs';
  let query = '';
  let activeProperNouns: readonly string[] | null = null;
  let skipped: ReadonlySet<string> = new Set();
  /** The card's group in the queue. */
  let queueCursor: KeyedCursor = CURSOR_AT_START;

  // The family index both modes read, and what it was read from.
  let familyIndex: FamilyIndex | null = null;
  let familyIndexActive: readonly string[] | null = null;

  // The last build of the duplicate groups, and the family index it was built over.
  let groups: DuplicateGroup[] = [];
  let groupsFrom: FamilyIndex | null = null;

  // The card's consolidation: what the user did on it.
  let cardState: CardState | null = null;
  let consolidating = false;

  // The Basket: one per family (its refs, filters, target and decisions), one query for both.
  const baskets: Record<MoveFamily, FamilyBasket> = {
    lexical: EMPTY_FAMILY_BASKET,
    patterns: EMPTY_FAMILY_BASKET,
  };
  let searchQuery = '';
  let resultCursor: KeyedCursor = CURSOR_AT_START;
  // The search index and the last search, and what each was made from.
  let searchIndex: SearchIndex | null = null;
  let searchIndexFrom: FamilyIndex | null = null;
  let searched: SearchResult | null = null;
  let searchedFrom: { index: SearchIndex; query: string; filters: BasketFilters } | null = null;

  // The gather: what is open.
  let choosingTarget = false;
  let openSource: string | null = null;
  let gathering = false;

  let unsubscribe: (() => void) | null = null;
  // The marks, as keys, rebuilt only when the file's state changes.
  let marksFrom: IntentionalMarks | null | undefined;
  let markedKeys: ReadonlySet<string> = new Set();
  const commitPoint = createCommitPoint({
    commit: deps.commit,
    keepReading: deps.keepReading,
    notify: deps.notify,
    records: () => deps.books?.state().value ?? null,
  });
  // What views read, and the moves it shows, which Consolidate and Gather commit: always
  // replaced together (`publish`).
  let { snapshot, moves } = derive();

  function currentMarkedKeys(): ReadonlySet<string> {
    const value = deps.marks?.file.state().value ?? null;
    if (value !== marksFrom) {
      marksFrom = value;
      markedKeys = new Set((value?.marks ?? []).map(intentionalMarkKey));
    }
    return markedKeys;
  }

  /** The family index of the current snapshot, family and active list, read again only when
   * one of them changed. Each caller decides whether it needs one now. */
  function currentFamilyIndex(): FamilyIndex {
    const { dictionaries } = deps.dictionaries.getSnapshot();
    if (
      familyIndex?.dictionaries !== dictionaries ||
      familyIndex.family !== family ||
      familyIndexActive !== activeProperNouns
    ) {
      familyIndex = buildFamilyIndex(dictionaries, family, isActive);
      familyIndexActive = activeProperNouns;
    }
    return familyIndex;
  }

  function currentGroups(): DuplicateGroup[] {
    if (!isOpen) return groups;
    const index = currentFamilyIndex();
    if (groupsFrom !== index) {
      groups = buildDuplicateGroups(index);
      groupsFrom = index;
    }
    return groups;
  }

  function freshCard(key: string): CardState {
    return { key, excluded: new Set(), survivorId: null, targetId: null, edits: {}, keep: true };
  }

  function deriveCard(
    group: DuplicateGroup | null
  ): { card: WorklistCard; preview: MovePreview } | null {
    if (!group || !isOpen || !groupsFrom) return null;
    if (cardState?.key !== group.key) cardState = null;
    const state = cardState ?? freshCard(group.key);
    const ticked = group.copies.filter((copy) => !state.excluded.has(copy.dictionaryId));
    const suggestedTargetId = suggestTarget(ticked, group.copies[0].dictionaryId);
    const targetId = state.targetId ?? suggestedTargetId;
    const {
      copies: cardCopies,
      survivor,
      fields,
      differs,
    } = deriveSurvivor(group.copies, state, targetId);
    const included = cardCopies.filter((copy) => copy.included);

    const preview = commitPoint.preview({
      // The index the card's group was built from.
      index: groupsFrom,
      moved: included.map((copy) => ({ dictionaryId: copy.dictionaryId, key: group.source })),
      targetId,
      resolutions: {
        [group.source]: {
          kind: 'write',
          translation: fields.translation,
          metadata: buildEntryMetadata(fields),
        },
      },
      keepOn: state.keep,
    });
    const card: WorklistCard = {
      copies: cardCopies,
      survivorId: survivor?.dictionaryId ?? null,
      targetId,
      suggestedTargetId,
      targets: groupsFrom.dictionaryIds,
      fields,
      differs,
      problem: preview.problem,
      impact: preview.impact,
      canConsolidate: preview.canCommit && !consolidating,
      consolidating,
    };
    return { card, preview };
  }

  /** Applies `change` to the open conflict's card. */
  function updateConflict(change: (state: ConflictState, card: GatherCard) => ConflictState): void {
    const card = snapshot.basket.gather?.card;
    if (!card) return;
    const basket = baskets[family];
    const conflicts = new Map(basket.conflicts);
    conflicts.set(card.source, change(conflicts.get(card.source) ?? FRESH_CONFLICT, card));
    baskets[family] = { ...basket, conflicts };
    publish();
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

  function isActive(id: string): boolean {
    return activeProperNouns === null ? true : isActiveDictionary(activeProperNouns, id);
  }

  /** Searches only while the Basket shows; the index is kept per snapshot, family and active
   * list, and the result per index, query and filters. */
  function currentSearch(): SearchResult | null {
    if (!isOpen || mode !== 'basket') return null;
    const index = currentFamilyIndex();
    if (!searchIndex || searchIndexFrom !== index) {
      searchIndex = buildSearchIndex(index);
      searchIndexFrom = index;
    }
    const { filters } = baskets[family];
    if (
      !searched ||
      searchedFrom?.index !== searchIndex ||
      searchedFrom.query !== searchQuery ||
      searchedFrom.filters !== filters
    ) {
      searched = searchBasket(searchIndex, searchQuery, filters);
      searchedFrom = { index: searchIndex, query: searchQuery, filters };
    }
    return searched;
  }

  /**
   * Carries renamed dictionaries' new ids into everything here that names one: both baskets
   * (`FamilyBasket.renamed`) and the Worklist card. Publishes nothing: the store's own publish
   * follows. Runs while the workspace is closed too, since its baskets last for the session.
   */
  function applyRenames(renames: readonly DictionaryRename[]): void {
    for (const of of MOVE_FAMILIES) baskets[of] = renamed(baskets[of], renames);
    if (cardState) {
      const { targetId } = cardState;
      cardState = {
        ...choiceAfterRename(cardState, renames),
        targetId: targetId === null ? null : renamedId(targetId, renames),
      };
    }
  }

  function basketEntries(of: MoveFamily): BasketEntry[] {
    const { dictionaries } = deps.dictionaries.getSnapshot();
    const entries: BasketEntry[] = [];
    for (const ref of baskets[of].refs.values()) {
      const value = dictionaries[ref.dictionaryId]?.[ref.key];
      if (value !== undefined) entries.push({ ref, fields: entryFields(value) });
    }
    return entries;
  }

  /** The current family's target as the store holds it, or `null`. A pending target holds
   * nothing until Gather creates it. */
  function currentTarget(): { id: string; entries: Dictionaries[string]; pending: boolean } | null {
    const { target: id, pendingCreate } = baskets[family];
    if (id === null) return null;
    const entries = deps.dictionaries.getSnapshot().dictionaries[id];
    if (entries) return { id, entries, pending: false };
    return pendingCreate !== null ? { id, entries: {}, pending: true } : null;
  }

  function setTarget(id: string, pendingCreate: string | null): void {
    choosingTarget = false;
    const changed = baskets[family].target !== id;
    baskets[family] = retargeted(baskets[family], id, pendingCreate);
    if (changed) {
      restartResultCursor();
      openSource = null;
      publish();
      openSource =
        snapshot.basket.gather?.conflicts.find((conflict) => conflict.status === 'open')?.source ??
        null;
    }
    publish();
  }

  /**
   * Creates a pending target and waits for the Dictionary Store to hold it. The reason it
   * could not, or `null`. Creation is outside the gather's edit, so outside its undo.
   */
  async function createPending(of: MoveFamily, targetId: string): Promise<string | null> {
    const properNounsId = baskets[of].pendingCreate;
    const create = deps.createDictionary;
    if (!properNounsId || !create) return `${getDictionaryLabel(targetId)} cannot be created here`;
    const label = getDictionaryLabel(properNounsId);
    try {
      const result = await create(properNounsId);
      if (!result.success) {
        return `Could not create ${label}: ${result.error ?? 'unknown error'}. Nothing was moved`;
      }
    } catch (error) {
      return `Could not create ${label}: ${extractErrorMessage(error)}. Nothing was moved`;
    }
    if (!deps.dictionaries.getSnapshot().dictionaries[targetId]) {
      return `${getDictionaryLabel(targetId)} was created but could not be loaded. Nothing was moved`;
    }
    if (baskets[of].pendingCreate === properNounsId) {
      baskets[of] = { ...baskets[of], pendingCreate: null };
    }
    return null;
  }

  /** What undoing a gather into a dictionary it created leaves: the dictionary itself. */
  function createdNote(targetId: string): string {
    const entries = deps.dictionaries.getSnapshot().dictionaries[targetId];
    const state = [
      entries && Object.keys(entries).length === 0 ? 'empty' : null,
      isActive(targetId) ? null : 'inactive',
    ].filter((word) => word !== null);
    const label = getDictionaryLabel(targetId);
    return `Gather undone. ${label} was created for it and stays${state.length > 0 ? ', ' + state.join(' and ') : ''}: no dictionary is deleted`;
  }

  /** The target's end state, and the move it comes to. */
  function deriveGather(
    entries: readonly BasketEntry[],
    results: readonly SearchGroup[]
  ): { view: GatherView; preview: MovePreview } | null {
    const target = currentTarget();
    if (!target) return null;
    const targetId = target.id;
    const pending = target.pending;
    const states = baskets[family].conflicts;

    const bySource = new Map<string, BasketEntry[]>();
    for (const item of entries) {
      // A copy living in the target is the target's own entry, not something to move.
      if (item.ref.dictionaryId === targetId) continue;
      const items = bySource.get(item.ref.key);
      if (items) items.push(item);
      else bySource.set(item.ref.key, [item]);
    }

    const conflicts: GatherConflict[] = [];
    const incoming: BasketEntry[] = [];
    const moved: EntryRef[] = [];
    const resolutions: Record<string, GatherResolution> = {};
    let card: GatherCard | null = null;
    let merged = 0;
    let open = 0;
    for (const [source, items] of bySource) {
      const targetValue = target.entries[source];
      if (items.length === 1 && targetValue === undefined) {
        incoming.push(items[0]);
        moved.push(items[0].ref);
        continue;
      }
      const state = states.get(source) ?? FRESH_CONFLICT;
      // The target's own copy first: locked, and the default survivor.
      const { copies, survivor, fields, differs } = deriveSurvivor(
        [
          ...(targetValue === undefined
            ? []
            : [
                {
                  dictionaryId: targetId,
                  fields: entryFields(targetValue),
                  active: isActive(targetId),
                },
              ]),
          ...items.map((item) => ({
            dictionaryId: item.ref.dictionaryId,
            fields: item.fields,
            active: isActive(item.ref.dictionaryId),
          })),
        ],
        state,
        targetId
      );
      const own = copies.find((copy) => copy.locked) ?? null;
      const movedHere = items.filter((item) => !state.excluded.has(item.ref.dictionaryId));
      // Identical in every field, the target's copy included: nothing to decide. Nor with
      // every basket copy unticked: nothing moves.
      const status: ConflictStatus =
        state.decidedOver === copySetKey(copies) || movedHere.length === 0
          ? 'resolved'
          : differingFields(copies).size === 0
            ? 'merged'
            : 'open';
      if (status === 'open') open += 1;
      if (status === 'merged') merged += 1;
      conflicts.push({ source, status, copies });
      if (source === openSource) {
        card = {
          source,
          status,
          copies,
          survivorId: survivor?.dictionaryId ?? null,
          fields,
          differs,
        };
      }

      if (movedHere.length === 0) continue;
      for (const item of movedHere) moved.push(item.ref);
      const edited = Object.keys(state.edits).length > 0;
      resolutions[source] =
        survivor === own && own !== null && !edited
          ? { kind: 'keepTarget' }
          : {
              kind: 'write',
              translation: fields.translation,
              metadata: buildEntryMetadata(fields),
            };
    }

    const inTarget: BasketEntry[] = [];
    for (const group of results) {
      const value = target.entries[group.source];
      if (value !== undefined) {
        inTarget.push({
          ref: { dictionaryId: targetId, key: group.source },
          fields: entryFields(value),
        });
      }
    }

    // A pending target's plan is only shown, never committed: Gather plans again once the
    // store holds the dictionary.
    // An open conflict has no resolution yet: the impact shows, the plan waits.
    const preview = commitPoint.preview({
      index: currentFamilyIndex(),
      moved,
      targetId,
      pending,
      resolutions: open === 0 ? resolutions : null,
      keepOn: baskets[family].keep,
    });
    const view: GatherView = {
      impact: preview.impact,
      targetId,
      pending,
      conflicts,
      merged,
      open,
      incoming,
      inTarget,
      card,
      problem: preview.problem,
      canGather:
        preview.canCommit && !gathering && (!pending || deps.createDictionary !== undefined),
      gathering,
    };
    return { view, preview };
  }

  function deriveBasket(): {
    basket: BasketSnapshot;
    counts: Record<MoveFamily, number>;
    preview: MovePreview | null;
  } {
    const search = currentSearch();
    const searchedGroups = search?.groups ?? [];
    const target = currentTarget();
    const basket = baskets[family];
    const results =
      target && basket.notInTarget
        ? searchedGroups.filter((group) => target.entries[group.source] === undefined)
        : searchedGroups;
    // No search ran while the Basket is hidden, so its cursor keeps its place.
    const settled = settle(resultCursor, search ? results : null);
    resultCursor = settled.cursor;
    const entries = basketEntries(family);
    // A copy, so a snapshot's flags stay what was published with it.
    const added: ReadonlySet<string> = new Set(basket.refs.keys());
    const targetId = basket.target;
    const flagsOf = (group: SearchGroup): ResultFlags =>
      resultFlags(group, added, targetId, target?.entries);
    const other: MoveFamily = family === 'lexical' ? 'patterns' : 'lexical';
    const counts = {
      [family]: entries.length,
      [other]: basketEntries(other).length,
    } as Record<MoveFamily, number>;
    const gather = deriveGather(entries, searchedGroups);
    return {
      basket: {
        query: searchQuery,
        filters: basket.filters,
        results,
        dictionaryCounts: search?.dictionaryCounts ?? new Map(),
        cursor: settled.position,
        current: settled.current,
        entries,
        targetId,
        choosingTarget,
        targets: currentFamilyIndex().dictionaryIds,
        notInTarget: basket.notInTarget,
        filtering: basket.notInTarget || isFiltering(basket.filters),
        flagsOf,
        gather: gather?.view ?? null,
      },
      counts,
      preview: gather?.preview ?? null,
    };
  }

  /** Everything the views show, and the previews of the two moves it offers. */
  function derive(): {
    snapshot: WorkspaceSnapshot;
    moves: { card: MovePreview | null; gather: MovePreview | null };
  } {
    const all = currentGroups();
    const marked = currentMarkedKeys();
    const narrowed = all.filter((group) => matchesWorklistQuery(group, query));
    const intentional = new Set(
      marked.size === 0
        ? []
        : narrowed.filter((group) => marked.has(intentionalMarkKey(markOf(group))))
    );
    const counts = { ...EMPTY_COUNTS };
    for (const group of narrowed) {
      const isIntentional = intentional.has(group);
      for (const f of WORKLIST_FILTERS) {
        if (passesWorklistFilter(group, f, isIntentional)) counts[f] += 1;
      }
    }
    const queue = narrowed.filter((group) =>
      passesWorklistFilter(group, filter, intentional.has(group))
    );
    const settled = settle(queueCursor, queue);
    queueCursor = settled.cursor;
    const { current } = settled;
    const { basket, counts: basketCounts, preview: gatherPreview } = deriveBasket();
    const card = deriveCard(current);
    const { characters } = deps.dictionaries.getSnapshot().dictionaries;
    const next: WorkspaceSnapshot = {
      isOpen,
      mode,
      family,
      basketCounts,
      basket,
      filter,
      query,
      queue,
      counts,
      currentIntentional: current !== null && intentional.has(current),
      cursor: settled.position,
      current,
      skipped,
      card: card?.card ?? null,
      gloss: (source) => glossCache(source, characters),
    };
    return { snapshot: next, moves: { card: card?.preview ?? null, gather: gatherPreview } };
  }

  function publish(): void {
    ({ snapshot, moves } = derive());
    for (const listener of listeners) listener();
  }

  /** Puts the card back at the head of a queue that just changed shape. */
  function restartCursor(): void {
    queueCursor = CURSOR_AT_START;
  }

  function setFamily(next: MoveFamily): void {
    if (next === family) return;
    family = next;
    openSource = null;
    choosingTarget = false;
    restartCursor();
    restartResultCursor();
    publish();
  }

  function restartResultCursor(): void {
    resultCursor = CURSOR_AT_START;
  }

  function moveResultTo(index: number): void {
    const { results } = snapshot.basket;
    if (results.length === 0) return;
    resultCursor = cursorAt(results, index);
    publish();
  }

  /** Adds `refs` to the current family's basket, in order, keeping those already there. A
   * copy living in the target is never added: it would be gathered onto itself. */
  function addToBasket(refs: readonly EntryRef[]): void {
    const basket = baskets[family];
    const next = new Map(basket.refs);
    for (const ref of refs) {
      const key = entryRefKey(ref);
      if (!next.has(key) && ref.dictionaryId !== basket.target) next.set(key, ref);
    }
    if (next.size === basket.refs.size) return;
    baskets[family] = { ...basket, refs: next };
    publish();
  }

  function refsOf(group: SearchGroup): EntryRef[] {
    return group.copies.map((copy) => ({ dictionaryId: copy.dictionaryId, key: group.source }));
  }

  function moveTo(index: number): void {
    const { queue } = snapshot;
    if (queue.length === 0) return;
    queueCursor = cursorAt(queue, index);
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
      const fromDictionaries = deps.dictionaries.subscribe(() => {
        if (isOpen) publish();
      });
      const fromRenames = deps.dictionaries.onRename(applyRenames);
      const marks = deps.marks?.file;
      const fromMarks = marks?.subscribe(() => {
        if (isOpen) publish();
      });
      const books = deps.books;
      const fromBooks = books?.subscribe(() => {
        if (isOpen) publish();
      });
      unsubscribe = () => {
        fromDictionaries();
        fromRenames();
        fromMarks?.();
        fromBooks?.();
      };
      // A failed read leaves the records unreadable: no move then has an impact.
      if (books) {
        void (async () => {
          try {
            await books.load();
          } catch (error) {
            logger.error('Could not read the book records for the impact line:', error);
          }
        })();
      }
      // A failed read leaves the file unreadable (no marks, every write refused).
      if (marks) {
        void (async () => {
          try {
            await marks.load();
          } catch (error) {
            logger.error('Could not read the intentional marks:', error);
          }
        })();
      }
      publish();
    },

    detach() {
      unsubscribe?.();
      unsubscribe = null;
    },

    open() {
      if (isOpen) return;
      isOpen = true;
      mode = 'worklist';
      publish();
    },

    toggleMode() {
      mode = mode === 'worklist' ? 'basket' : 'worklist';
      publish();
    },

    setMode(next) {
      if (next === mode) return;
      mode = next;
      publish();
    },

    setSearchQuery(next) {
      if (next === searchQuery) return;
      searchQuery = next;
      restartResultCursor();
      publish();
    },

    setBasketFilters(patch) {
      baskets[family] = { ...baskets[family], filters: { ...baskets[family].filters, ...patch } };
      restartResultCursor();
      publish();
    },

    clearBasketFilters() {
      const basket = baskets[family];
      if (!basket.notInTarget && !isFiltering(basket.filters)) return;
      baskets[family] = filtersCleared(basket);
      restartResultCursor();
      publish();
    },

    moveResultCursor(delta) {
      if (snapshot.basket.cursor === -1) return;
      moveResultTo(snapshot.basket.cursor + delta);
    },

    selectResult(index) {
      moveResultTo(index);
    },

    addCurrentGroup() {
      const group = snapshot.basket.current;
      if (group) addToBasket(refsOf(group));
    },

    addCurrentFirstCopy() {
      const group = snapshot.basket.current;
      const targetId = baskets[family].target;
      const first = group && refsOf(group).find((ref) => ref.dictionaryId !== targetId);
      if (first) addToBasket([first]);
    },

    addGroup(group) {
      addToBasket(refsOf(group));
    },

    addCopy(ref) {
      addToBasket([ref]);
    },

    removeFromBasket(ref) {
      const basket = baskets[family];
      const key = entryRefKey(ref);
      if (!basket.refs.has(key)) return;
      const refs = new Map(basket.refs);
      refs.delete(key);
      baskets[family] = { ...basket, refs };
      publish();
    },

    setChoosingTarget(open) {
      if (open === choosingTarget) return;
      choosingTarget = open;
      publish();
    },

    pickBasketTarget(dictionaryId) {
      if (getMoveFamily(dictionaryId) !== family) return;
      setTarget(dictionaryId, null);
    },

    pickNewBasketTarget(properNounsId) {
      const targetId = creatableTarget(properNounsId, family);
      if (targetId === null) return;
      const exists = deps.dictionaries.getSnapshot().dictionaries[targetId] !== undefined;
      setTarget(targetId, exists ? null : properNounsId);
    },

    setNotInTarget(on) {
      if (baskets[family].notInTarget === on) return;
      baskets[family] = { ...baskets[family], notInTarget: on };
      restartResultCursor();
      publish();
    },

    openConflict(source) {
      if (source === openSource) return;
      openSource = source;
      publish();
    },

    acceptConflict() {
      const card = snapshot.basket.gather?.card;
      if (!card) return;
      updateConflict((state, open) => ({ ...state, decidedOver: copySetKey(open.copies) }));
      const conflicts = snapshot.basket.gather?.conflicts ?? [];
      const at = conflicts.findIndex((conflict) => conflict.source === card.source);
      const next =
        conflicts.slice(at + 1).find((conflict) => conflict.status === 'open') ??
        conflicts.find((conflict) => conflict.status === 'open');
      openSource = next?.source ?? null;
      publish();
    },

    async gather() {
      const view = snapshot.basket.gather;
      const confirmed = moves.gather;
      if (!view?.canGather || !confirmed) return null;
      const of = family;
      const { targetId } = confirmed;
      gathering = true;
      publish();
      try {
        let preview = confirmed;
        if (view.pending) {
          // The dictionary first; the move commits only once the store lists and loads it,
          // planned again (by `publish`) against the store that holds it. Nothing stops the
          // user, or an edit already queued, while the create runs, so the new plan must make
          // the very edit Gather was pressed on.
          const failure = await createPending(of, targetId);
          if (failure) return notMoved(failure);
          publish();
          const replanned = moves.gather;
          if (!replanned || !sameMove(confirmed, replanned)) {
            return notMoved(
              `The basket changed while ${getDictionaryLabel(targetId)} was created; nothing was moved. It exists now: check the basket and Gather again`
            );
          }
          preview = replanned;
        }
        const outcome = await commitPoint.commit(preview, {
          verb: 'Gather',
          // Undo takes back the entries only: a dictionary created stays, and so does every
          // book's set the tick added the target to.
          undoneLead: view.pending ? () => createdNote(targetId) : undefined,
          onLanded: () => {
            baskets[of] = landed(baskets[of], preview.moved);
            if (of === family) openSource = null;
          },
        });
        return { ...outcome, left: 0, mark: null };
      } finally {
        gathering = false;
        publish();
      }
    },

    setGatherKeepReading(on) {
      if (baskets[family].keep === on) return;
      baskets[family] = { ...baskets[family], keep: on };
      publish();
    },

    setCardKeepReading(on) {
      updateCard((state) => (state.keep === on ? state : { ...state, keep: on }));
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
      if (after !== -1) queueCursor = cursorAt(queue, after);
      publish();
    },

    async toggleIntentional() {
      const { current: group, currentIntentional } = snapshot;
      const marks = deps.marks;
      // The card is disabled while it commits: its group is about to change.
      if (!group || !marks || consolidating) return null;
      const mark = markOf(group);
      if (currentIntentional) await marks.unmark(mark);
      else await marks.mark(mark);
      return { marked: !currentIntentional };
    },

    setActiveProperNouns(next) {
      if (next === activeProperNouns) return;
      activeProperNouns = next;
      if (isOpen) publish();
    },

    toggleInclude(dictionaryId) {
      if (mode === 'basket') {
        updateConflict((state, card) => toggleCopy(state, card.copies, dictionaryId));
      } else updateCard((state, card) => toggleCopy(state, card.copies, dictionaryId));
    },

    pickSurvivor(dictionaryId) {
      if (mode === 'basket') {
        updateConflict((state, card) => {
          const picked = pickCopy(state, card.copies, dictionaryId);
          return picked === state ? state : { ...picked, decidedOver: copySetKey(card.copies) };
        });
      } else updateCard((state, card) => pickCopy(state, card.copies, dictionaryId));
    },

    editSurvivor(patch) {
      if (mode === 'basket') updateConflict((state) => editChoice(state, patch));
      else updateCard((state) => editChoice(state, patch));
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
      const preview = moves.card;
      if (!card?.canConsolidate || !group || !preview) return null;
      const leftOut = card.copies.filter((copy) => !copy.included);
      const left = leftOut.length;
      // A partial consolidation leaves a smaller group on purpose: the survivor plus the copies
      // left out. Its mark is written after the commit and taken back by its undo, which puts
      // back the mark the whole group had (consolidated under *Intentional*), if any.
      const marks = deps.marks;
      const previous = snapshot.currentIntentional ? markOf(group) : null;
      const mark =
        left > 0 && marks
          ? intentionalMark(group.family, group.source, [
              card.targetId,
              ...leftOut.map((copy) => copy.dictionaryId),
            ])
          : null;
      const markEffects: HistoryEffects | undefined =
        mark && marks
          ? {
              // Writing `previous` drops `mark` with it: one mark per source.
              undone: quietly(
                () => (previous ? marks.mark(previous) : marks.unmark(mark)),
                'remove'
              ),
              redone: quietly(() => marks.mark(mark), 'restore'),
            }
          : undefined;
      consolidating = true;
      publish();
      try {
        const outcome = await commitPoint.commit(preview, {
          verb: 'Consolidation',
          effects: markEffects,
        });
        if (outcome.result.status !== 'ok') return { ...outcome, left, mark: null };
        const marked = mark && marks ? await writeMark(marks, mark) : null;
        // A partly consolidated group leaves the queue once marked; unmarked, it stays, and its
        // card starts over.
        if (cardState?.key === group.key) cardState = null;
        return { ...outcome, left, mark: marked };
      } finally {
        consolidating = false;
        publish();
      }
    },
  };
}
