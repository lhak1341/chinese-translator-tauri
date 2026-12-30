import { extractErrorMessage } from '../errorHelpers';
import { logger } from '../logger';
import type {
  BackgroundBook,
  Candidate,
  CandidateProgress,
  CandidateStage,
} from '../../types/ReaderTypes';
import { loadAppConfig } from '../appConfig';
import { loadBookRecords } from './records/BookRecordsBackend';
import { backgroundBooks } from './CandidateBackground';
import { snapshotFinderDictionaries, type FinderDictionaries } from './CandidateDictionaries';
import type { QuickAddView } from '../dictionary/QuickAddTarget';

/**
 * One open book's Candidate finder run: starts it, relays its progress, cancels it, and
 * keeps the finished list for the rest of the session. No React: `useCandidateFinder`
 * adapts it.
 *
 * One book per instance (`BookReader` is keyed by fingerprint, ADR-050, and unmounts for an
 * encoding prompt), so a book switch or a reopen with another encoding is `dispose()`: it
 * cancels the run and drops the list. Closing the panel is `cancel()`, which stops a running
 * run and keeps a finished one, so reopening shows it at once.
 *
 * A run's result lands only if it is still the current run: a cancelled run's promise can
 * resolve after the reader has started another, or after the store is gone.
 *
 * What a run reads is decided here too: the book's quick-add view, then the Dictionary
 * Store's snapshot with no await between (so the two agree), then the spread gate's
 * background from config and the book records, read through their App Files.
 */

/** The Dictionary Store's own snapshot, read at the moment of the call (never a render's). */
export interface FinderDictionaryRead {
  dictionaries: Readonly<Record<string, object | undefined>>;
  unreadDictionaryIds: readonly string[];
}

export interface CandidateFinderInputs {
  fingerprint: string;
  /** The open book's quick-add view (`BookBindingContext`), which says which proper-noun
   * dictionaries are active; `null` when the configuration couldn't be read. */
  loadQuickAddView: () => Promise<QuickAddView | null>;
  /** The Dictionary Store's snapshot now (`useDictionaryActions().getDictionarySnapshot`). */
  readDictionaries: () => FinderDictionaryRead;
}

/** The other indexed books of a run and the library folder to rebuild their sidecars from. */
interface FinderBackground {
  libraryPath: string | null;
  books: BackgroundBook[];
}

/** A run's dictionaries and the quick-add view that chose the active ones. */
type FinderRunDictionaries =
  | (Extract<FinderDictionaries, { ok: true }> & { view: QuickAddView })
  | Extract<FinderDictionaries, { ok: false }>;

export type CandidateFinderSnapshot =
  | { status: 'idle' }
  | { status: 'running'; stage: CandidateStage; percent: number }
  | {
      status: 'done';
      candidates: Candidate[];
      weakFiltering: boolean;
      /** The quick-add view the run read: the list's Add targets come from it, so they always
       * belong to the run whose list is shown. */
      view: QuickAddView;
    }
  | { status: 'error'; message: string };

const IDLE: CandidateFinderSnapshot = { status: 'idle' };

// Run ids are never reused in the app's life: Rust keys cancel flags by id and keeps one a
// cancel left after its run ended, so a reopened book's store counting from 1 again would
// find it and stop at once. The counter outlives a remount; the stamp, a webview reload.
const LOAD_STAMP = Date.now();
let nextRun = 0;

export class CandidateFinderStore {
  private readonly listeners = new Set<() => void>();
  private snapshot: CandidateFinderSnapshot = IDLE;
  /** The run whose result may still land; `null` when none is. */
  private currentRunId: string | null = null;
  /** Whether the backend has been asked to start `currentRunId`; a cancel before that has
   * nothing to stop, and a flag left for an id that never starts would never be removed. */
  private invoked = false;
  /** Stops the current run's progress listener. Each run also holds its own, so a cancelled
   * run finishing late cannot stop a newer run's listener. */
  private stopCurrentListener: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly inputs: CandidateFinderInputs) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CandidateFinderSnapshot => this.snapshot;

  /** Start a run. Does nothing while one is running. */
  run = async (): Promise<void> => {
    if (this.disposed || this.currentRunId !== null) return;
    const runId = `${this.inputs.fingerprint}:${LOAD_STAMP}:${++nextRun}`;
    this.currentRunId = runId;
    this.invoked = false;
    this.set({ status: 'running', stage: 'reading', percent: 0 });

    const unlisten = await this.listenForProgress(runId);
    let stopped = false;
    const stopListening = (): void => {
      if (!stopped) unlisten();
      stopped = true;
    };
    this.stopCurrentListener = stopListening;
    if (this.currentRunId !== runId) {
      stopListening();
      return;
    }

    try {
      const dictionaries = await this.readRunDictionaries();
      if (this.currentRunId !== runId) return;
      if (!dictionaries.ok) {
        this.set({ status: 'error', message: dictionaries.message });
        return;
      }
      const background = await this.readBackground();
      if (this.currentRunId !== runId) return;
      this.invoked = true;
      const result = await window.electronAPI.findCandidates(
        this.inputs.fingerprint,
        runId,
        dictionaries.phrases,
        dictionaries.activeKeys,
        dictionaries.inactive,
        background.libraryPath,
        background.books
      );
      if (this.currentRunId !== runId) return;
      // Pattern coverage is the run's, read from the dictionaries it sent, so it is tested once
      // here and an Add (new dictionaries) never re-tests the list.
      this.set(
        result === null
          ? IDLE
          : {
              status: 'done',
              candidates: result.candidates.filter(
                (candidate) => !dictionaries.isPatternCovered(candidate.text)
              ),
              weakFiltering: result.weakFiltering,
              view: dictionaries.view,
            }
      );
    } catch (error) {
      if (this.currentRunId !== runId) return;
      logger.error('Candidate finder run failed:', error);
      this.set({ status: 'error', message: extractErrorMessage(error) });
    } finally {
      if (this.currentRunId === runId) this.currentRunId = null;
      stopListening();
    }
  };

  /** Stop a running run, which returns nothing. A finished list is kept. */
  cancel = (): void => {
    const runId = this.currentRunId;
    if (runId === null) return;
    this.currentRunId = null;
    this.stopCurrentListener?.();
    this.stopCurrentListener = null;
    this.set(IDLE);
    if (!this.invoked) return;
    window.electronAPI.cancelCandidateRun(runId).catch((error: unknown) => {
      logger.error('Candidate finder cancel failed:', error);
    });
  };

  /** The book is gone: cancel and drop everything. `open()` undoes it, because React
   * StrictMode runs an effect's cleanup and then its setup again on the same instance. */
  dispose = (): void => {
    this.cancel();
    this.disposed = true;
    this.snapshot = IDLE;
  };

  open = (): void => {
    this.disposed = false;
  };

  /** The view first; the dictionaries right after it, with no await between, so a run reads
   * the store as it is once the view is known (ADR-111 addendum 2026-10-26: once, at start). */
  private async readRunDictionaries(): Promise<FinderRunDictionaries> {
    const view = await this.inputs.loadQuickAddView();
    if (!view) return { ok: false, message: "Can't run: the configuration couldn't be read." };
    const { dictionaries, unreadDictionaryIds } = this.inputs.readDictionaries();
    const finder = snapshotFinderDictionaries(
      dictionaries,
      unreadDictionaryIds,
      view.activeProperNouns
    );
    return finder.ok ? { ...finder, view } : finder;
  }

  /** A failed read of either leaves the run with fewer background books (or the default
   * library folder), so the gate skips or the sidecars rebuild; the run goes on. */
  private async readBackground(): Promise<FinderBackground> {
    const [config, records] = await Promise.all([
      loadAppConfig().catch(() => null),
      loadBookRecords().catch(() => null),
    ]);
    return {
      libraryPath: config?.reader.libraryPath ?? null,
      books: records ? backgroundBooks(records.records, this.inputs.fingerprint) : [],
    };
  }

  private async listenForProgress(runId: string): Promise<() => void> {
    try {
      return await window.electronAPI.onCandidateProgress((progress) =>
        this.onProgress(runId, progress)
      );
    } catch (error) {
      // The run is still worth having without a percentage.
      logger.error('Candidate finder progress unavailable:', error);
      return () => {};
    }
  }

  private onProgress(runId: string, progress: CandidateProgress): void {
    if (progress.runId !== runId || this.currentRunId !== runId) return;
    this.set({ status: 'running', stage: progress.stage, percent: progress.percent });
  }

  private set(next: CandidateFinderSnapshot): void {
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}
