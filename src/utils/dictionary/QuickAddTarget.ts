import {
  hasPairedPatterns,
  inDisplayOrder,
  isPairedPatternsId,
  isProperNounsDict,
  tierOf,
  toPatternsId,
  toProperNounsId,
} from './DictionaryIdClassifier';
import { loadAppConfig } from '../appConfig';
import { logger } from '../logger';

/**
 * Which dictionary Cmd-5 (proper noun) and Cmd-6 (structural pattern) mean, one rule for every
 * surface (GLOSSARY.md "Quick-add target"). It reads a quick-add view, never config directly: config
 * can still name the previous book's dictionary, and `quickAddViewForBinding` puts the open book's
 * in its place.
 */

export type QuickAddKind = 'properNoun' | 'structuralPattern';

export interface QuickAddView {
  defaultQuickAddDictionary: string | null;
  activeProperNouns: string[];
}

export type QuickAddTarget =
  | { kind: 'open'; dictionaryId: string }
  /** `pairMissing`: the patterns file is gone. `unread`: it is there but failed to load
   * (GLOSSARY.md "Unread dictionary") — the fix is to Reload, and to repair the file if that fails. */
  | { kind: 'none'; reason: 'pairMissing' | 'unread'; patternsId: string };

/** Fallback order when the default is unusable. Root is not in it: it is the last resort, when this
 * order finds nothing. */
const TIER_RANK = { fiction: 0, custom: 1, generic: 2 } as const;

function byTier(a: string, b: string): number {
  const rank =
    TIER_RANK[tierOf(a) as keyof typeof TIER_RANK] - TIER_RANK[tierOf(b) as keyof typeof TIER_RANK];
  return rank !== 0 ? rank : a.localeCompare(b);
}

function firstByTier(activeProperNouns: readonly string[]): string | undefined {
  return activeProperNouns
    .filter((id) => isProperNounsDict(id) && tierOf(id) !== 'root')
    .sort(byTier)[0];
}

export function quickAddTarget(
  kind: QuickAddKind,
  view: QuickAddView | null,
  dictionaries: { [key: string]: unknown },
  unreadDictionaryIds: readonly string[] = []
): QuickAddTarget {
  const def = view?.defaultQuickAddDictionary;
  const defActive = def && view.activeProperNouns.includes(def) ? def : undefined;

  if (kind === 'properNoun') {
    return {
      kind: 'open',
      dictionaryId: defActive ?? (view && firstByTier(view.activeProperNouns)) ?? 'properNouns',
    };
  }

  // Cmd-6 mirrors Cmd-5 (ADR-048), except that a default with no pair (custom) counts as no default.
  const owner =
    defActive && (defActive === 'properNouns' || hasPairedPatterns(defActive))
      ? defActive
      : view && firstByTier(view.activeProperNouns.filter(hasPairedPatterns));
  if (!owner || owner === 'properNouns') return { kind: 'open', dictionaryId: 'patterns' };
  // A missing patterns half is a repair to report, not something to route around. An unread one is
  // absent from `dictionaries` too, but the file is there: say so, or the user goes looking for a
  // deleted file.
  const patternsId = toPatternsId(owner);
  if (dictionaries[patternsId] !== undefined) return { kind: 'open', dictionaryId: patternsId };
  const reason = unreadDictionaryIds.includes(patternsId) ? 'unread' : 'pairMissing';
  return { kind: 'none', reason, patternsId };
}

/**
 * Whether translations read `id`. `activeProperNouns` is the list as the open book's binding implies
 * it; a paired patterns dictionary follows its proper-nouns half, and the other kinds are always
 * read.
 */
export function isActiveDictionary(activeProperNouns: readonly string[], id: string): boolean {
  if (isPairedPatternsId(id)) return activeProperNouns.includes(toProperNounsId(id));
  return !isProperNounsDict(id) || activeProperNouns.includes(id);
}

/** What the Add form's dropdown offers (GLOSSARY.md "Quick-add target"). `opened` is always a choice,
 * so a fallback target is never missing from its own dropdown. */
export function quickAddChoices(
  view: QuickAddView | null,
  dictionaryIds: readonly string[],
  opened: string
): string[] {
  const active = view?.activeProperNouns ?? [];
  return inDisplayOrder(
    dictionaryIds.filter((id) => id === opened || isActiveDictionary(active, id))
  );
}

export interface QuickAddShortlist {
  kind: QuickAddKind;
  ids: string[];
}

/**
 * The dictionaries a Cmd-3 (`properNoun`) or Cmd-4 (`structuralPattern`) Add can switch between
 * without the dropdown. Fiction is left out: Cmd-5 and Cmd-6 already reach it. For
 * `structuralPattern` a custom dictionary (no pair) drops out, and so does a pair whose patterns file
 * is not loaded.
 */
export function quickAddShortlist(
  kind: QuickAddKind,
  view: QuickAddView | null,
  dictionaries: { [key: string]: unknown }
): QuickAddShortlist {
  const nonFiction = [...new Set(view?.activeProperNouns ?? [])]
    .filter((id) => isProperNounsDict(id) && tierOf(id) !== 'root' && tierOf(id) !== 'fiction')
    .sort(byTier);
  if (kind === 'properNoun') return { kind, ids: ['properNouns', ...nonFiction] };
  const patternsIds = nonFiction
    .filter(hasPairedPatterns)
    .map(toPatternsId)
    .filter((id) => dictionaries[id] !== undefined);
  return { kind, ids: ['patterns', ...patternsIds] };
}

export function quickAddMissMessage(miss: Extract<QuickAddTarget, { kind: 'none' }>): string {
  if (miss.reason === 'unread') {
    return `Couldn't read the structural pattern dictionary ${miss.patternsId}. Reload it; if that fails, fix the file first.`;
  }
  return `The structural pattern dictionary ${miss.patternsId} is missing`;
}

/** `null` when config could not be read, which is logged: an Add still opens, without config's
 * dictionaries. */
export async function loadQuickAddConfig(): Promise<QuickAddView | null> {
  try {
    const config = await loadAppConfig();
    return {
      defaultQuickAddDictionary: config.ui.defaultQuickAddDictionary ?? null,
      activeProperNouns: config.engine.activeProperNouns,
    };
  } catch (cause) {
    logger.error('Failed to load config for a quick-add:', cause);
    return null;
  }
}
