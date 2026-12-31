/**
 * What shape a dictionary's entries have (GLOSSARY.md "Dictionary Kind / Dictionary Tier").
 * `'lookupTable'` is the string-only tables (`characters`, `conversion`, `punctuation`), and any id
 * this function does not recognize: the most inert kind (not movable, no Semantic column, no
 * pattern validation).
 */
export type DictionaryKind = 'patterns' | 'phrases' | 'properNouns' | 'lookupTable';

export function kindOf(id: string): DictionaryKind {
  if (id === 'patterns' || id.startsWith('patterns-')) return 'patterns';
  if (id === 'phrases') return 'phrases';
  if (id === 'properNouns' || id.startsWith('properNouns-')) return 'properNouns';
  return 'lookupTable';
}

// Call sites use these rather than comparing `kindOf(id)` to a literal: `kindOf(id) === 'patterns'`
// reads the same as the raw id check `id === 'patterns'`, which SourceConventionScan forbids.
export const isPatternsDict = (id: string): boolean => kindOf(id) === 'patterns';
export const isPhrasesDict = (id: string): boolean => kindOf(id) === 'phrases';
export const isProperNounsDict = (id: string): boolean => kindOf(id) === 'properNouns';
export const isLookupTableDict = (id: string): boolean => kindOf(id) === 'lookupTable';

/**
 * - `'root'`: every fixed name (`properNouns`, `patterns`, `phrases`, `characters`, …)
 * - `'fiction'`: `*-f_*`, one novel's dictionary
 * - `'generic'`: `*-_*`, a shared theme dictionary
 * - `'custom'`: a user-created `properNouns-Foo` with neither marker
 *
 * The Configuration screen groups `root` and `custom` together as "Base"; they are separate
 * tiers because only a custom id has a name of its own (`bareNameOf`).
 */
export type DictionaryTier = 'root' | 'fiction' | 'generic' | 'custom';

export function tierOf(id: string): DictionaryTier {
  const kind = kindOf(id);
  if (kind !== 'patterns' && kind !== 'properNouns') return 'root';
  if (id === kind) return 'root';
  const suffix = id.slice(kind.length + 1); // after "patterns-" / "properNouns-"
  if (suffix.startsWith('f_')) return 'fiction';
  if (suffix.startsWith('_')) return 'generic';
  return 'custom';
}

const ROOT_DISPLAY_ORDER: readonly string[] = [
  'properNouns',
  'phrases',
  'patterns',
  'characters',
  'conversion',
  'punctuation',
];

/**
 * The one order a picker lists dictionary ids in, `first` ahead of all when given (GLOSSARY.md
 * "Dictionary display order"). `Object.keys(dictionaries)` is in disk order, so every picker goes
 * through this.
 */
export function inDisplayOrder(ids: readonly string[], first?: string): string[] {
  const rank = (id: string): number => {
    if (id === first) return -1;
    const root = ROOT_DISPLAY_ORDER.indexOf(id);
    return root === -1 ? ROOT_DISPLAY_ORDER.length : root;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** For building or stripping an id; to test for one, use `isFictionProperNounsId`. */
export const FICTION_PROPER_NOUNS_PREFIX = 'properNouns-f_';

export function isFictionProperNounsId(id: string): boolean {
  return kindOf(id) === 'properNouns' && tierOf(id) === 'fiction';
}

/** The tiers whose dictionaries come as a proper-nouns and patterns pair (ADR-027 for fiction,
 * ADR-048 for generic). */
const PAIRED_TIERS: readonly DictionaryTier[] = ['fiction', 'generic'];

export function hasPairedPatterns(id: string): boolean {
  return kindOf(id) === 'properNouns' && PAIRED_TIERS.includes(tierOf(id));
}

export function isPairedPatternsId(id: string): boolean {
  return kindOf(id) === 'patterns' && PAIRED_TIERS.includes(tierOf(id));
}

/** `properNouns-f_X` → `patterns-f_X`. The caller has checked `hasPairedPatterns`. */
export function toPatternsId(properNounsId: string): string {
  return 'patterns-' + properNounsId.slice('properNouns-'.length);
}

/**
 * The id after a promotion (`properNouns-f_X` → `properNouns-_X`) or a demotion (back). `null` for
 * root and custom, which have no other tier to move to.
 */
export function otherPairedTierId(properNounsId: string): string | null {
  if (!hasPairedPatterns(properNounsId)) return null;
  const name = properNounsId.slice('properNouns-'.length);
  return isFictionProperNounsId(properNounsId)
    ? `properNouns-_${name.slice('f_'.length)}`
    : `${FICTION_PROPER_NOUNS_PREFIX}${name.slice('_'.length)}`;
}

/** `patterns-f_X` → `properNouns-f_X`. The caller has checked `isPairedPatternsId`. */
export function toProperNounsId(patternsId: string): string {
  return 'properNouns-' + patternsId.slice('patterns-'.length);
}

/** The inverse of `toProperNounsDictionaryId`: `properNouns-f_X` → `f_X`, `patterns-_Theme` →
 * `_Theme`. A root id has no name of its own and comes back unchanged. */
export function bareNameOf(id: string): string {
  const kind = kindOf(id);
  if ((kind !== 'patterns' && kind !== 'properNouns') || tierOf(id) === 'root') return id;
  return id.slice(kind.length + 1);
}

/** From a name as typed. The result may still be no valid id: `dictionaryNameProblem` checks it. */
export function toProperNounsDictionaryId(rawName: string): string {
  return `properNouns-${rawName.trim().replace(/\s+/g, '')}`;
}

/** The limit of Rust's `validate_dictionary_id`, which counts the whole id, prefix included. */
export const MAX_DICTIONARY_ID_LENGTH = 100;

export const MAX_DICTIONARY_NAME_LENGTH = MAX_DICTIONARY_ID_LENGTH - 'properNouns-'.length;

const VALID_DICTIONARY_ID = /^[a-zA-Z0-9_.-]+$/;

/**
 * The product rule, narrower on purpose than Rust's `validate_dictionary_id`, which only blocks
 * what is unsafe and so also accepts `properNouns-Tạpđồ`. Rust must not tighten to match: it would
 * stop listing a file already on disk (ADR-060, addendum 2026-10-03). `dictionary_id_rules.json`
 * holds the two to "every id this accepts, Rust accepts".
 */
export function isValidDictionaryId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length <= MAX_DICTIONARY_ID_LENGTH &&
    VALID_DICTIONARY_ID.test(id) &&
    !id.includes('..')
  );
}

/** What is wrong with a typed name, worded for the form, or `null`. It checks the id the name would
 * become, so the form refuses what the IPC wrapper would refuse later with a less helpful message. */
export function dictionaryNameProblem(rawName: string): string | null {
  const id = toProperNounsDictionaryId(rawName);
  if (id.length > MAX_DICTIONARY_ID_LENGTH) {
    return `Keep the name to ${MAX_DICTIONARY_NAME_LENGTH} characters or fewer`;
  }
  if (id.includes('..')) return "A name cannot contain '..'";
  if (!VALID_DICTIONARY_ID.test(id)) {
    return 'Use only letters A-Z (no accents), digits, and _ . - in the name';
  }
  return null;
}

/**
 * What an entry of a dictionary's kind can carry (GLOSSARY.md "Entry capabilities").
 *
 * - `variableFlag`: the VAR flag (`allowAsPatternVariable`). `'always'` on for proper nouns, which
 *   fill pattern variables by design.
 * - `semantic`: the semantic type. `'whenVariable'`: only once VAR is on, since the type only
 *   matters when the entry fills a variable.
 * - `variableTypes`: which types each variable (X/Y) accepts.
 */
export interface EntryCapabilities {
  variableFlag: 'toggle' | 'always' | 'none';
  semantic: 'always' | 'whenVariable' | 'none';
  variableTypes: boolean;
}

const KIND_CAPABILITIES: Record<DictionaryKind, EntryCapabilities> = {
  patterns: { variableFlag: 'toggle', semantic: 'whenVariable', variableTypes: true },
  phrases: { variableFlag: 'toggle', semantic: 'whenVariable', variableTypes: false },
  properNouns: { variableFlag: 'always', semantic: 'always', variableTypes: false },
  lookupTable: { variableFlag: 'none', semantic: 'none', variableTypes: false },
};

export function entryCapabilities(id: string): EntryCapabilities {
  return KIND_CAPABILITIES[kindOf(id)];
}

/** Whether the semantic type can be edited. One hidden by `'whenVariable'` is still saved, and
 * reappears when VAR is turned on. */
export function showsSemanticType(id: string, allowAsPatternVariable: boolean): boolean {
  const { semantic } = entryCapabilities(id);
  return semantic === 'always' || (semantic === 'whenVariable' && allowAsPatternVariable);
}

/**
 * The dictionaries an entry may move between are those of its own shape. A pattern template (`X的Y`)
 * in `phrases` would be a literal phrase matching the letters X and Y, and an entry object in a
 * lookup table would break that table's string-only format (`src/components/dictionary/CLAUDE.md`).
 */
export type MoveFamily = 'patterns' | 'lexical';

export function getMoveFamily(id: string): MoveFamily | null {
  switch (kindOf(id)) {
    case 'patterns':
      return 'patterns';
    case 'phrases':
    case 'properNouns':
      return 'lexical';
    case 'lookupTable':
      return null;
  }
}

/** The Move dialog's list and the move itself both ask this, so the list offers no dictionary the
 * move would refuse as the wrong kind. */
export function canMoveBetween(sourceId: string, targetId: string): boolean {
  if (sourceId === targetId) return false;
  const family = getMoveFamily(sourceId);
  return family !== null && family === getMoveFamily(targetId);
}

/** A dictionary's new id. A renamed pair is two of them, the patterns half included. */
export type DictionaryRename = readonly [from: string, to: string];

export function renamedId(id: string, renames: readonly DictionaryRename[]): string {
  return renames.find(([from]) => from === id)?.[1] ?? id;
}

/** Decided by the fiction tier alone: leaving it is a promotion, entering it a demotion. */
export type RenameKind = 'rename' | 'promote' | 'demote';

export function renameKind(oldId: string, newId: string): RenameKind {
  const wasFiction = tierOf(oldId) === 'fiction';
  const isFiction = tierOf(newId) === 'fiction';
  if (wasFiction && !isFiction) return 'promote';
  if (!wasFiction && isFiction) return 'demote';
  return 'rename';
}

/** The patterns half's id changes too when `oldId` has one: which halves move is the old id's
 * question, as in Rust's rename. */
export function renamesOf(oldId: string, newId: string): DictionaryRename[] {
  return hasPairedPatterns(oldId)
    ? [
        [oldId, newId],
        [toPatternsId(oldId), toPatternsId(newId)],
      ]
    : [[oldId, newId]];
}
