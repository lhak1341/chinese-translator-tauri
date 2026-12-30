import { isFictionProperNounsId, isProperNounsDict } from '../../dictionary/DictionaryIdClassifier';
import type {
  BookBinding,
  BookDictionarySet,
  BookRecord,
  ChapterOutlineSummary,
  ChapterPatternCandidate,
  ChapterPatternId,
  ReadingPosition,
} from '../../../types/ReaderTypes';
import { CHAPTER_PATTERN_IDS } from '../../../types/ReaderTypes';
import { emptyBookRecord } from './BookRecord';
import { normalizeOmissions } from '../Omissions';

function isFiniteNonNegative(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isFraction(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
}

function isChapterPatternId(v: unknown): v is ChapterPatternId {
  return typeof v === 'string' && (CHAPTER_PATTERN_IDS as readonly string[]).includes(v);
}

function isChapterPatternIdOrNull(v: unknown): v is ChapterPatternId | null {
  return v === null || isChapterPatternId(v);
}

function isFiniteOrNull(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isFinite(v));
}

function validateManualChapterPattern(raw: unknown): ChapterPatternId | null {
  return isChapterPatternId(raw) ? raw : null;
}

function validateChapterPatternCandidate(raw: unknown): ChapterPatternCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (!isChapterPatternId(c.pattern)) return null;
  if (!isFiniteNonNegative(c.hitCount)) return null;
  if (!isFiniteOrNull(c.medianGap) || !isFiniteOrNull(c.regularity)) return null;
  return {
    pattern: c.pattern,
    hitCount: c.hitCount,
    medianGap: c.medianGap as number | null,
    regularity: c.regularity as number | null,
  };
}

/**
 * One malformed candidate drops the whole outline, so a corrupt one can never look like a real, if
 * partial, election result. The next open elects again.
 */
function validateChapterOutline(raw: unknown): ChapterOutlineSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!isChapterPatternIdOrNull(o.pattern)) return null;
  if (!Array.isArray(o.candidates)) return null;
  const candidates: ChapterPatternCandidate[] = [];
  for (const rawCandidate of o.candidates) {
    const candidate = validateChapterPatternCandidate(rawCandidate);
    if (!candidate) return null;
    candidates.push(candidate);
  }
  return { pattern: o.pattern, candidates };
}

/**
 * Anything malformed, a non-fiction id included, falls back to `null`, "never answered", which
 * offers the binding again. Repairing it to `{ fictionDictionary: null }` would assert that the
 * reader had answered "no fiction dictionary", and never ask again.
 */
function validateBookBinding(raw: unknown): BookBinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  if (b.fictionDictionary === null) return { fictionDictionary: null };
  if (typeof b.fictionDictionary !== 'string') return null;
  if (!isFictionProperNounsId(b.fictionDictionary)) return null;
  return { fictionDictionary: b.fictionDictionary };
}

function isNonFictionProperNounsId(v: unknown): v is string {
  return typeof v === 'string' && isProperNounsDict(v) && !isFictionProperNounsId(v);
}

/**
 * Repaired element by element. Only a value that is not a set at all falls back to `null`, "none
 * saved".
 */
function validateDictionarySet(raw: unknown): BookDictionarySet | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  if (!Array.isArray(s.activeProperNouns)) return null;
  return {
    activeProperNouns: [...new Set(s.activeProperNouns.filter(isNonFictionProperNounsId))],
    defaultQuickAddDictionary: isNonFictionProperNounsId(s.defaultQuickAddDictionary)
      ? s.defaultQuickAddDictionary
      : null,
  };
}

/** 2-8 code points is the length of a name the Candidate finder offers. */
function validateDismissedCandidates(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const names = raw.filter(
    (name): name is string =>
      typeof name === 'string' && [...name].length >= 2 && [...name].length <= 8
  );
  return [...new Set(names)].sort();
}

function validateOmissions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return normalizeOmissions(raw.filter((text): text is string => typeof text === 'string'));
}

function validateReadingPosition(raw: unknown): ReadingPosition | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Number.isInteger(r.line) || (r.line as number) < 0) return null;
  if (!isFraction(r.fraction)) return null;
  return { line: r.line as number, fraction: r.fraction as number };
}

/**
 * `fingerprint` is the record's key in `books.json`, never a `fingerprint` field inside the record,
 * which could silently disagree.
 *
 * A malformed field is repaired to its `emptyBookRecord` value rather than dropping the record. For
 * an observation (see `BookObservations`) that is free: the next scan or open observes it again.
 * For a reader's answer it is a real loss, but a smaller one than the whole record, and one the
 * reader can see and correct. A list keeps its valid elements, so one bad element never costs the
 * others.
 */
export function validateBookRecord(fingerprint: string, raw: unknown): BookRecord | null {
  if (!fingerprint) return null;
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};

  const empty = emptyBookRecord(fingerprint);

  return {
    fingerprint,
    position: validateReadingPosition(r.position),
    manualChapterPattern: validateManualChapterPattern(r.manualChapterPattern),
    binding: validateBookBinding(r.binding),
    dictionarySet: validateDictionarySet(r.dictionarySet),
    dismissedCandidates: validateDismissedCandidates(r.dismissedCandidates),
    omissions: validateOmissions(r.omissions),
    title: typeof r.title === 'string' ? r.title : empty.title,
    lastKnownPath: typeof r.lastKnownPath === 'string' ? r.lastKnownPath : empty.lastKnownPath,
    lineCount: isFiniteNonNegative(r.lineCount) ? r.lineCount : empty.lineCount,
    encodingLabel: typeof r.encodingLabel === 'string' ? r.encodingLabel : empty.encodingLabel,
    sizeBytes: isFiniteNonNegative(r.sizeBytes) ? r.sizeBytes : empty.sizeBytes,
    modifiedMs: isFiniteNonNegative(r.modifiedMs) ? r.modifiedMs : empty.modifiedMs,
    available: typeof r.available === 'boolean' ? r.available : empty.available,
    chapterOutline: validateChapterOutline(r.chapterOutline),
  };
}
