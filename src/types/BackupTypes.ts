/**
 * What the backup commands answer (src-tauri/src/backups.rs; GLOSSARY.md "Backup"). Written by
 * hand on both sides, like every response type (ADR-081).
 */

export type BackupReason = 'daily' | 'manual' | 'before-import' | 'before-restore';

export interface BackupReport {
  /** The new copy's file name; null when nothing changed, or there is nothing to copy. */
  made: string | null;
  /** The files the app could not read, by name without the extension. */
  damaged: string[];
  /** Why the second folder has no copy. */
  secondFolderError: string | null;
}

export interface BackupCopy {
  name: string;
  /** Local time without a zone. */
  createdAt: string;
  reason: BackupReason;
  damaged: boolean;
  /** False when only the second folder has it. */
  inMain: boolean;
}

export interface BackupList {
  /** Newest first. */
  copies: BackupCopy[];
  /** Null when no second folder is chosen. */
  secondFolderReachable: boolean | null;
}

/** What restoring one dictionary from a copy would do. */
export interface RestorePreview {
  dictionaryId: string;
  /** False for a dictionary created since: restoring everything removes it. */
  inCopy: boolean;
  /** False when it was damaged in the copy, or is not in it. */
  restorable: boolean;
  added: number;
  removed: number;
  changed: number;
  damagedNow: boolean;
  existsNow: boolean;
}
