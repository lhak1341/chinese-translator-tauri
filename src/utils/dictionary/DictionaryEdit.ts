/**
 * A Dictionary Edit: one change to user dictionaries, described as data (GLOSSARY.md
 * "Dictionary Edit", ADR-052).
 *
 * Every change records the value it replaced (`before`) as well as the value it writes
 * (`after`), with `undefined` meaning "key absent". That is what makes undo exact: the
 * inverse of an edit is the same changes with `before` and `after` swapped, so an Add over an
 * existing key, a rename onto an existing key and a move into a dictionary already holding
 * the key all restore what they overwrote.
 *
 * Pure: plans read the dictionaries they are given and never write. Committing (sort, save,
 * history, engine invalidation) is `commitEdit` in `src/components/dictionary/EditCommitter.ts`.
 */

import type {
  DictionaryData,
  DictionaryEntryMetadata,
  DictionaryEntryValue,
} from '../../types/DictionaryTypes';
import {
  canMoveBetween,
  entryCapabilities,
  getMoveFamily,
  isLookupTableDict,
} from './DictionaryIdClassifier';
import { sanitizeDictionaryEntry } from './DictionaryEntrySanitizer';
import { validatePersistEntry } from './PersistTimeValidator';
import { entryFields } from './EntryValue';

type StoredValue = DictionaryEntryValue | string;
export type Dictionaries = Record<string, DictionaryData>;

export interface EntryChange {
  dictionaryId: string;
  key: string;
  /** The value before the edit; `undefined` = the key was absent. */
  before: StoredValue | undefined;
  /** The value after the edit; `undefined` = the key is removed. */
  after: StoredValue | undefined;
}

/** One entry, named by the dictionary that holds it and its key. */
export interface EntryRef {
  dictionaryId: string;
  key: string;
}

/** A string naming one entry, for a `Map` key or a React key. One-to-one, since a dictionary id
 * holds no `:` (`isValidDictionaryId`) and any source text is allowed after it; never parsed
 * back, so it has no failure path. */
export function entryRefKey(ref: EntryRef): string {
  return `${ref.dictionaryId}:${ref.key}`;
}

/** An entry a plan overwrote with a different one: an Add over it, a rename or a move onto it.
 * An edit in place replaces nothing, which the changes alone cannot tell apart, so plans say it. */
export interface ReplacedEntry extends EntryRef {
  before: StoredValue;
}

/** What the edit did, for the caller's message. Plans set it; `invert` keeps it. */
export type EditOutcome =
  | { kind: 'added'; replaced: ReplacedEntry[] }
  /** `count` entries were written; `unchanged` ones were already stored as they are. */
  | { kind: 'addedAll'; count: number; unchanged: number; replaced: ReplacedEntry[] }
  | { kind: 'updated'; replaced: ReplacedEntry[] }
  | { kind: 'deleted'; count: number; missing: EntryRef[] }
  | { kind: 'moved'; count: number; missing: string[]; replaced: ReplacedEntry[] }
  /** A gather or a consolidation: `count` copies now live as one entry each in `targetId`. */
  | { kind: 'gathered'; count: number; targetId: string };

export interface DictionaryEdit {
  changes: EntryChange[];
  outcome: EditOutcome;
}

/** A request that cannot be planned against the current dictionaries. */
export interface InvalidPlan {
  invalid: string;
  /** Set when the plan failed because this dictionary is not in memory — which is also how
   * an unread dictionary looks, so the committer can say which it was. */
  missingDictionaryId?: string;
}

export type PlanResult = DictionaryEdit | InvalidPlan;

export function isInvalidPlan(result: PlanResult): result is InvalidPlan {
  return 'invalid' in result;
}

function missingDictionary(dictionaryId: string): InvalidPlan {
  return {
    invalid: `Dictionary '${dictionaryId}' does not exist`,
    missingDictionaryId: dictionaryId,
  };
}

/**
 * The key and stored value a write request becomes: sanitized, checked against the
 * dictionary's entry rules (PersistTimeValidator), then shaped for its kind: an object for
 * complex-entry dictionaries, a plain string for lookup tables (which drop `metadata`).
 * Every plan that writes a value goes through here, so no caller can skip a rule. A failed
 * rule wins over a missing dictionary, as it did when the hook ran these first.
 */
function prepareEntry(
  dictionaryId: string,
  source: string,
  translation: string,
  metadata: DictionaryEntryMetadata
): InvalidPlan | { key: string; value: StoredValue } {
  const clean = sanitizeDictionaryEntry(source, translation);
  const error = validatePersistEntry(dictionaryId, clean.source, clean.translation);
  if (error) return { invalid: error };
  if (isLookupTableDict(dictionaryId)) return { key: clean.source, value: clean.translation };
  const value: DictionaryEntryValue = {
    translation: clean.translation,
    allowAsPatternVariable: metadata.allowAsPatternVariable ?? false,
  };
  if (metadata.semanticType) value.semanticType = metadata.semanticType;
  if (metadata.allowedVariableTypes) value.allowedVariableTypes = metadata.allowedVariableTypes;
  return { key: clean.source, value };
}

/** Collects a plan's changes. An entry that would be stored as it already is makes no change, so
 * an edit that changes nothing saves nothing and leaves undo alone (`commitEdit`). */
function planChanges(dicts: Dictionaries) {
  const changes: EntryChange[] = [];
  const replaced: ReplacedEntry[] = [];
  /** Returns whether the entry changes. */
  const change = (dictionaryId: string, key: string, after: StoredValue | undefined): boolean => {
    const before = dicts[dictionaryId][key];
    if (sameEntryValue(before, after)) return false;
    changes.push({ dictionaryId, key, before, after });
    return true;
  };
  /** `change` for an entry landing on a key that is not its own: what was there is replaced. */
  const land = (dictionaryId: string, key: string, after: StoredValue): boolean => {
    const before = dicts[dictionaryId][key];
    if (!change(dictionaryId, key, after)) return false;
    if (before !== undefined) replaced.push({ dictionaryId, key, before });
    return true;
  };
  return { changes, replaced, change, land };
}

/** Writes the entry at its sanitized `source`, over whatever is there. */
export function planAdd(
  dicts: Dictionaries,
  dictionaryId: string,
  source: string,
  translation: string,
  metadata: DictionaryEntryMetadata = {}
): PlanResult {
  const entry = prepareEntry(dictionaryId, source, translation, metadata);
  if ('invalid' in entry) return entry;
  if (!dicts[dictionaryId]) return missingDictionary(dictionaryId);
  const { changes, replaced, land } = planChanges(dicts);
  land(dictionaryId, entry.key, entry.value);
  return { changes, outcome: { kind: 'added', replaced } };
}

/** One entry of a batch add: where it goes and what it is. */
export interface NewEntry {
  dictionaryId: string;
  source: string;
  translation: string;
  metadata?: DictionaryEntryMetadata;
}

/** Writes each entry into its own dictionary as one edit. All or nothing: an entry the
 * dictionary's rules refuse (the message names its source) or a dictionary not in memory makes
 * the whole plan invalid. A repeated dictionary and key is written once, the first winning. */
export function planAddAll(dicts: Dictionaries, entries: NewEntry[]): PlanResult {
  const { changes, replaced, land } = planChanges(dicts);
  const seen = new Set<string>();
  let unchanged = 0;
  for (const { dictionaryId, source, translation, metadata = {} } of entries) {
    const entry = prepareEntry(dictionaryId, source, translation, metadata);
    if ('invalid' in entry) return { invalid: `'${source}': ${entry.invalid}` };
    if (!dicts[dictionaryId]) return missingDictionary(dictionaryId);
    const id = JSON.stringify([dictionaryId, entry.key]);
    if (seen.has(id)) continue;
    seen.add(id);
    if (!land(dictionaryId, entry.key, entry.value)) unchanged++;
  }
  return { changes, outcome: { kind: 'addedAll', count: changes.length, unchanged, replaced } };
}

/** Replaces the entry at `oldKey` with the entry at the sanitized `newSource`. A rename onto
 * an existing key overwrites it, which `outcome.replaced` says. */
export function planUpdate(
  dicts: Dictionaries,
  dictionaryId: string,
  oldKey: string,
  newSource: string,
  translation: string,
  metadata: DictionaryEntryMetadata = {}
): PlanResult {
  const entry = prepareEntry(dictionaryId, newSource, translation, metadata);
  if ('invalid' in entry) return entry;
  if (!dicts[dictionaryId]) return missingDictionary(dictionaryId);
  const { key: newKey, value } = entry;
  const { changes, replaced, change, land } = planChanges(dicts);
  if (oldKey === newKey) {
    change(dictionaryId, newKey, value);
  } else {
    change(dictionaryId, oldKey, undefined);
    land(dictionaryId, newKey, value);
  }
  return { changes, outcome: { kind: 'updated', replaced } };
}

/** Removes each present entry, in any number of dictionaries, as one edit; absent ones are
 * reported in `outcome.missing`. A target in a dictionary not in memory makes the whole plan
 * invalid, so nothing is deleted. */
export function planDelete(dicts: Dictionaries, targets: EntryRef[]): PlanResult {
  const changes: EntryChange[] = [];
  const missing: EntryRef[] = [];
  const seen = new Set<string>();
  for (const { dictionaryId, key } of targets) {
    const dict = dicts[dictionaryId];
    if (!dict) return missingDictionary(dictionaryId);
    const id = JSON.stringify([dictionaryId, key]);
    if (seen.has(id)) continue;
    seen.add(id);
    if (dict[key] === undefined) missing.push({ dictionaryId, key });
    else changes.push({ dictionaryId, key, before: dict[key], after: undefined });
  }
  return { changes, outcome: { kind: 'deleted', count: changes.length, missing } };
}

/** The value a move writes into `toId`. Verbatim, except out of a dictionary where every entry
 * fills pattern variables (proper nouns) into one where the VAR flag decides (`phrases`): there
 * the flag is turned on, since the stored one was never read and is almost always `false`.
 * The source side keeps the original value, so undo restores it exactly. */
export function movedValue(fromId: string, toId: string, value: StoredValue): StoredValue {
  const fromAlways = entryCapabilities(fromId).variableFlag === 'always';
  const toToggle = entryCapabilities(toId).variableFlag === 'toggle';
  if (!fromAlways || !toToggle) return value;
  return typeof value === 'string'
    ? { translation: value, allowAsPatternVariable: true }
    : { ...value, allowAsPatternVariable: true };
}

/** Moves each present key from `fromId` to `toId`, overwriting the target's value if it has
 * one (`outcome.replaced`); absent keys are reported in `outcome.missing`. The value written is
 * `movedValue`'s. */
export function planMove(
  dicts: Dictionaries,
  fromId: string,
  toId: string,
  keys: string[]
): PlanResult {
  const from = dicts[fromId];
  const to = dicts[toId];
  if (!from) {
    return { invalid: `Source dictionary '${fromId}' does not exist`, missingDictionaryId: fromId };
  }
  if (!to) {
    return { invalid: `Target dictionary '${toId}' does not exist`, missingDictionaryId: toId };
  }
  if (!canMoveBetween(fromId, toId)) {
    return {
      invalid: `Cannot move entries from '${fromId}' to '${toId}' — incompatible dictionary types`,
    };
  }
  const { changes, replaced, change, land } = planChanges(dicts);
  const missing: string[] = [];
  let count = 0;
  for (const key of new Set(keys)) {
    const value = from[key];
    if (value === undefined) {
      missing.push(key);
      continue;
    }
    change(fromId, key, undefined);
    land(toId, key, movedValue(fromId, toId, value));
    count++;
  }
  return { changes, outcome: { kind: 'moved', count, missing, replaced } };
}

/** How one source of a gather lands in its target (GLOSSARY.md "Gather", "Consolidation"). */
export type GatherResolution =
  /** The survivor, possibly edited: validated and written like an Add. */
  | { kind: 'write'; translation: string; metadata: DictionaryEntryMetadata }
  /** The target's own entry stays as it is; the incoming copies are deleted. */
  | { kind: 'keepTarget' };

/**
 * A gather (GLOSSARY.md "Gather"), of which a consolidation is the one-source case: every
 * `moved` copy outside `targetId` is deleted and each source ends as one entry in the target,
 * all as one edit, so one undo restores every copy.
 *
 * A source with a resolution lands as it says; one without lands only if it is unambiguous
 * (a single incoming copy and nothing in the target), verbatim but for `movedValue`'s rule.
 * Anything else is an unresolved collision and makes the plan invalid. The selection must stay
 * inside one move family (`getMoveFamily`), the target's.
 */
export function planGather(
  dicts: Dictionaries,
  moved: readonly EntryRef[],
  targetId: string,
  resolutions: Readonly<Record<string, GatherResolution>> = {}
): PlanResult {
  const to = dicts[targetId];
  if (!to) return missingDictionary(targetId);
  const family = getMoveFamily(targetId);
  if (family === null) {
    return { invalid: `Cannot gather entries into '${targetId}': it holds no movable entries` };
  }

  const bySource = new Map<string, EntryRef[]>();
  const seen = new Set<string>();
  for (const ref of moved) {
    const dict = dicts[ref.dictionaryId];
    if (!dict) return missingDictionary(ref.dictionaryId);
    if (getMoveFamily(ref.dictionaryId) !== family) {
      return {
        invalid: `Cannot gather '${ref.dictionaryId}' into '${targetId}': the selection spans two move families`,
      };
    }
    if (dict[ref.key] === undefined) {
      return { invalid: `Entry '${ref.key}' does not exist in '${ref.dictionaryId}'` };
    }
    const id = entryRefKey(ref);
    if (seen.has(id)) continue;
    seen.add(id);
    const refs = bySource.get(ref.key);
    if (refs) refs.push(ref);
    else bySource.set(ref.key, [ref]);
  }

  const { changes, change } = planChanges(dicts);

  for (const [key, refs] of bySource) {
    const incoming = refs.filter((ref) => ref.dictionaryId !== targetId);
    const resolution = resolutions[key];
    let written: StoredValue | undefined;
    if (resolution?.kind === 'write') {
      const entry = prepareEntry(targetId, key, resolution.translation, resolution.metadata);
      if ('invalid' in entry) return { invalid: `'${key}': ${entry.invalid}` };
      // The source is the group's identity; a survivor never renames it.
      if (entry.key !== key) return { invalid: `'${key}': the survivor would change its source` };
      written = entry.value;
    } else if (resolution?.kind === 'keepTarget') {
      if (to[key] === undefined)
        return { invalid: `'${key}': '${targetId}' holds no entry to keep` };
    } else if (incoming.length === 1 && to[key] === undefined) {
      const [only] = incoming;
      written = movedValue(only.dictionaryId, targetId, dicts[only.dictionaryId][key]);
    } else if (incoming.length > 0) {
      return { invalid: `'${key}': a collision is not resolved` };
    }
    for (const ref of incoming) change(ref.dictionaryId, key, undefined);
    if (written !== undefined) change(targetId, key, written);
  }

  return { changes, outcome: { kind: 'gathered', count: seen.size, targetId } };
}

/** What a plan replaces (`outcome.replaced`), so a preview and the commit cannot disagree. Empty
 * for an invalid plan, and for a gather, whose conflicts are settled on screen first. */
export function replacedBy(plan: PlanResult): ReplacedEntry[] {
  return !isInvalidPlan(plan) && 'replaced' in plan.outcome ? plan.outcome.replaced : [];
}

/** The edit that undoes `edit`. */
export function invert(edit: DictionaryEdit): DictionaryEdit {
  return {
    changes: edit.changes
      .slice()
      .reverse()
      .map((c) => ({ ...c, before: c.after, after: c.before })),
    outcome: edit.outcome,
  };
}

/** The dictionaries an edit touches, in first-touched order. */
export function touchedDictionaries(edit: DictionaryEdit): string[] {
  return [...new Set(edit.changes.map((c) => c.dictionaryId))];
}

/** `dicts` with `edit` applied. Only touched dictionaries are copied; key order inside them is
 * not meaningful (the committer sorts). */
export function applyEdit(dicts: Dictionaries, edit: DictionaryEdit): Dictionaries {
  const next: Dictionaries = { ...dicts };
  for (const id of touchedDictionaries(edit)) next[id] = { ...dicts[id] };
  for (const { dictionaryId, key, after } of edit.changes) {
    if (after === undefined) delete next[dictionaryId][key];
    else next[dictionaryId][key] = after;
  }
  return next;
}

function sameStringLists(a: Record<string, string[]>, b: Record<string, string[]>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = a[k];
    const y = b[k];
    return y !== undefined && x.length === y.length && x.every((v, i) => v === y[i]);
  });
}

/** Whether two stored values hold the same entry, field by field. A reload builds new objects
 * with the same data, so reference equality is not enough. */
export function sameEntryValue(a: StoredValue | undefined, b: StoredValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (typeof a === 'string' || typeof b === 'string') return a === b;
  const x = entryFields(a);
  const y = entryFields(b);
  return (
    x.translation === y.translation &&
    x.allowAsPatternVariable === y.allowAsPatternVariable &&
    x.semanticType === y.semanticType &&
    sameStringLists(x.allowedVariableTypes, y.allowedVariableTypes)
  );
}

/** Keys whose current value is no longer what `edit` expects to replace — something else
 * changed them since the edit was planned. A key in a dictionary that no longer exists counts
 * as changed. Empty means the edit can be applied exactly. */
export function changedKeys(edit: DictionaryEdit, dicts: Dictionaries): string[] {
  const changed: string[] = [];
  for (const { dictionaryId, key, before } of edit.changes) {
    const dict = dicts[dictionaryId];
    if (!dict || !sameEntryValue(dict[key], before)) changed.push(key);
  }
  return [...new Set(changed)];
}
