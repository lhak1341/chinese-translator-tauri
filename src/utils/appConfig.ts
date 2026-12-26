import { createAppFile, type AppFileReadable } from './appFile';
import type { AppConfiguration } from '../types/ComponentTypes';
import { parseDictionaryPresets, type DictionaryPreset } from './dictionary/DictionaryPresets';

export interface EngineConfig {
  activeProperNouns: string[];
}

export interface UIConfig {
  defaultQuickAddDictionary: string | null;
  /** The Configuration tab's presets — see `DictionaryPresets.ts`. */
  dictionaryPresets: readonly DictionaryPreset[];
}

export interface SessionConfig {
  lastSelectedDictionary: string | null;
}

export interface ReaderConfig {
  /**
   * Library root for the Reader's bookshelf. `null` means "use the default", which Rust
   * resolves (and reports back) rather than the frontend hard-coding a path.
   */
  libraryPath: string | null;
  /** Fingerprint of the book opened most recently — kept after Back, for the shelf's
   * "Continue reading" card. */
  lastBook: string | null;
  /** True while a book is on screen, cleared by Back. Quitting the app runs no Back (the
   * window closes without unmounting anything), so this still says "reading" at the next
   * launch, and the Reader reopens `lastBook`. */
  resumeOnLaunch: boolean;
  /** Read books with the native engine (GLOSSARY.md "Native engine"): on unless switched back
   * (#169). Temporary: it goes when today's engine is deleted (#174). */
  nativeEngine: boolean;
}

export interface TranslatorConfig {
  /** Translate the Translator tab's text with the native engine: on unless switched back (#171).
   * Temporary, as the Reader's. */
  nativeEngine: boolean;
}

export interface BackupConfig {
  /** The second folder each backup is also written to; `null` until one is chosen. Rust reads it
   * from the file itself (`backupFolder`, `backups.rs`). */
  folder: string | null;
}

export interface AppConfig {
  engine: EngineConfig;
  ui: UIConfig;
  session: SessionConfig;
  reader: ReaderConfig;
  translator: TranslatorConfig;
  backup: BackupConfig;
}

const ENGINE_DEFAULTS: EngineConfig = {
  activeProperNouns: ['properNouns'],
};

function fromRaw(raw: Record<string, unknown>): AppConfig {
  return {
    engine: {
      activeProperNouns:
        Array.isArray(raw.activeProperNouns) &&
        raw.activeProperNouns.every((v) => typeof v === 'string')
          ? (raw.activeProperNouns as string[])
          : ENGINE_DEFAULTS.activeProperNouns,
    },
    ui: {
      defaultQuickAddDictionary:
        typeof raw.defaultQuickAddDictionary === 'string' ? raw.defaultQuickAddDictionary : null,
      dictionaryPresets: parseDictionaryPresets(raw.dictionaryPresets),
    },
    session: {
      lastSelectedDictionary:
        typeof raw.lastSelectedDictionary === 'string' ? raw.lastSelectedDictionary : null,
    },
    reader: {
      libraryPath: typeof raw.libraryPath === 'string' ? raw.libraryPath : null,
      lastBook: typeof raw.lastBook === 'string' ? raw.lastBook : null,
      resumeOnLaunch: raw.resumeOnLaunch === true,
      nativeEngine: raw.nativeEngine !== false,
    },
    translator: { nativeEngine: raw.translatorNativeEngine !== false },
    backup: { folder: typeof raw.backupFolder === 'string' ? raw.backupFolder : null },
  };
}

function toRaw(config: AppConfig): AppConfiguration {
  return {
    activeProperNouns: config.engine.activeProperNouns,
    defaultQuickAddDictionary: config.ui.defaultQuickAddDictionary,
    dictionaryPresets: config.ui.dictionaryPresets,
    lastSelectedDictionary: config.session.lastSelectedDictionary,
    libraryPath: config.reader.libraryPath,
    lastBook: config.reader.lastBook,
    resumeOnLaunch: config.reader.resumeOnLaunch,
    nativeEngine: config.reader.nativeEngine,
    translatorNativeEngine: config.translator.nativeEngine,
    backupFolder: config.backup.folder,
  } as unknown as AppConfiguration;
}

/** `config.json` (GLOSSARY.md "App file"). A failed read runs the app on defaults, but they
 * are never saved over the file. */
const configFile = createAppFile<AppConfig>({
  fileName: 'config.json',
  what: 'Settings (config.json)',
  load: () => window.electronAPI.loadConfiguration(),
  save: (config) => window.electronAPI.saveConfiguration(toRaw(config)),
  parse: (data) => ({
    value: fromRaw(data && typeof data === 'object' ? (data as Record<string, unknown>) : {}),
    dropped: 0,
  }),
  onUnreadable: 'defaults',
  defaults: () => fromRaw({}),
  saveError: 'Failed to save configuration',
});

/** `config.json` as a view reads it: render with `useAppConfig`, which adapts this. */
export const appConfigFile: AppFileReadable<AppConfig> = configFile.readable;

export async function loadAppConfig(): Promise<AppConfig> {
  return (await configFile.read()).value;
}

/** What the app runs on while `config.json` is unread or unreadable. */
export const DEFAULT_APP_CONFIG: AppConfig = fromRaw({});

/**
 * The one write: once every write queued ahead of it has settled, `fn` gets the freshest
 * config and returns the next one plus a result for the caller. Returning `current`
 * unchanged saves nothing. Decide from `current`, not from an earlier `loadAppConfig`: a
 * write that lands between the read and the save is otherwise overwritten.
 */
export function transformAppConfig<R>(
  fn: (current: AppConfig) => { value: AppConfig; result: R }
): Promise<R> {
  return configFile.transform(fn);
}

/** Merges `patch` into the saved config, under the file's lock — callers give only the fields
 * they own. */
export function saveAppConfig(patch: {
  engine?: Partial<EngineConfig>;
  ui?: Partial<UIConfig>;
  session?: Partial<SessionConfig>;
  reader?: Partial<ReaderConfig>;
  translator?: Partial<TranslatorConfig>;
  backup?: Partial<BackupConfig>;
}): Promise<void> {
  return transformAppConfig((current) => ({
    value: {
      engine: { ...current.engine, ...patch.engine },
      ui: { ...current.ui, ...patch.ui },
      session: { ...current.session, ...patch.session },
      reader: { ...current.reader, ...patch.reader },
      translator: { ...current.translator, ...patch.translator },
      backup: { ...current.backup, ...patch.backup },
    },
    result: undefined,
  }));
}

/** Called after every change to the cached config: a load, a save, an invalidate. A component
 * that renders from the config reads it with `useAppConfig`, which subscribes through this. */
export function subscribeAppConfig(listener: () => void): () => void {
  return configFile.subscribe(listener);
}

export function invalidateAppConfig(): void {
  configFile.invalidate();
}

/**
 * The seam for Tauri commands that write `config.json` directly (bypassing
 * saveAppConfig's read-modify-write — see the AppConfig entry in GLOSSARY.md).
 * Serializes on the same lock as saveAppConfig so no plain config write can start
 * while a Rust-side write is in flight, calls `fn`, and invalidates the cache
 * immediately on success — before releasing the lock — so the very next queued
 * write (or the caller's own follow-up reads) never sees the pre-write cache.
 *
 * A dictionary rename takes this lock inside a Dictionary Store turn, so `fn` must never wait for
 * a store operation: the two would wait for each other (ADR-055 addendum 2026-12-26).
 */
export function callRustConfigWrite<T extends { success: boolean }>(
  fn: () => Promise<T>
): Promise<T> {
  return configFile.writeExternally(fn);
}
