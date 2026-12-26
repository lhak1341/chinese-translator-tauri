import type { BookBinding, BookDictionarySet, BookRecord } from '../types/ReaderTypes';
import type { DictionaryCreateResult } from '../types/ElectronTypes';
import type { EngineInitOutcome } from './EngineContext';
import {
  appConfigFile,
  loadAppConfig,
  subscribeAppConfig,
  transformAppConfig,
  type AppConfig,
} from '../utils/appConfig';
import { bindingAfterRename, type CarryResult } from '../utils/dictionary/DictionaryIdCarry';
import { extractErrorMessage } from '../utils/errorHelpers';
import { logger } from '../utils/logger';
import {
  isFictionProperNounsId,
  otherPairedTierId,
  tierOf,
  type DictionaryRename,
} from '../utils/dictionary/DictionaryIdClassifier';
import {
  activeListChange,
  bindingConfigChange,
  DEFAULT_DICTIONARY_SET,
  dictionaryInUse,
  dictionarySetFromConfig,
  existingDictionarySet,
  quickAddViewForBinding,
  sameDictionarySet,
  type BindingConfigChange,
} from '../utils/reader/records/BindingActivation';
import { toFictionDictionaryId } from '../utils/reader/FictionDictionarySuggestion';
import { loadQuickAddConfig, type QuickAddView } from '../utils/dictionary/QuickAddTarget';

/** What renaming a dictionary did. `filesMoved` with `success: false` means a fiction pair
 * was renamed but the book records could not be updated to match. */
/**
 * What creating a dictionary came to: the command's result, plus `warning` when the files exist
 * but activating the dictionary failed. Only the store sets it; Rust never sends one.
 */
export type DictionaryCreateOutcome = DictionaryCreateResult & { warning?: string };

/** What a config write did to the engine's list: whether it changed, and the list it left. */
interface ActiveListWrite {
  activeChanged: boolean;
  activeProperNouns: string[];
}

/** A `transformAppConfig` step writing `value`, reporting the list it writes. */
function activeListWrite(
  value: AppConfig,
  activeChanged: boolean
): { value: AppConfig; result: ActiveListWrite } {
  return { value, result: { activeChanged, activeProperNouns: value.engine.activeProperNouns } };
}

export interface DictionaryRenameResult {
  success: boolean;
  error?: string;
  filesMoved: boolean;
}

/** What moving a dictionary between the fiction and generic tiers did. `newId` is the
 * dictionary's id after the move; `null` when the id has no other tier. */
export interface TierMoveResult extends DictionaryRenameResult {
  newId: string | null;
}

/** The book the reader currently has open, as far as binding is concerned. */
export interface OpenBookIdentity {
  fingerprint: string;
  fileName: string;
  title: string;
}

/** What a book's record says it reads with (GLOSSARY.md "Dictionary Binding", "Book dictionary
 * set"); `null` for one the reader never gave. */
export type BookAnswers = Pick<BookRecord, 'binding' | 'dictionarySet'>;

/** A book's answers ready to apply: what is gone from disk left out of the set, and named when
 * it is the bound dictionary. */
interface AnswersNow {
  binding: BookBinding | null;
  missingFictionDictionary: string | null;
  dictionarySet: BookDictionarySet;
}

/** Replaced, never mutated, on every change. */
export interface BookBindingSnapshot {
  openBook: OpenBookIdentity | null;
  /** The open book's recorded answer. `null` means never answered, which is what puts the
   * offer on screen. See `BookBinding`. */
  binding: BookBinding | null;
  /** The dictionary the open book's record names but that no longer exists on disk. */
  missingFictionDictionary: string | null;
  isApplying: boolean;
  /** The last operation's failure, for the dialog. */
  error: string | null;
  /** Set only when *applying* an answer failed — the config write or the engine rebuild. */
  applyError: string | null;
}

/**
 * The dictionary in use for the open book; `null` when it is bound to none, unanswered, bound to
 * one that no longer exists, or no book is open. What anything filing or reading "this book's
 * names" should select — not `binding`, which is the recorded answer.
 */
export const selectBoundFictionDictionary = (snapshot: BookBindingSnapshot): string | null =>
  dictionaryInUse(snapshot.binding, snapshot.missingFictionDictionary);

/** True once the Reader has a book open. While it is, the open book owns the fiction slice of
 * `activeProperNouns` and the Configuration tab only reflects it. */
export const selectIsBookOpen = (snapshot: BookBindingSnapshot): boolean =>
  snapshot.openBook !== null;

/** Everything the store reaches outside itself except config, which it reads and writes
 * through `appConfig` (tests fake its IPC with `installFakeConfigDisk`). */
export interface BookBindingDeps {
  /** Every proper-nouns dictionary id on disk. Read only to check that a bound dictionary
   * still exists; the list the rest of the app shows is the Dictionary Store's. */
  listDictionaryIds: () => Promise<string[]>;
  /** The book's answers as its record holds them now, the record writes of every operation that
   * ran on the queue before this call included; `null` when it has no record. May reject. */
  readBookAnswers: (fingerprint: string) => Promise<BookAnswers | null>;
  setBookBinding: (fingerprint: string, binding: BookBinding) => Promise<void>;
  setBookDictionarySet: (fingerprint: string, dictionarySet: BookDictionarySet) => Promise<void>;
  /** Carries a dictionary's new id (a rename or a tier move) into every saved file that names it,
   * reporting each one (`DictionaryIdCarry.ts`). Never rejects. */
  carryDictionaryId: (oldId: string, newId: string) => Promise<CarryResult>;
  /** Adds a dictionary to the dictionary sets of the books named (`addToDictionarySets`). */
  addToDictionarySets: (dictionaryId: string, fingerprints: readonly string[]) => Promise<void>;
  /** Create a proper-nouns dictionary (the pair, for fiction) and load every half. Creates
   * files only; activating it is the caller's (`bind` does for `createAndBind`). */
  createDictionaryFiles: (dictionaryId: string) => Promise<DictionaryCreateResult>;
  /** The Dictionary Store's `rename`: a dictionary's files, a pair's two halves together, and
   * memory with them. */
  renameDictionary: (oldId: string, newId: string) => Promise<{ success: boolean; error?: string }>;
  /** The engine's `reinitializeEngine`: never rejects, reports a failed build as `ok: false`. */
  reinitializeEngine: (
    rawDictionaries: Record<string, unknown>,
    options: { forceConfigReload?: boolean; activeProperNouns?: string[] }
  ) => Promise<EngineInitOutcome>;
  /** The Dictionary Store's current map. */
  getDictionaries: () => Record<string, unknown>;
  /** The Dictionary Store's `onRename`: its listeners run in the turn that drops the old ids,
   * before any subscriber hears of it. The open book's binding follows it from `attach`. */
  onRename: (listener: (renames: readonly DictionaryRename[]) => void) => () => void;
}

export interface BookBindingStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => BookBindingSnapshot;
  /** From now on the open book's binding follows a rename of its dictionary in the Dictionary
   * Store's turn (GLOSSARY.md "Dictionary id holder"). Idempotent, so a remount may call it again. */
  attach: () => void;
  /** Stops following renames; `attach` resumes. */
  detach: () => void;
  /** Applies the book's answers: its binding (none yet: no fiction dictionary) and its
   * dictionary set (none yet: `properNouns` only). The ones given show at once; the apply
   * reads the record again at its turn. From then on, until the book closes, every
   * change to the active non-fiction dictionaries or the default is saved into the book.
   * Resolves once the apply has run, engine rebuild included, or was skipped because the book
   * was left before it began. Never rejects: a failure lands in `error`/`applyError`. Only the fresh open waits for it (`BookOpening`). */
  announceOpenBook: (
    book: OpenBookIdentity,
    binding: BookBinding | null,
    dictionarySet: BookDictionarySet | null
  ) => Promise<void>;
  /** The book gives up authority over the fiction slice and stops saving its dictionary set.
   * Writes no config, rebuilds nothing. */
  announceClosedBook: () => void;
  /** Persist and apply an answer for the book open at the call. Resolves `true` once both
   * landed; on failure the reason is in `error` and it resolves `false`. `false` also for no
   * book open, and when the reader left the book meanwhile: the answer is then saved into its
   * record and nothing else changes (a failure is only logged). */
  bind: (fictionDictionary: string | null) => Promise<boolean>;
  /** Create a fiction pair from a reader-typed name, then bind to it. Same result as `bind`. */
  createAndBind: (rawName: string) => Promise<boolean>;
  /** Create a proper-nouns dictionary (the pair, for fiction), load it and activate it,
   * binding nothing. With a book open the fiction slice stays the book's: an unbound fiction
   * dictionary is created but not activated. `warning` when it exists but could not be
   * activated. `activate: false` writes no config at all: the workspace's gather target is
   * created inactive (#70). */
  createDictionary: (
    dictionaryId: string,
    options?: { activate?: boolean }
  ) => Promise<DictionaryCreateOutcome>;
  /** Rename a dictionary. A fiction pair's new name is also carried into every book bound to it. */
  renameDictionary: (oldId: string, newId: string) => Promise<DictionaryRenameResult>;
  moveDictionaryTier: (dictionaryId: string) => Promise<TierMoveResult>;
  /**
   * "Keep them" after a move (GLOSSARY.md "Reach"): the books `fingerprints` names read
   * `dictionaryId` from now on. The open book, while its set is saving, through config: the
   * dictionary is activated and the engine rebuilt, and the set saves itself. Every other book
   * through its record, as a promote does. With no book open config is left alone. Refuses a
   * fiction dictionary, which only a binding may name. Rejects when a write failed.
   */
  keepReading: (dictionaryId: string, fingerprints: readonly string[]) => Promise<void>;
  /** The quick-add view every Add decides over. With a book open: config as its binding
   * implies it. With none: config as loaded. Reads the binding at call time. */
  loadQuickAddView: () => Promise<QuickAddView | null>;
}

/** `config` with a binding's change written in; `config` itself when nothing changed, which
 * a transform reads as "save nothing". */
function withBindingConfig(config: AppConfig, change: BindingConfigChange): AppConfig {
  if (!change.changed) return config;
  return {
    ...config,
    engine: { ...config.engine, activeProperNouns: change.activeProperNouns },
    ui: { ...config.ui, defaultQuickAddDictionary: change.defaultQuickAddDictionary },
  };
}

function bindingConfigFields(config: AppConfig) {
  return {
    activeProperNouns: config.engine.activeProperNouns,
    defaultQuickAddDictionary: config.ui.defaultQuickAddDictionary,
  };
}

/**
 * The open book's dictionary binding for the whole app (GLOSSARY.md "Dictionary Binding").
 *
 * It is not a Reader-local preference: while a book is open it is **authoritative for the
 * fiction slice of `activeProperNouns`**, which the Configuration tab renders and the
 * engine initializes from. A plain module for the same reason `DictionaryStore` is: its
 * correctness is ordering across async work — one queue for every operation, state that
 * several exits clear — and in a component that ordering is reachable only through a mounted
 * provider and timers. `BookBindingProvider` is the adapter over `useSyncExternalStore`.
 *
 * Applying a binding is the same operation as Engine Reinitialization, triggered
 * differently: write the active dictionaries, then rebuild. Nothing inside the engine
 * survives that, which is fine — every piece of Reader state that matters (scroll anchor,
 * position, outline) lives outside it by construction.
 */
export function createBookBindingStore(deps: BookBindingDeps): BookBindingStore {
  let snapshot: BookBindingSnapshot = {
    openBook: null,
    binding: null,
    missingFictionDictionary: null,
    isApplying: false,
    error: null,
    applyError: null,
  };
  const listeners = new Set<() => void>();

  /**
   * The open book's dictionary set as applied: the record's (or `DEFAULT_DICTIONARY_SET`)
   * without the dictionaries that no longer exist. Kept out of the snapshot: nothing renders it.
   */
  let openSet: BookDictionarySet = DEFAULT_DICTIONARY_SET;

  function set(patch: Partial<BookBindingSnapshot>): void {
    const keys = Object.keys(patch) as (keyof BookBindingSnapshot)[];
    if (keys.every((key) => Object.is(snapshot[key], patch[key]))) return;
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  }

  /**
   * Publishes what an operation did for `opening`, or drops it when the reader has left that
   * opening. Returns whether it landed. Every late result goes through here, so none of them
   * can show on another book, on the shelf, or on a later opening of the same book, whose own
   * apply is queued behind it and reads what it left in the record.
   */
  function setForOpening(
    opening: OpenBookIdentity,
    patch: Partial<Omit<BookBindingSnapshot, 'openBook'>>
  ): boolean {
    if (snapshot.openBook !== opening) return false;
    set(patch);
    return true;
  }

  /**
   * Rebuilds the engine after a config write, with the `activeProperNouns` that write just
   * stored. Handed over rather than read back with `forceConfigReload`: the reload re-read
   * `config.json` from disk in the open's frames for a list this store already holds (#128).
   * The map is read now, not captured earlier: a pair just loaded or renamed is in it before
   * React re-renders. With none in memory (a full reload failed, ADR-053) it refuses: the build
   * would succeed over nothing and report ready. The config is written, so the next good reload
   * builds with this list. Rejects when the build failed, which is how `applyError` and a tier
   * move's failure learn.
   */
  async function rebuildEngine(activeProperNouns: string[]): Promise<void> {
    const dictionaries = deps.getDictionaries();
    if (Object.keys(dictionaries).length === 0) {
      throw new Error('No dictionary is loaded. Use Reload Dictionary.');
    }
    const outcome = await deps.reinitializeEngine(dictionaries, { activeProperNouns });
    if (!outcome.ok) throw new Error(outcome.error);
  }

  // Serializes every operation. Opening a book and answering the dialog both do a
  // read-modify-write of `activeProperNouns` followed by an engine rebuild; overlapping them
  // would rebuild against a half-written config. Creating, renaming and moving a dictionary
  // pair rewrite the same config key on the Rust side, so they take the same queue — fiction
  // or not (ADR-062).
  let queue: Promise<unknown> = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = queue.then(fn, fn);
    queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  /** Whether a bound dictionary is still on disk. A failed listing trusts the record: it
   * says nothing about the dictionary, and blocking the apply on it would leave the previous
   * book's fiction dictionary active. */
  async function existingDictionaries(): Promise<(dictionaryId: string) => boolean> {
    try {
      const ids = new Set(await deps.listDictionaryIds());
      // The root dictionary is always loaded; a listing without it says nothing about it.
      return (dictionaryId) => dictionaryId === 'properNouns' || ids.has(dictionaryId);
    } catch (cause) {
      logger.warn(
        'Could not list dictionaries to check a binding; applying it as recorded:',
        cause
      );
      return () => true;
    }
  }

  /**
   * The open book's answers as they are now, for an operation about to apply them. Every apply
   * takes them from here, at its turn on the queue.
   *
   * While the set is being saved from config, the copy in memory: the record can be a write
   * behind it. Otherwise (an open, or an answer given after a failed apply) the record: an
   * operation since the copy was made (an answer from an earlier opening, a rename, a tier move,
   * "keep them") may have rewritten it, and applying the older set would also save it back over
   * that write. The copy in memory stands when the record cannot be read or is not there.
   *
   * A dictionary in the set that no longer exists is skipped without a word: the record keeps
   * it, and the set the book saves next no longer will. A missing bound one is named.
   */
  async function answersNow(opening: OpenBookIdentity): Promise<AnswersNow> {
    if (unsubscribeConfig !== null) {
      const { binding, missingFictionDictionary } = snapshot;
      return { binding, missingFictionDictionary, dictionarySet: openSet };
    }
    // Taken before the first wait: after it, memory may be another book's.
    let answers: BookAnswers = { binding: snapshot.binding, dictionarySet: openSet };
    try {
      const recorded = await deps.readBookAnswers(opening.fingerprint);
      if (recorded) answers = recorded;
      else logger.warn('No record for the open book; applying the answers in memory');
    } catch (cause) {
      logger.warn("Could not read the book's record; applying the answers in memory:", cause);
    }
    // Checked against disk rather than the Dictionary Store's list, which may not have loaded
    // yet on the first open after launch.
    const exists = await existingDictionaries();
    const bound = answers.binding?.fictionDictionary ?? null;
    return {
      binding: answers.binding,
      missingFictionDictionary: bound === null || exists(bound) ? null : bound,
      dictionarySet: existingDictionarySet(answers.dictionarySet ?? DEFAULT_DICTIONARY_SET, exists),
    };
  }

  /**
   * Saves the open book's dictionary set whenever config's changes it (GLOSSARY.md "Book
   * dictionary set"): a Configuration toggle, a preset, a new or renamed dictionary, a tier
   * move, a Rust-side config write — every writer, without each one having to remember the
   * book. Written as it changes rather than on close, so quitting with the book open (no Back
   * runs) or a crash loses nothing. Best-effort: a failed save is logged and the book reads on;
   * the next change tries again.
   */
  function saveSetOnChange(): void {
    const book = snapshot.openBook;
    if (!book) return;
    const state = appConfigFile.state();
    if (state.status !== 'loaded') return;
    const next = dictionarySetFromConfig(bindingConfigFields(state.value), openSet);
    if (sameDictionarySet(next, openSet)) return;
    openSet = next;
    void (async () => {
      try {
        await deps.setBookDictionarySet(book.fingerprint, next);
      } catch (cause) {
        logger.error("Failed to save the book's dictionaries:", cause);
      }
    })();
  }

  /**
   * Subscribed from the moment the open book's answers are applied to config until it closes
   * or another book is announced. Only then does config's non-fiction slice hold this book's
   * set, so only then is a change to it the reader's change to this book — before, or after a
   * failed apply, it may still hold the previous book's, which must never be saved into this
   * one. A store with no book open listens to nothing.
   */
  let unsubscribeConfig: (() => void) | null = null;
  function startSavingSet(): void {
    unsubscribeConfig ??= subscribeAppConfig(saveSetOnChange);
  }
  function stopSavingSet(): void {
    unsubscribeConfig?.();
    unsubscribeConfig = null;
  }

  /**
   * Adds `dictionaryId` to the active list, decided against the config as it is at its turn;
   * only the list changes (a quick-add default the reader set is not this operation's to move).
   * With a book open the fiction slice is its binding's, so an unbound fiction dictionary does
   * not join the list. Whether the list changed, and the list written.
   */
  async function activateInConfig(dictionaryId: string): Promise<ActiveListWrite> {
    return transformAppConfig((config) => {
      const { activeProperNouns, changed } = activeListChange(config.engine.activeProperNouns, {
        activate: dictionaryId,
        binding: snapshot.openBook
          ? { bound: dictionaryInUse(snapshot.binding, snapshot.missingFictionDictionary) }
          : undefined,
      });
      return activeListWrite(
        changed ? { ...config, engine: { ...config.engine, activeProperNouns } } : config,
        changed
      );
    });
  }

  /** The open book's binding, moved with a rename of its dictionary (`attach`). */
  function followRenames(renames: readonly DictionaryRename[]): void {
    const binding = bindingAfterRename(snapshot.binding, renames);
    if (binding !== snapshot.binding) set({ binding });
  }
  let stopFollowingRenames: (() => void) | null = null;

  /** The opening whose binding names `dictionaryId`, read before a rename moves it. */
  function openingBoundTo(dictionaryId: string): OpenBookIdentity | null {
    return snapshot.binding?.fictionDictionary === dictionaryId ? snapshot.openBook : null;
  }

  /**
   * Carries a renamed or moved dictionary's new id into the saved files. Returns the failures,
   * for the message. The open book's binding already followed the rename in memory
   * (`followRenames`); only the book records can undo that. Left naming the old id, the record
   * names a dictionary that no longer exists, which is what "missing" means, so `boundOpening`
   * (the opening bound to `oldId` when the rename began) shows that again, unless the reader has
   * left it. A mark or a preset that could not be rewritten says nothing about the book.
   */
  async function carryNewId(
    oldId: string,
    newId: string,
    boundOpening: OpenBookIdentity | null
  ): Promise<string[]> {
    const carried = await deps.carryDictionaryId(oldId, newId);
    if (carried.bookRecords !== null && boundOpening) {
      setForOpening(boundOpening, {
        binding: { fictionDictionary: oldId },
        missingFictionDictionary: oldId,
      });
    }
    return Object.values(carried).filter((failure) => failure !== null);
  }

  /**
   * Write the config a binding implies and, when the engine's dictionary set actually
   * changed, rebuild.
   *
   * Both early returns matter. Reopening the book already open recomputes the same list,
   * and a rebuild there would throw away every cached translation on screen for no change at
   * all. A quick-add default that moved on its own is a config write with no engine
   * consequence — the engine never reads that key.
   */
  async function writeAnswer(
    bound: string | null,
    dictionarySet: BookDictionarySet
  ): Promise<void> {
    // Decided against the config as it is when the write's turn comes, not as it was when
    // the open began. The book's set replaces the whole non-fiction slice, so a toggle saved
    // in between is overwritten: it was made for no book (or the last one).
    const written = await transformAppConfig((config) => {
      const change = bindingConfigChange(bindingConfigFields(config), {
        binding: { bound, dictionarySet },
      });
      return activeListWrite(withBindingConfig(config, change), change.activeChanged);
    });
    if (!written.activeChanged) return;
    await rebuildEngine(written.activeProperNouns);
  }

  /** `writeAnswer`, recording whether the dictionaries actually switched — see
   * `applyError`. Rethrows, so each caller still reports the failure its own way. */
  async function applyAnswer(
    bound: string | null,
    dictionarySet: BookDictionarySet,
    opening: OpenBookIdentity
  ): Promise<void> {
    try {
      await writeAnswer(bound, dictionarySet);
      // Config now holds this book's set: from here on a change to it is this book's. Unless
      // the book was closed or another announced meanwhile; that announce applies its own.
      if (setForOpening(opening, { applyError: null })) {
        openSet = dictionarySet;
        startSavingSet();
      }
    } catch (cause) {
      setForOpening(opening, { applyError: extractErrorMessage(cause) });
      throw cause;
    }
  }

  /**
   * The tail every answer shares, in the order that matters: persist first, so a failed
   * write never leaves the engine applying an answer the record doesn't hold; then apply;
   * and only once both landed, clear the error. Returns whether both landed.
   *
   * A book left meanwhile keeps the answer in its record, for its next apply to read.
   */
  async function persistAndApply(
    opening: OpenBookIdentity,
    fictionDictionary: string | null
  ): Promise<boolean> {
    const next: BookBinding = { fictionDictionary };
    await deps.setBookBinding(opening.fingerprint, next);
    if (!setForOpening(opening, { binding: next, missingFictionDictionary: null })) return false;
    const { dictionarySet } = await answersNow(opening);
    // Left while they were read: config is the next book's to write.
    if (snapshot.openBook !== opening) return false;
    await applyAnswer(fictionDictionary, dictionarySet, opening);
    return setForOpening(opening, { error: null });
  }

  return {
    attach() {
      if (stopFollowingRenames) return;
      stopFollowingRenames = deps.onRename(followRenames);
    },

    detach() {
      stopFollowingRenames?.();
      stopFollowingRenames = null;
    },

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,

    announceOpenBook: (book, nextBinding, nextSet) => {
      // The previous book's missing dictionary is not this one's; until the existence check
      // below answers, the binding is trusted as recorded. Saving stops until this book's
      // answers are applied: config still holds the previous book's set.
      stopSavingSet();
      openSet = nextSet ?? DEFAULT_DICTIONARY_SET;
      // A copy, so each announce is an opening of its own (`setForOpening`), the same book
      // announced twice included.
      const opening: OpenBookIdentity = { ...book };
      // Busy from the announce on, in the same publish: every publish re-renders the binding's
      // consumers, and a reopen's first ones land in its click frame (#111). The apply is
      // queued from here, so "applying" already holds, behind any operation still ahead of it.
      set({
        openBook: opening,
        binding: nextBinding,
        missingFictionDictionary: null,
        isApplying: true,
        error: null,
        applyError: null,
      });
      return enqueue(async () => {
        // Left before its turn: config and the engine stay as they are for whatever is open
        // now, which applies its own.
        if (!setForOpening(opening, { isApplying: true })) return;
        try {
          const { binding, missingFictionDictionary, dictionarySet } = await answersNow(opening);
          // Left while they were read, with nothing written yet. Past this point the apply runs
          // to its end, so config and the engine never disagree.
          if (snapshot.openBook !== opening) return;
          // An unanswered book applies `null` without persisting one: it reads right now
          // with no fiction dictionary, and the offer stays on screen. Leaving the
          // previous book's fiction dictionary active instead is the silent
          // wrong-dictionary failure the whole feature exists to prevent.
          //
          // A bound dictionary that no longer exists is applied the same way, and named.
          // Kept even if the apply fails: what an answer falls back on without a readable record.
          openSet = dictionarySet;
          setForOpening(opening, { binding, missingFictionDictionary });
          await applyAnswer(
            dictionaryInUse(binding, missingFictionDictionary),
            dictionarySet,
            opening
          );
          setForOpening(opening, { error: null });
        } catch (cause) {
          logger.error('Failed to apply the book binding on open:', cause);
          setForOpening(opening, { error: extractErrorMessage(cause) });
        } finally {
          setForOpening(opening, { isApplying: false });
        }
      });
    },

    announceClosedBook: () => {
      stopSavingSet();
      // All at once: an operation still running for the closed book can no longer publish.
      set({
        openBook: null,
        binding: null,
        missingFictionDictionary: null,
        isApplying: false,
        error: null,
        applyError: null,
      });
    },

    // `bind` and `createAndBind` take the book as the reader answers, not at their turn: by
    // then another may be open.
    bind: (fictionDictionary) => {
      const opening = snapshot.openBook;
      return enqueue(async () => {
        if (!opening) return false;
        setForOpening(opening, { isApplying: true });
        try {
          return await persistAndApply(opening, fictionDictionary);
        } catch (cause) {
          logger.error('Failed to bind dictionaries to the book:', cause);
          setForOpening(opening, { error: extractErrorMessage(cause) });
          return false;
        } finally {
          setForOpening(opening, { isApplying: false });
        }
      });
    },

    createAndBind: (rawName) => {
      const opening = snapshot.openBook;
      return enqueue(async () => {
        if (!opening) return false;
        // A name of only diacritics-stripped-to-nothing (e.g. Chinese characters) trims
        // non-empty but yields no slug — reject it here rather than letting Rust name a
        // file after it.
        const dictionaryId = toFictionDictionaryId(rawName);
        if (!dictionaryId) {
          setForOpening(opening, {
            error: `"${rawName.trim()}" has no letters to name a dictionary after.`,
          });
          return false;
        }
        setForOpening(opening, { isApplying: true });
        try {
          const result = await deps.createDictionaryFiles(dictionaryId);
          if (!result.success) throw new Error(result.error ?? 'Failed to create the dictionary');
          return await persistAndApply(opening, dictionaryId);
        } catch (cause) {
          logger.error('Failed to create and bind a fiction dictionary:', cause);
          setForOpening(opening, { error: extractErrorMessage(cause) });
          return false;
        } finally {
          setForOpening(opening, { isApplying: false });
        }
      });
    },

    createDictionary: (dictionaryId, options) =>
      enqueue(async () => {
        const result = await deps.createDictionaryFiles(dictionaryId);
        if (!result.success || options?.activate === false) return result;
        try {
          // Activating is a config write like a toggle's: decided against the config as it
          // is at its turn, and only the list changes (a quick-add default the reader set is
          // not this operation's to move). With a book open the fiction slice is its
          // binding's, so an unbound fiction dictionary does not join the list.
          await activateInConfig(dictionaryId);
          return result;
        } catch (cause) {
          logger.error('Failed to activate a new dictionary:', cause);
          return {
            ...result,
            warning: `Created ${dictionaryId}, but it was not activated: ${extractErrorMessage(cause)}`,
          };
        }
      }),

    renameDictionary: (oldId, newId) =>
      enqueue(async () => {
        // The tier is part of the typed name, so a rename could otherwise promote a fiction
        // dictionary with its books still bound and no rebuild. Moving tiers is
        // `moveDictionaryTier`'s, which calls `deps.renameDictionary` directly.
        if (tierOf(oldId) !== tierOf(newId)) {
          return {
            success: false,
            error:
              "A rename keeps the dictionary's tier (fiction f_, generic _, custom no prefix). " +
              'To move between fiction and generic, right-click the row.',
            filesMoved: false,
          };
        }
        // Moves both files and brings the in-memory dictionaries along, the binding with them.
        const boundOpening = openingBoundTo(oldId);
        const result = await deps.renameDictionary(oldId, newId);
        if (!result.success) return { success: false, error: result.error, filesMoved: false };

        // Rust has moved both files and rewritten config; the other saved files are ours. A
        // failure there is reported, not rolled back: the files did move, and the open-time
        // existence checks catch every record left naming the old id (a set or preset entry is
        // then skipped). The open book's own set follows config through the save-on-change
        // subscription. No engine rebuild: config already names the new id, and the data is
        // unchanged.
        const failures = await carryNewId(oldId, newId, boundOpening);
        return failures.length > 0
          ? {
              success: false,
              error: `Renamed, but ${failures.join('; ')}`,
              filesMoved: true,
            }
          : { success: true, filesMoved: true };
      }),

    moveDictionaryTier: (dictionaryId) =>
      enqueue(async () => {
        const newId = otherPairedTierId(dictionaryId);
        if (!newId) {
          return {
            success: false,
            error: `"${dictionaryId}" is neither a fiction nor a generic dictionary`,
            filesMoved: false,
            newId: null,
          };
        }
        const promoting = isFictionProperNounsId(dictionaryId);
        const wasActive = (await loadAppConfig()).engine.activeProperNouns.includes(dictionaryId);

        // Rust moves both halves and substitutes the id in config; a name already taken in
        // the target tier is refused there, before anything moves.
        const boundOpening = openingBoundTo(dictionaryId);
        const result = await deps.renameDictionary(dictionaryId, newId);
        if (!result.success)
          return { success: false, error: result.error, filesMoved: false, newId };

        // Every failure below is reported, not rolled back: the files did move. A book binds only
        // to fiction, so the promotion has already answered the open book "none" in memory (a
        // demotion cannot touch its binding, which never names a generic dictionary).
        const failures = await carryNewId(dictionaryId, newId, boundOpening);

        try {
          // Rust's rename has already written config; the transform reads what it left.
          const written = await transformAppConfig((config) => {
            // With a book open the fiction slice is its binding's: a demoted dictionary the
            // book is not bound to leaves the active list rather than join it as a second
            // fiction dictionary.
            const change = bindingConfigChange(bindingConfigFields(config), {
              activate: promoting ? newId : undefined,
              binding: snapshot.openBook
                ? { bound: dictionaryInUse(snapshot.binding, snapshot.missingFictionDictionary) }
                : undefined,
            });
            return activeListWrite(withBindingConfig(config, change), change.activeChanged);
          });
          if (wasActive || written.activeChanged) await rebuildEngine(written.activeProperNouns);
        } catch (cause) {
          logger.error('Failed to apply a dictionary tier move:', cause);
          failures.push(`the dictionaries in use were not updated: ${extractErrorMessage(cause)}`);
        }

        return failures.length > 0
          ? {
              success: false,
              error: `Moved to ${newId}, but ${failures.join('; ')}`,
              filesMoved: true,
              newId,
            }
          : { success: true, filesMoved: true, newId };
      }),

    keepReading: (dictionaryId, fingerprints) =>
      enqueue(async () => {
        if (isFictionProperNounsId(dictionaryId)) {
          throw new Error(`${dictionaryId} is a fiction dictionary: only a binding names one`);
        }
        const book = snapshot.openBook;
        // Config holds the open book's set only while it is saving; before that (or after a
        // failed apply) it may hold the previous book's, so the record is written instead.
        const throughConfig =
          book !== null && unsubscribeConfig !== null && fingerprints.includes(book.fingerprint)
            ? book.fingerprint
            : null;
        const closed = fingerprints.filter((fingerprint) => fingerprint !== throughConfig);
        if (closed.length > 0) await deps.addToDictionarySets(dictionaryId, closed);
        if (throughConfig === null) return;
        const written = await activateInConfig(dictionaryId);
        if (written.activeChanged) await rebuildEngine(written.activeProperNouns);
      }),

    loadQuickAddView: async () => {
      const config = await loadQuickAddConfig();
      // The dictionary in use, not the recorded answer: a bound dictionary that no longer
      // exists files nothing (see `dictionaryInUse`).
      return quickAddViewForBinding(
        config,
        snapshot.openBook
          ? { bound: dictionaryInUse(snapshot.binding, snapshot.missingFictionDictionary) }
          : null
      );
    },
  };
}
