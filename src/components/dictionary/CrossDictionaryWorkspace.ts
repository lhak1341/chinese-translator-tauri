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
  hasPairedPatterns,
  isProperNounsDict,
  renamedId,
  tierOf,
  toPatternsId,
  type DictionaryRename,
  type MoveFamily,
} from '../../utils/dictionary/DictionaryIdClassifier';
import {
  bookSetIdOf,
  describeImpact,
  keepingBooks,
  moveImpact,
  NO_IMPACT,
  type MovedSource,
  type MoveImpact,
} from '../../utils/dictionary/DictionaryReach';
import type { BookRecords } from '../../types/ReaderTypes';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  entryRefKey,
  isInvalidPlan,
  type EntryRef,
  type GatherResolution,
  planGather,
  type Dictionaries as EditDictionaries,
  type PlanResult,
} from '../../utils/dictionary/DictionaryEdit';
import { rememberMoveTarget } from '../../utils/dictionary/RecentMoveTargets';
import {
  buildEntryMetadata,
  entryFields,
  type EntryFields,
  type EntryPatch,
} from '../../utils/dictionary/EntryValue';
import type { CommitResult } from './EditCommitter';
import type { DictionaryCreateResult } from '../../types/ElectronTypes';
import { isActiveDictionary } from '../../utils/dictionary/QuickAddTarget';
import {
  choiceAfterRename,
  deriveSurvivor,
  editChoice,
  NO_CHOICE,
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
  buildSearchIndex,
  NO_BASKET_FILTERS,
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

export interface WorkspaceDeps {
  /** The Dictionary Store, read only. */
  dictionaries: {
    getSnapshot: () => { dictionaries: Dictionaries };
    subscribe: (listener: () => void) => () => void;
    /** Heard before `subscribe`'s listeners, so the next publish reads the new ids. */
    onRename: (listener: (renames: readonly DictionaryRename[]) => void) => () => void;
  };
  /**
   * The Dictionary Store's commit, recording the edit in the dictionary history on success
   * (one Cmd+Z undoes a consolidation), with `effects` beside it: what undoing and redoing the
   * entry also does. Optional: without it the card cannot consolidate.
   */
  commit?: (
    plan: (dicts: EditDictionaries) => PlanResult,
    effects?: HistoryEffects
  ) => Promise<CommitResult>;
  /** The intentional marks (`IntentionalMarksBackend.ts`). Optional: without them no group
   * is intentional and I does nothing. */
  marks?: WorkspaceMarks;
  /**
   * Creates a proper-nouns dictionary (the pair, for a generic one), inactive and bound to no
   * book, and loads every half into the Dictionary Store: the Book Binding Store's create,
   * the Configuration tab's path. Optional: without it a pending target cannot be gathered.
   */
  createDictionary?: (properNounsId: string) => Promise<DictionaryCreateResult>;
  /** Tells the user something that happened outside a direct action (an undo's note). */
  notify?: (message: string) => void;
  /** The book records (`books.json`), read for each dictionary's Reach. Optional: without
   * them no move has an impact. */
  books?: AppFileReadable<BookRecords>;
  /**
   * "Keep them": the books named read the proper-nouns dictionary from now on (the Book
   * Binding Store's `keepReading`: the open book through config, the others through their
   * records). Rejects when a write failed. Optional: without it no tick is offered.
   */
  keepReading?: (dictionaryId: string, fingerprints: readonly string[]) => Promise<void>;
}

/**
 * The "keep them" tick: the losing books get `dictionaryId` (the target, or a patterns
 * target's proper-nouns half) in their dictionary sets. Offered only for a non-fiction target
 * that some book loses entries to from outside a root dictionary.
 */
export interface KeepOffer {
  /** The proper-nouns id the books' sets get. */
  dictionaryId: string;
  /** Ticked (the default). */
  on: boolean;
  /** The books the tick gives the target: the losing ones that read a moved entry outside a
   * root dictionary (`keepingBooks`). Never empty: with none, no tick is offered. */
  fingerprints: readonly string[];
  /** The target's entries the move does not bring, which those books also start reading. */
  otherEntries: number;
}

/** A commit point's impact line: the books the move changes (GLOSSARY.md "Reach"). */
export interface CommitImpact extends MoveImpact {
  /** "3 books lose 14 entries · 1 gains 2", or `null` when no book changes. */
  line: string | null;
  /** The target is one novel's dictionary: no tick, the losing books lose the entries. */
  fictionTarget: boolean;
  keep: KeepOffer | null;
}

/** What applying the tick after a commit came to. */
export interface KeepOutcome {
  dictionaryId: string;
  /** How many books were to keep reading it. */
  books: number;
  /** Why it could not be written, or `null`. */
  error: string | null;
}

/** Whether a partial consolidation's mark over what it left was written: `error` says why not. */
export interface MarkOutcome {
  error: string | null;
}

/**
 * What a commit point's commit came to, for a consolidation and a gather alike (GLOSSARY.md
 * "Move outcome"; `describeMove` words it). A result other than `ok` carries no tick and no
 * mark.
 */
export interface MoveOutcome {
  result: CommitResult;
  /** What the "keep them" tick did, or `null` when it was not applied. */
  keep: KeepOutcome | null;
  /** Unticked copies a consolidation left where they are; 0 for a gather. */
  left: number;
  /** The mark a partial consolidation wrote over what it left, or `null` when none was due. */
  mark: MarkOutcome | null;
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
  /** The character-only gloss of `source`, cached until `characters` changes. */
  gloss: (source: string) => string;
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

/** What the user did on one conflict's card. Kept per family and source; dropped when the
 * target changes and after a gather. */
interface ConflictState extends SurvivorChoice {
  /** The copies (`copySetKey`) the user decided over by picking a survivor or accepting the
   * card, or `null`. A copy added or gone since reopens the conflict: it was not decided. */
  decidedOver: string | null;
}

const FRESH_CONFLICT: ConflictState = { ...NO_CHOICE, decidedOver: null };

/** The copies a conflict decision was made over, as one string. */
function copySetKey(copies: readonly CardCopy[]): string {
  return copies.map((copy) => copy.dictionaryId).join('\t');
}

/** A `copySetKey` over the same copies, under their dictionaries' new ids. */
function copySetAfterRename(key: string, renames: readonly DictionaryRename[]): string {
  return key
    .split('\t')
    .map((id) => renamedId(id, renames))
    .join('\t');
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

/** One move's commit, as `commitMove` runs it for a consolidation or a gather. */
interface MoveCommit {
  commit: NonNullable<WorkspaceDeps['commit']>;
  /** A valid plan, made from the dictionaries the view was built from. */
  plan: PlanResult;
  impact: CommitImpact;
  /** Where the entries go: remembered as a recent move target once the commit lands. */
  targetId: string;
  /** The undo note's word: "Consolidation undone: 1 book still reads …". */
  verb: 'Consolidation' | 'Gather';
  /** What undoing and redoing the entry also does, beside the undo note. */
  extra?: HistoryEffects;
  /** Replaces the undo note, given what "keep them" left (or `null`). */
  undoneNote?: (keptNote: string | null) => string | null;
  /** Sync cleanup once the commit lands, before the tick. */
  onLanded?: () => void;
  /** Unticked copies left where they are (a consolidation's), for the outcome. */
  left?: number;
  /** Writes the mark once the tick is applied; resolves `null` when none is due. */
  mark?: () => Promise<MarkOutcome | null>;
}

/** A gather that stopped before its commit: nothing moved, so nothing else happened. */
function notMoved(reason: string): MoveOutcome {
  return { result: { status: 'invalid', reason }, keep: null, left: 0, mark: null };
}

/** What undoing a move leaves of its "keep them": the books still read the target. */
function keptNote(kept: KeepOutcome | null): string | null {
  if (!kept || kept.error !== null || kept.books === 0) return null;
  const label = getDictionaryLabel(kept.dictionaryId);
  return kept.books === 1
    ? `1 book still reads ${label}`
    : `${kept.books} books still read ${label}`;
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
  /** The card's group, by key, so it stays on the card when the queue is rebuilt around it. */
  let cursorKey: string | null = null;
  let cursorIndex = 0;

  // The family index both modes read, and what it was read from.
  let familyIndex: FamilyIndex | null = null;
  let familyIndexActive: readonly string[] | null = null;

  // The last build of the duplicate groups, and the family index it was built over.
  let groups: DuplicateGroup[] = [];
  let groupsFrom: FamilyIndex | null = null;

  // The card's consolidation: what the user did on it, and the plan it comes to.
  let cardState: CardState | null = null;
  let cardPlan: PlanResult | null = null;
  let consolidating = false;

  // The Basket: one basket and one set of filters per family, one query for both.
  const baskets: Record<MoveFamily, Map<string, EntryRef>> = {
    lexical: new Map(),
    patterns: new Map(),
  };
  const basketFilters: Record<MoveFamily, BasketFilters> = {
    lexical: NO_BASKET_FILTERS,
    patterns: NO_BASKET_FILTERS,
  };
  let searchQuery = '';
  let resultKey: string | null = null;
  let resultIndex = 0;
  // The search index and the last search, and what each was made from.
  let searchIndex: SearchIndex | null = null;
  let searchIndexFrom: FamilyIndex | null = null;
  let searched: SearchResult | null = null;
  let searchedFrom: { index: SearchIndex; query: string; filters: BasketFilters } | null = null;

  // The gather: a target, a "Not in target" filter and conflict decisions per family; the
  // open card; and the plan the view comes to, with the refs it moves.
  const basketTargets: Record<MoveFamily, string | null> = { lexical: null, patterns: null };
  // A target picked through "Create …": the proper-nouns id Gather creates, per family.
  const pendingCreates: Record<MoveFamily, string | null> = { lexical: null, patterns: null };
  const notInTarget: Record<MoveFamily, boolean> = { lexical: false, patterns: false };
  const conflictStates: Record<MoveFamily, Map<string, ConflictState>> = {
    lexical: new Map(),
    patterns: new Map(),
  };
  let choosingTarget = false;
  let openSource: string | null = null;
  let gatherPlan: PlanResult | null = null;
  let gatherMoved: readonly EntryRef[] = [];
  let gathering = false;

  // The Gather's "keep them" tick, per family: back on when the target changes.
  const keepGather: Record<MoveFamily, boolean> = { lexical: true, patterns: true };

  let unsubscribe: (() => void) | null = null;
  // The marks, as keys, rebuilt only when the file's state changes.
  let marksFrom: IntentionalMarks | null | undefined;
  let markedKeys: ReadonlySet<string> = new Set();
  let snapshot: WorkspaceSnapshot = derive();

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

  /** The entries a book given `setId` starts reading besides the moved ones: both halves of
   * a pair, less the moved sources the target already holds. */
  function otherEntries(setId: string, targetId: string, movedKeys: ReadonlySet<string>): number {
    const { dictionaries } = deps.dictionaries.getSnapshot();
    let count = 0;
    for (const id of hasPairedPatterns(setId) ? [setId, toPatternsId(setId)] : [setId]) {
      for (const key of Object.keys(dictionaries[id] ?? {})) {
        if (id !== targetId || !movedKeys.has(key)) count += 1;
      }
    }
    return count;
  }

  /** A commit point's impact line and tick, for `moves` into `targetId`. */
  function impactOf(
    moves: readonly MovedSource[],
    targetId: string,
    keepOn: boolean
  ): CommitImpact {
    const records = deps.books?.state().value ?? null;
    const impact = records ? moveImpact(moves, records) : NO_IMPACT;
    const fictionTarget = tierOf(targetId) === 'fiction';
    const setId = bookSetIdOf(targetId);
    const fingerprints =
      records && !fictionTarget && setId !== null && impact.losing.length > 0
        ? keepingBooks(moves, records)
        : [];
    const keep =
      setId !== null && fingerprints.length > 0 && deps.keepReading
        ? {
            dictionaryId: setId,
            on: keepOn,
            fingerprints,
            otherEntries: otherEntries(setId, targetId, new Set(moves.map((move) => move.key))),
          }
        : null;
    return { ...impact, line: describeImpact(impact), fictionTarget, keep };
  }

  /**
   * A commit point's move preview (GLOSSARY.md "Move preview"): `moved` into `targetId`,
   * planned over `dictionaries` with `resolutions`, or left unplanned when they are `null` (a
   * Gather with a conflict open still shows its impact). The Worklist card and Gather both read
   * their plan, problem, whether it can commit and their impact line here, a consolidation being
   * a gather of one duplicate group.
   */
  function previewMove(move: {
    dictionaries: EditDictionaries;
    moved: readonly EntryRef[];
    targetId: string;
    resolutions: Record<string, GatherResolution> | null;
    keepOn: boolean;
  }): {
    plan: PlanResult | null;
    problem: string | null;
    canCommit: boolean;
    impact: CommitImpact;
  } {
    const { dictionaries, moved, targetId, resolutions, keepOn } = move;
    const plan =
      resolutions && moved.length > 0
        ? planGather(dictionaries, moved, targetId, resolutions)
        : null;
    return {
      plan,
      problem: plan && isInvalidPlan(plan) ? plan.invalid : null,
      canCommit: plan !== null && !isInvalidPlan(plan) && plan.changes.length > 0,
      impact: impactOf(movesOf(moved, targetId), targetId, keepOn),
    };
  }

  /** The "keep them" tick of `impact`, applied once its commit has landed. */
  async function applyKeep(impact: CommitImpact): Promise<KeepOutcome | null> {
    const keep = impact.keep;
    const keepReading = deps.keepReading;
    if (!keep?.on || !keepReading) return null;
    const { fingerprints } = keep;
    try {
      await keepReading(keep.dictionaryId, fingerprints);
      return { dictionaryId: keep.dictionaryId, books: fingerprints.length, error: null };
    } catch (error) {
      logger.error('Could not keep books reading a dictionary:', error);
      return {
        dictionaryId: keep.dictionaryId,
        books: fingerprints.length,
        error: extractErrorMessage(error),
      };
    }
  }

  /**
   * The commit both moves end in, a consolidation being a gather of one duplicate group
   * (GLOSSARY.md "Consolidation"): the history effects (the caller's own, plus the undo note of
   * "keep them"), the commit, then on `ok` only the caller's sync cleanup, the recent move
   * target, the tick and the mark, in that order. A thrown commit is
   * rethrown; the caller's `finally` clears its busy flag.
   */
  async function commitMove(move: MoveCommit): Promise<MoveOutcome> {
    // Set once the tick is applied, read by the undo note: undo takes back the entries only.
    let kept: KeepOutcome | null = null;
    const notify = deps.notify;
    const { extra, undoneNote, verb } = move;
    const effects: HistoryEffects | undefined =
      !extra && !undoneNote && !move.impact.keep?.on
        ? undefined
        : {
            undone: () => {
              extra?.undone();
              const note = keptNote(kept);
              const message = undoneNote
                ? undoneNote(note)
                : note
                  ? `${verb} undone: ${note}`
                  : null;
              if (message) notify?.(message);
            },
            redone: () => extra?.redone(),
          };
    const plan = move.plan;
    const left = move.left ?? 0;
    const result = await move.commit(() => plan, effects);
    if (result.status !== 'ok') return { result, keep: null, left, mark: null };
    move.onLanded?.();
    rememberMoveTarget(move.targetId);
    kept = await applyKeep(move.impact);
    const mark = (await move.mark?.()) ?? null;
    return { result, keep: kept, left, mark };
  }

  function freshCard(key: string): CardState {
    return { key, excluded: new Set(), survivorId: null, targetId: null, edits: {}, keep: true };
  }

  function deriveCard(group: DuplicateGroup | null): WorklistCard | null {
    cardPlan = null;
    if (!group || !isOpen || !groupsFrom) return null;
    if (cardState?.key !== group.key) cardState = null;
    const state = cardState ?? freshCard(group.key);
    // Planned against the dictionaries the card shows, so a commit queued behind an edit to one
    // of its copies is refused rather than overwriting that edit.
    const dictionaries = groupsFrom.dictionaries as EditDictionaries;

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

    const preview = previewMove({
      dictionaries,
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
    cardPlan = preview.plan;

    return {
      copies: cardCopies,
      survivorId: survivor?.dictionaryId ?? null,
      targetId,
      suggestedTargetId,
      targets: groupsFrom.dictionaryIds,
      fields,
      differs,
      problem: preview.problem,
      impact: preview.impact,
      canConsolidate: preview.canCommit && !consolidating && deps.commit !== undefined,
      consolidating,
    };
  }

  /** Applies `change` to the open conflict's card. */
  function updateConflict(change: (state: ConflictState, card: GatherCard) => ConflictState): void {
    const card = snapshot.basket.gather?.card;
    if (!card) return;
    const states = conflictStates[family];
    states.set(card.source, change(states.get(card.source) ?? FRESH_CONFLICT, card));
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
    const filters = basketFilters[family];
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
   * Carries renamed dictionaries' new ids into everything here that names one: both baskets,
   * their targets, chips and conflict decisions, and the Worklist card. Publishes nothing: the
   * store's own publish follows. Runs while the workspace is closed too, since its baskets last
   * for the session.
   */
  function applyRenames(renames: readonly DictionaryRename[]): void {
    const renamed = (id: string): string => renamedId(id, renames);
    for (const of of MOVE_FAMILIES) {
      const refs = [...baskets[of].values()];
      baskets[of].clear();
      for (const ref of refs) {
        const next = { ...ref, dictionaryId: renamed(ref.dictionaryId) };
        baskets[of].set(entryRefKey(next), next);
      }
      const target = basketTargets[of];
      if (target !== null) basketTargets[of] = renamed(target);
      basketFilters[of] = {
        ...basketFilters[of],
        dictionaries: new Set([...basketFilters[of].dictionaries].map(renamed)),
      };
      for (const [source, state] of conflictStates[of]) {
        conflictStates[of].set(source, {
          ...choiceAfterRename(state, renames),
          decidedOver: state.decidedOver && copySetAfterRename(state.decidedOver, renames),
        });
      }
    }
    if (cardState) {
      const { targetId } = cardState;
      cardState = {
        ...choiceAfterRename(cardState, renames),
        targetId: targetId === null ? null : renamed(targetId),
      };
    }
  }

  function basketEntries(of: MoveFamily): BasketEntry[] {
    const { dictionaries } = deps.dictionaries.getSnapshot();
    const entries: BasketEntry[] = [];
    for (const ref of baskets[of].values()) {
      const value = dictionaries[ref.dictionaryId]?.[ref.key];
      if (value !== undefined) entries.push({ ref, fields: entryFields(value) });
    }
    return entries;
  }

  /** The current family's target as the store holds it, or `null`. A pending target holds
   * nothing until Gather creates it. */
  function currentTarget(): { id: string; entries: Dictionaries[string]; pending: boolean } | null {
    const id = basketTargets[family];
    if (id === null) return null;
    const entries = deps.dictionaries.getSnapshot().dictionaries[id];
    if (entries) return { id, entries, pending: false };
    return pendingCreates[family] !== null ? { id, entries: {}, pending: true } : null;
  }

  function setTarget(id: string, pendingCreate: string | null): void {
    choosingTarget = false;
    pendingCreates[family] = pendingCreate;
    if (basketTargets[family] !== id) {
      basketTargets[family] = id;
      keepGather[family] = true;
      // A new target hides what it already holds: those sources are merges into it, which
      // the user opts back into by turning the filter off. Picking the same target again
      // leaves the filter as the user set it.
      notInTarget[family] = true;
      restartResultCursor();
      conflictStates[family].clear();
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
    const properNounsId = pendingCreates[of];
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
    if (pendingCreates[of] === properNounsId) pendingCreates[of] = null;
    return null;
  }

  /** The entries a plan moves, as one comparable key. */
  function movedKeys(moved: readonly EntryRef[]): string {
    return moved.map(entryRefKey).sort().join('\n');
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

  /**
   * The target's end state, and the plan it comes to. Planned against the dictionaries the
   * view is built from, never the commit turn's `dicts`, so a Gather queued behind an edit to
   * one of its entries is refused rather than overwriting that edit.
   */
  function deriveGather(
    entries: readonly BasketEntry[],
    results: readonly SearchGroup[]
  ): GatherView | null {
    gatherPlan = null;
    gatherMoved = [];
    const target = currentTarget();
    if (!target) return null;
    const targetId = target.id;
    const pending = target.pending;
    const states = conflictStates[family];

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

    const { dictionaries } = deps.dictionaries.getSnapshot();
    // A pending target is planned as the empty dictionary Gather will create; that plan is
    // only shown, never committed (Gather plans again once the store holds the dictionary).
    const planned = pending ? { ...dictionaries, [targetId]: {} } : dictionaries;
    // An open conflict has no resolution yet: the impact shows, the plan waits.
    const preview = previewMove({
      dictionaries: planned as EditDictionaries,
      moved,
      targetId,
      resolutions: open === 0 ? resolutions : null,
      keepOn: keepGather[family],
    });
    gatherPlan = preview.plan;
    gatherMoved = preview.plan ? moved : [];
    return {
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
        preview.canCommit &&
        !gathering &&
        deps.commit !== undefined &&
        (!pending || deps.createDictionary !== undefined),
      gathering,
    };
  }

  /** The moves of `moved` into `targetId`, per source (a basket's, or a card's ticked copies): every dictionary of the family holding
   * it before, and after, the ones not moved from plus the target. */
  function movesOf(moved: readonly EntryRef[], targetId: string): MovedSource[] {
    if (moved.length === 0) return [];
    const { bySource } = currentFamilyIndex();
    const movedFrom = new Map<string, Set<string>>();
    for (const ref of moved) {
      const from = movedFrom.get(ref.key);
      if (from) from.add(ref.dictionaryId);
      else movedFrom.set(ref.key, new Set([ref.dictionaryId]));
    }
    return [...movedFrom].map(([key, from]) => {
      const holders = (bySource.get(key) ?? []).map((copy) => copy.dictionaryId);
      return {
        key,
        before: holders,
        after: [...holders.filter((id) => !from.has(id) && id !== targetId), targetId],
      };
    });
  }

  function deriveBasket(): { basket: BasketSnapshot; counts: Record<MoveFamily, number> } {
    const search = currentSearch();
    const searchedGroups = search?.groups ?? [];
    const target = currentTarget();
    const results =
      target && notInTarget[family]
        ? searchedGroups.filter((group) => target.entries[group.source] === undefined)
        : searchedGroups;
    let cursor = -1;
    if (results.length > 0) {
      const kept = resultKey === null ? -1 : results.findIndex((group) => group.key === resultKey);
      cursor = kept !== -1 ? kept : Math.min(Math.max(resultIndex, 0), results.length - 1);
    }
    resultIndex = Math.max(cursor, 0);
    resultKey = cursor === -1 ? null : results[cursor].key;
    const entries = basketEntries(family);
    // A copy, so a snapshot's flags stay what was published with it.
    const added: ReadonlySet<string> = new Set(baskets[family].keys());
    const targetId = basketTargets[family];
    const flagsOf = (group: SearchGroup): ResultFlags =>
      resultFlags(group, added, targetId, target?.entries);
    const other: MoveFamily = family === 'lexical' ? 'patterns' : 'lexical';
    const counts = {
      [family]: entries.length,
      [other]: basketEntries(other).length,
    } as Record<MoveFamily, number>;
    return {
      basket: {
        query: searchQuery,
        filters: basketFilters[family],
        results,
        dictionaryCounts: search?.dictionaryCounts ?? new Map(),
        cursor,
        current: cursor === -1 ? null : results[cursor],
        entries,
        targetId: basketTargets[family],
        choosingTarget,
        targets: currentFamilyIndex().dictionaryIds,
        notInTarget: notInTarget[family],
        filtering: notInTarget[family] || isFiltering(basketFilters[family]),
        flagsOf,
        gather: deriveGather(entries, searchedGroups),
      },
      counts,
    };
  }

  function derive(): WorkspaceSnapshot {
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
    let cursor = -1;
    if (queue.length > 0) {
      const kept = cursorKey === null ? -1 : queue.findIndex((group) => group.key === cursorKey);
      cursor = kept !== -1 ? kept : Math.min(Math.max(cursorIndex, 0), queue.length - 1);
    }
    cursorIndex = Math.max(cursor, 0);
    cursorKey = cursor === -1 ? null : queue[cursor].key;
    const current = cursor === -1 ? null : queue[cursor];
    const { basket, counts: basketCounts } = deriveBasket();
    return {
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
    openSource = null;
    choosingTarget = false;
    restartCursor();
    restartResultCursor();
    publish();
  }

  function restartResultCursor(): void {
    resultKey = null;
    resultIndex = 0;
  }

  function moveResultTo(index: number): void {
    const { results } = snapshot.basket;
    if (results.length === 0) return;
    const clamped = Math.min(Math.max(index, 0), results.length - 1);
    resultIndex = clamped;
    resultKey = results[clamped].key;
    publish();
  }

  /** Adds `refs` to the current family's basket, in order, keeping those already there. A
   * copy living in the target is never added: it would be gathered onto itself. */
  function addToBasket(refs: readonly EntryRef[]): void {
    const basket = baskets[family];
    const targetId = basketTargets[family];
    let added = false;
    for (const ref of refs) {
      const key = entryRefKey(ref);
      if (basket.has(key) || ref.dictionaryId === targetId) continue;
      basket.set(key, ref);
      added = true;
    }
    if (added) publish();
  }

  function refsOf(group: SearchGroup): EntryRef[] {
    return group.copies.map((copy) => ({ dictionaryId: copy.dictionaryId, key: group.source }));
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
      basketFilters[family] = { ...basketFilters[family], ...patch };
      restartResultCursor();
      publish();
    },

    clearBasketFilters() {
      if (!notInTarget[family] && !isFiltering(basketFilters[family])) return;
      basketFilters[family] = NO_BASKET_FILTERS;
      notInTarget[family] = false;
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
      const targetId = basketTargets[family];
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
      if (baskets[family].delete(entryRefKey(ref))) publish();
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
      if (notInTarget[family] === on) return;
      notInTarget[family] = on;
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
      const commit = deps.commit;
      if (!view?.canGather || !gatherPlan || isInvalidPlan(gatherPlan) || !commit) return null;
      const of = family;
      const targetId = view.targetId;
      const confirmed = movedKeys(gatherMoved);
      gathering = true;
      publish();
      try {
        let created = false;
        if (view.pending) {
          // The dictionary first; the move commits only once the store lists and loads it,
          // planned again (by `publish`) against the store that holds it. Nothing stops the
          // user while the create runs, so the new plan must move what Gather was pressed on.
          const failure = await createPending(of, targetId);
          if (failure) return notMoved(failure);
          publish();
          if (
            family !== of ||
            basketTargets[of] !== targetId ||
            movedKeys(gatherMoved) !== confirmed
          ) {
            return notMoved(
              `The basket changed while ${getDictionaryLabel(targetId)} was created; nothing was moved. It exists now: check the basket and Gather again`
            );
          }
          created = true;
        }
        const plan = gatherPlan;
        const moved = gatherMoved;
        const impact = snapshot.basket.gather?.impact ?? view.impact;
        if (!plan || isInvalidPlan(plan)) {
          return notMoved(plan?.invalid ?? 'The basket changed; nothing was moved');
        }
        return await commitMove({
          commit,
          plan,
          impact,
          targetId,
          verb: 'Gather',
          // Undo takes back the entries only: a dictionary created stays, and so does every
          // book's set the tick added the target to.
          undoneNote: created
            ? (note) => (note ? `${createdNote(targetId)}. ${note}` : createdNote(targetId))
            : undefined,
          onLanded: () => {
            for (const ref of moved) baskets[of].delete(entryRefKey(ref));
            conflictStates[of].clear();
            if (of === family) openSource = null;
          },
        });
      } finally {
        gathering = false;
        publish();
      }
    },

    setGatherKeepReading(on) {
      if (keepGather[family] === on) return;
      keepGather[family] = on;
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
      if (after !== -1) {
        cursorIndex = after;
        cursorKey = queue[after].key;
      }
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

    gloss(source) {
      return glossCache(source, deps.dictionaries.getSnapshot().dictionaries.characters);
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
      const plan = cardPlan;
      const commit = deps.commit;
      if (!card?.canConsolidate || !group || !plan || isInvalidPlan(plan) || !commit) return null;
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
        const outcome = await commitMove({
          commit,
          plan,
          impact: card.impact,
          targetId: card.targetId,
          verb: 'Consolidation',
          extra: markEffects,
          left,
          mark: async () => {
            if (!mark || !marks) return null;
            try {
              await marks.mark(mark);
              return { error: null };
            } catch (error) {
              return { error: extractErrorMessage(error) };
            }
          },
        });
        // A partly consolidated group leaves the queue once marked; unmarked, it stays, and its
        // card starts over.
        if (outcome.result.status === 'ok' && cardState?.key === group.key) cardState = null;
        return outcome;
      } finally {
        consolidating = false;
        publish();
      }
    },
  };
}
