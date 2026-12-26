/**
 * Tauri API Wrapper
 *
 * Typed IPC seam between JS/TS callers and the Rust backend.
 * All Rust command names are constants — a rename surfaces here as a build error.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { logger } from './utils/logger.js';
import { extractErrorMessage } from './utils/errorHelpers';
import { isValidDictionaryId } from './utils/dictionary/DictionaryIdClassifier';
import type {
  ElectronResult,
  BatchDictionaryResponse,
  BatchDictionaryResult,
  SaveResult,
  DictionaryOperationResult,
  ConfigurationResult,
  AppearanceResult,
  ProperNounsListResult,
  DictionaryCreateResult,
  TransformRulesResult,
  BookRecordsResult,
} from './types/ElectronTypes';
import type { AppConfiguration, AppearanceSettings } from './types/ComponentTypes';
import type { IntentionalMarks } from './utils/dictionary/IntentionalMarks';
import type {
  BookFingerprint,
  BookLines,
  CandidateContext,
  BookRecords,
  BackgroundBook,
  CandidateProgress,
  CandidateRunResult,
  InactiveProperNounDictionary,
  ChapterHeader,
  ChapterOutline,
  ChapterPatternId,
  LibraryScan,
  OpenBookResult,
} from './types/ReaderTypes';
import type { BackupList, BackupReport, RestorePreview } from './types/BackupTypes';
import type { TransformRule } from './types/TransformRuleTypes';
import type {
  EngineIndexRebuilt,
  NativeReadings,
  NativeTranslation,
} from './types/NativeEngineTypes';

// ── Rust command name constants ───────────────────────────────────────────────
// Exported for src/__tests__/IpcCommands.parity.test.ts, which ties this list to the Rust handler list.
export const CMD = {
  READ_CLIPBOARD: 'read_clipboard',
  SAVE_DICTIONARY: 'save_dictionary',
  LOAD_DICTIONARIES_PARALLEL: 'load_dictionaries_parallel',
  OPEN_DICTIONARY_FOLDER: 'open_dictionary_folder',
  LIST_PROPER_NOUNS_DICTIONARIES: 'list_proper_nouns_dictionaries',
  LIST_FICTION_PATTERN_DICTIONARIES: 'list_fiction_pattern_dictionaries',
  CREATE_PROPER_NOUNS_DICTIONARY: 'create_proper_nouns_dictionary',
  CREATE_STRUCTURAL_PATTERNS_DICTIONARY: 'create_structural_patterns_dictionary',
  CREATE_FICTION_DICTIONARY_PAIR: 'create_fiction_dictionary_pair',
  RENAME_PROPER_NOUNS_DICTIONARY: 'rename_proper_nouns_dictionary',
  LOAD_CONFIGURATION: 'load_configuration',
  SAVE_CONFIGURATION: 'save_configuration',
  LOAD_APPEARANCE_SETTINGS: 'load_appearance_settings',
  SAVE_APPEARANCE_SETTINGS: 'save_appearance_settings',
  LOAD_TRANSFORM_RULES: 'load_transform_rules',
  SAVE_TRANSFORM_RULES: 'save_transform_rules',
  EXPORT_DICTIONARIES: 'export_dictionaries',
  IMPORT_DICTIONARIES: 'import_dictionaries',
  BACK_UP_DICTIONARIES: 'back_up_dictionaries',
  LIST_BACKUPS: 'list_backups',
  PREVIEW_BACKUP: 'preview_backup',
  RESTORE_BACKUP: 'restore_backup',
  SCAN_LIBRARY: 'scan_library',
  OPEN_BOOK: 'open_book',
  READ_BOOK_LINES: 'read_book_lines',
  FINGERPRINT_BOOK: 'fingerprint_book',
  DETECT_CHAPTER_OUTLINE: 'detect_chapter_outline',
  CHAPTER_HEADERS_FOR_PATTERN: 'chapter_headers_for_pattern',
  FIND_CANDIDATES: 'find_candidates',
  CANCEL_CANDIDATE_RUN: 'cancel_candidate_run',
  CANDIDATE_CONTEXT: 'candidate_context',
  INDEX_OPEN_BOOK: 'index_open_book',
  PRUNE_BOOK_INDEX: 'prune_book_index',
  LOAD_BOOK_RECORDS: 'load_book_records',
  SAVE_BOOK_RECORDS: 'save_book_records',
  LOAD_INTENTIONAL_MARKS: 'load_intentional_marks',
  SAVE_INTENTIONAL_MARKS: 'save_intentional_marks',
  REBUILD_ENGINE_INDEX: 'rebuild_engine_index',
  RECOUNT_WORDS_AT_LAUNCH: 'recount_words_at_launch',
  TRANSLATE_WITH_INDEX: 'translate_with_index',
} as const;

// ── Tauri-specific types ──────────────────────────────────────────────────────

// ── Validation ────────────────────────────────────────────────────────────────

// The rule lives with the other id rules (`isValidDictionaryId`): ASCII letters, digits and
// `_ . -`, no `..`, at most 100 characters. Rust re-checks every id it is handed
// (`validate_dictionary_id`), so this is the first line, with an error the form can show.
const INVALID_DICTIONARY_ID_ERROR =
  'Invalid dictionary ID: use letters, digits, _ . - only, at most 100 characters';

/**
 * Validates one or more named dictionary IDs; returns the standard rejection
 * shape if any fail, or null if all are valid.
 */
function requireValidDictionaryIds(
  ids: Record<string, string>
): { success: false; error: string } | null {
  if (Object.values(ids).every(isValidDictionaryId)) return null;
  logger.error('Invalid dictionary ID format:', ids);
  return { success: false, error: INVALID_DICTIONARY_ID_ERROR };
}

/** One failed batch result per id, all with the same reason. */
function failedResults(ids: readonly string[], error: string): BatchDictionaryResult[] {
  return ids.map((id) => ({ dictionary_id: id, success: false, error }));
}

// ── IPC seam ──────────────────────────────────────────────────────────────────

/**
 * Shared invoke/catch shell for the 17 command wrappers whose failure contract is exactly
 * `{success: false, error: String(error)}` — no custom fallback shape, no success-path logic.
 * Deliberately excludes: `readClipboard` (rethrows, doesn't return a result object),
 * `saveDictionary` (real success-path logic — failure logging),
 * `loadDictionariesParallel` (a custom, multi-field fallback shape).
 * ID validation stays at each of those call sites, not folded in here — it's an orthogonal
 * pre-invoke guard, not part of the invoke/catch shell (architecture review 2026-09-09,
 * candidate #2 grilling). Extending the shell to cover them was proposed again and declined:
 * ADR-090. Their failure handling is tested in src/__tests__/tauriAPI.test.ts.
 */
async function callTauriCommand<T extends ElectronResult>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  context: string
): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    logger.error(`Error in ${context}:`, error);
    return { success: false, error: String(error) } as T;
  }
}

/**
 * The Reader commands return their payload directly rather than an `ElectronResult`
 * envelope, and signal failure by rejecting. That is deliberate: every Reader call has a
 * visible place to put an error — the shelf, the encoding banner — so a caller that
 * swallowed failures into `{ success: false }` would have to re-derive the message
 * anyway. The error is normalized to a string here so callers never handle `unknown`.
 */
async function callReaderCommand<T>(
  cmd: string,
  args: Record<string, unknown> | undefined,
  context: string
): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (error) {
    logger.error(`Error in ${context}:`, error);
    throw new Error(extractErrorMessage(error));
  }
}

// ── API ───────────────────────────────────────────────────────────────────────

const tauriAPI = {
  // ── Reader ──────────────────────────────────────────────────────────────────

  /** List every text file in the library folder. A blank path means the default. */
  scanLibrary: async (libraryPath?: string | null): Promise<LibraryScan> =>
    callReaderCommand<LibraryScan>(CMD.SCAN_LIBRARY, { libraryPath }, 'scanLibrary'),

  /**
   * Decode a book and cache it in Rust. `encodingOverride` is the escape hatch for a
   * file whose encoding could not be established — without it, such a file comes back
   * as `status: 'needsEncoding'` and is deliberately left undecoded.
   */
  openBook: async (
    fileName: string,
    libraryPath?: string | null,
    encodingOverride?: string | null
  ): Promise<OpenBookResult> =>
    callReaderCommand<OpenBookResult>(
      CMD.OPEN_BOOK,
      { fileName, libraryPath, encodingOverride },
      'openBook'
    ),

  /** Lines `[start, end)` of the open book, blank lines included as empty strings. */
  readBookLines: async (fingerprint: string, start: number, end: number): Promise<BookLines> =>
    callReaderCommand<BookLines>(CMD.READ_BOOK_LINES, { fingerprint, start, end }, 'readBookLines'),

  /** Fingerprint one library file without decoding it — for book-records reconciliation. */
  fingerprintBook: async (
    fileName: string,
    libraryPath?: string | null
  ): Promise<BookFingerprint> =>
    callReaderCommand<BookFingerprint>(
      CMD.FINGERPRINT_BOOK,
      { fileName, libraryPath },
      'fingerprintBook'
    ),

  /**
   * Full chapter-pattern election over the currently open book. Expensive relative to the
   * other Reader calls (a regex pass per candidate pattern over every line), so callers
   * should only reach for this when a book's record has no cached outline yet —
   * `chapterHeadersForPattern` is the cheap path for every open after the first.
   */
  detectChapterOutline: async (fingerprint: string): Promise<ChapterOutline> =>
    callReaderCommand<ChapterOutline>(
      CMD.DETECT_CHAPTER_OUTLINE,
      { fingerprint },
      'detectChapterOutline'
    ),

  /** Headers for one specific pattern, bypassing election — refreshing a previously
   * elected/overridden pattern's headers, or applying a manual override. */
  chapterHeadersForPattern: async (
    fingerprint: string,
    pattern: ChapterPatternId
  ): Promise<ChapterHeader[]> =>
    callReaderCommand<ChapterHeader[]>(
      CMD.CHAPTER_HEADERS_FOR_PATTERN,
      { fingerprint, pattern },
      'chapterHeadersForPattern'
    ),

  /**
   * Run the Candidate finder over the open book. `phrases` are the keys of the `phrases`
   * dictionary, `activeKeys` those of the book's active proper-noun dictionaries (the coverage
   * mask) and `inactive` the other proper-noun dictionaries (the Also-in tag only).
   * `background` lists the other indexed books for the spread gate; a missing sidecar is
   * built from the book under `libraryPath` (stage `background table`). Resolves to `null`
   * when the run was cancelled; progress arrives through `onCandidateProgress`, tagged with
   * `runId`.
   */
  findCandidates: async (
    fingerprint: string,
    runId: string,
    phrases: string[],
    activeKeys: string[],
    inactive: InactiveProperNounDictionary[],
    libraryPath: string | null,
    background: BackgroundBook[]
  ): Promise<CandidateRunResult | null> =>
    callReaderCommand<CandidateRunResult | null>(
      CMD.FIND_CANDIDATES,
      { fingerprint, runId, phrases, activeKeys, inactive, libraryPath, background },
      'findCandidates'
    ),

  /** Store the open book's index sidecar unless a valid one exists (the text is in memory). */
  indexOpenBook: async (fingerprint: string): Promise<void> =>
    callReaderCommand<void>(CMD.INDEX_OPEN_BOOK, { fingerprint }, 'indexOpenBook'),

  /** Delete the index sidecars of books with no record; `known` is every record's fingerprint. */
  pruneBookIndex: async (known: string[]): Promise<number> =>
    callReaderCommand<number>(CMD.PRUNE_BOOK_INDEX, { known }, 'pruneBookIndex'),

  /** The first `limit` lines of the open book that hold `text`, and how many hold it in all. */
  candidateContext: async (
    fingerprint: string,
    text: string,
    limit: number
  ): Promise<CandidateContext> =>
    callReaderCommand<CandidateContext>(
      CMD.CANDIDATE_CONTEXT,
      { fingerprint, text, limit },
      'candidateContext'
    ),

  /** Ask a run to stop; it resolves to `null` at its next check. */
  cancelCandidateRun: async (runId: string): Promise<void> =>
    callReaderCommand<void>(CMD.CANCEL_CANDIDATE_RUN, { runId }, 'cancelCandidateRun'),

  /** Progress of every run, tagged with its run id. Resolves to the unsubscribe function. */
  onCandidateProgress: (handler: (progress: CandidateProgress) => void): Promise<() => void> =>
    listen<CandidateProgress>('candidate-finder-progress', (event) => handler(event.payload)),

  // ── Native engine ───────────────────────────────────────────────────────────

  /** Rebuild the native engine's index from the dictionary files, with `active` as the active
   * name dictionaries, after counting the `added` keys over the library. Only
   * `EngineIndexSync` calls it: reading the files outside a turn of the Dictionary Store's queue
   * could index half of an edit. */
  rebuildEngineIndex: async (active: string[], added: string[]): Promise<EngineIndexRebuilt> =>
    callReaderCommand<EngineIndexRebuilt>(
      CMD.REBUILD_ENGINE_INDEX,
      { active, added },
      'rebuildEngineIndex'
    ),

  /** Start the word recount of this launch, if dictionaries or novels changed. Resolves once the
   * files are read, so it too belongs in a turn of the queue; the counts are for the next launch. */
  recountWordsAtLaunch: async (): Promise<void> =>
    callReaderCommand<void>(CMD.RECOUNT_WORDS_AT_LAUNCH, {}, 'recountWordsAtLaunch'),

  /** Translate a text with the native engine. Rejects before the first index is built. */
  translateWithIndex: async (text: string, readings: NativeReadings): Promise<NativeTranslation> =>
    callReaderCommand<NativeTranslation>(
      CMD.TRANSLATE_WITH_INDEX,
      { text, readings },
      'translateWithIndex'
    ),

  readClipboard: async (): Promise<string> => {
    try {
      return await invoke<string>(CMD.READ_CLIPBOARD);
    } catch (error) {
      logger.error('Error reading clipboard:', error);
      throw error;
    }
  },

  saveDictionary: async (dictionaryId: string, data: unknown): Promise<SaveResult> => {
    const invalid = requireValidDictionaryIds({ dictionaryId });
    if (invalid) return invalid;
    try {
      const result = await invoke<SaveResult>(CMD.SAVE_DICTIONARY, { dictionaryId, data });
      if (!result.success && result.error) {
        logger.error('Save dictionary failed:', result.error);
      }
      return result;
    } catch (error) {
      logger.error('Error in saveDictionary:', error);
      return { success: false, error: String(error) };
    }
  },

  loadDictionariesParallel: async (dictionaryIds: string[]): Promise<BatchDictionaryResponse> => {
    // Rust lists any safe file name, so an id refused here is a real file ("properNouns copy").
    // It fails alone: failing the batch for it left every dictionary unread (ADR-060 addendum).
    const validIds = dictionaryIds.filter(isValidDictionaryId);
    const refused = failedResults(
      dictionaryIds.filter((id) => !isValidDictionaryId(id)),
      INVALID_DICTIONARY_ID_ERROR
    );
    if (refused.length > 0) {
      logger.error(
        'Invalid dictionary ID format(s):',
        refused.map((result) => result.dictionary_id)
      );
    }

    let loaded: BatchDictionaryResult[] = [];
    if (validIds.length > 0) {
      try {
        const batch = await invoke<BatchDictionaryResponse>(CMD.LOAD_DICTIONARIES_PARALLEL, {
          dictionaryIds: validIds,
        });
        loaded = batch.results;
      } catch (error) {
        logger.error('Error in loadDictionariesParallel:', error);
        loaded = failedResults(validIds, String(error));
      }
    }

    const results = [...loaded, ...refused];
    const successful = results.filter((result) => result.success).length;
    return {
      total: results.length,
      successful,
      failed: results.length - successful,
      results,
    };
  },

  openDictionaryFolder: async (): Promise<ElectronResult> =>
    callTauriCommand<ElectronResult>(CMD.OPEN_DICTIONARY_FOLDER, undefined, 'openDictionaryFolder'),

  listProperNounsDictionaries: async (): Promise<ProperNounsListResult> =>
    callTauriCommand<ProperNounsListResult>(
      CMD.LIST_PROPER_NOUNS_DICTIONARIES,
      undefined,
      'listProperNounsDictionaries'
    ),

  listFictionPatternDictionaries: async (): Promise<ProperNounsListResult> =>
    callTauriCommand<ProperNounsListResult>(
      CMD.LIST_FICTION_PATTERN_DICTIONARIES,
      undefined,
      'listFictionPatternDictionaries'
    ),

  createProperNounsDictionary: async (dictionaryId: string): Promise<DictionaryCreateResult> => {
    const invalid = requireValidDictionaryIds({ dictionaryId });
    if (invalid) return invalid;
    return callTauriCommand<DictionaryCreateResult>(
      CMD.CREATE_PROPER_NOUNS_DICTIONARY,
      { dictionaryId },
      'createProperNounsDictionary'
    );
  },

  createStructuralPatternsDictionary: async (dictionaryId: string): Promise<SaveResult> => {
    const invalid = requireValidDictionaryIds({ dictionaryId });
    if (invalid) return invalid;
    return callTauriCommand<SaveResult>(
      CMD.CREATE_STRUCTURAL_PATTERNS_DICTIONARY,
      { dictionaryId },
      'createStructuralPatternsDictionary'
    );
  },

  createFictionDictionaryPair: async (properNounId: string): Promise<DictionaryCreateResult> => {
    const invalid = requireValidDictionaryIds({ properNounId });
    if (invalid) return invalid;
    return callTauriCommand<DictionaryCreateResult>(
      CMD.CREATE_FICTION_DICTIONARY_PAIR,
      { properNounId },
      'createFictionDictionaryPair'
    );
  },

  renameProperNounsDictionary: async (
    oldDictionaryId: string,
    newDictionaryId: string
  ): Promise<DictionaryOperationResult> => {
    const invalid = requireValidDictionaryIds({ oldDictionaryId, newDictionaryId });
    if (invalid) return invalid;
    return callTauriCommand<DictionaryOperationResult>(
      CMD.RENAME_PROPER_NOUNS_DICTIONARY,
      { oldDictionaryId, newDictionaryId },
      'renameProperNounsDictionary'
    );
  },

  loadConfiguration: async (): Promise<ConfigurationResult> =>
    callTauriCommand<ConfigurationResult>(CMD.LOAD_CONFIGURATION, undefined, 'loadConfiguration'),

  saveConfiguration: async (config: AppConfiguration): Promise<SaveResult> =>
    callTauriCommand<SaveResult>(CMD.SAVE_CONFIGURATION, { config }, 'saveConfiguration'),

  loadAppearanceSettings: async (): Promise<AppearanceResult> =>
    callTauriCommand<AppearanceResult>(
      CMD.LOAD_APPEARANCE_SETTINGS,
      undefined,
      'loadAppearanceSettings'
    ),

  saveAppearanceSettings: async (settings: AppearanceSettings): Promise<SaveResult> =>
    callTauriCommand<SaveResult>(
      CMD.SAVE_APPEARANCE_SETTINGS,
      { appearanceSettings: settings },
      'saveAppearanceSettings'
    ),

  loadTransformRules: async (): Promise<TransformRulesResult> =>
    callTauriCommand<TransformRulesResult>(
      CMD.LOAD_TRANSFORM_RULES,
      undefined,
      'loadTransformRules'
    ),

  saveTransformRules: async (rules: TransformRule[]): Promise<SaveResult> =>
    callTauriCommand<SaveResult>(CMD.SAVE_TRANSFORM_RULES, { rules }, 'saveTransformRules'),

  loadBookRecords: async (): Promise<BookRecordsResult> =>
    callTauriCommand<BookRecordsResult>(CMD.LOAD_BOOK_RECORDS, undefined, 'loadBookRecords'),

  saveBookRecords: async (records: BookRecords): Promise<SaveResult> =>
    callTauriCommand<SaveResult>(CMD.SAVE_BOOK_RECORDS, { records }, 'saveBookRecords'),

  /** `intentional-duplicates.json`, as stored; `IntentionalMarksBackend.ts` parses it. */
  loadIntentionalMarks: async (): Promise<ElectronResult<unknown>> =>
    callTauriCommand<ElectronResult<unknown>>(
      CMD.LOAD_INTENTIONAL_MARKS,
      undefined,
      'loadIntentionalMarks'
    ),

  saveIntentionalMarks: async (marks: IntentionalMarks): Promise<SaveResult> =>
    callTauriCommand<SaveResult>(CMD.SAVE_INTENTIONAL_MARKS, { marks }, 'saveIntentionalMarks'),

  exportDictionaries: async (): Promise<DictionaryOperationResult> =>
    callTauriCommand<DictionaryOperationResult>(
      CMD.EXPORT_DICTIONARIES,
      undefined,
      'exportDictionaries'
    ),

  importDictionaries: async (): Promise<DictionaryOperationResult> =>
    callTauriCommand<DictionaryOperationResult>(
      CMD.IMPORT_DICTIONARIES,
      undefined,
      'importDictionaries'
    ),

  // The first three reject, as the Reader's do: each caller has a place for the error.
  /** Copies the dictionaries and the app files; an automatic copy only if something changed. */
  backUpDictionaries: async (manual: boolean): Promise<BackupReport> =>
    callReaderCommand<BackupReport>(CMD.BACK_UP_DICTIONARIES, { manual }, 'backUpDictionaries'),

  listBackups: async (): Promise<BackupList> =>
    callReaderCommand<BackupList>(CMD.LIST_BACKUPS, undefined, 'listBackups'),

  /** What restoring each dictionary from the copy would change. */
  previewBackup: async (name: string): Promise<RestorePreview[]> =>
    callReaderCommand<RestorePreview[]>(CMD.PREVIEW_BACKUP, { name }, 'previewBackup'),

  /** Restores one dictionary, or all of them for `null`. Only inside the Dictionary Store's
   * `restoreFiles`. */
  restoreBackup: async (
    name: string,
    dictionaryId: string | null
  ): Promise<DictionaryOperationResult> =>
    callTauriCommand<DictionaryOperationResult>(
      CMD.RESTORE_BACKUP,
      { name, dictionaryId },
      'restoreBackup'
    ),
};

// Expose the API globally to mimic Electron's window.electronAPI
// NOTE: This is the application's public API (Tauri IPC wrapper), NOT a debug API.
// Unlike window.translationEngine or window.performanceDashboard (which expose internal
// state and should be dev-only), window.electronAPI is required for the app to function.
if (typeof window !== 'undefined') {
  (window as any).electronAPI = tauriAPI;
}

export default tauriAPI;
