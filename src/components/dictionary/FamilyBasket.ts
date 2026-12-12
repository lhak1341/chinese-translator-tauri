/**
 * One move family's share of the Basket (GLOSSARY.md "Basket"): what the user did in that
 * family, kept for the session. The workspace holds one per family and replaces it whole; every
 * transition that resets more than one field is a function here, beside the fields, so a field
 * added later is in front of each one.
 */
import { renamedId, type DictionaryRename } from '../../utils/dictionary/DictionaryIdClassifier';
import { entryRefKey, type EntryRef } from '../../utils/dictionary/DictionaryEdit';
import { NO_BASKET_FILTERS, type BasketFilters } from '../../utils/dictionary/BasketSearch';
import {
  choiceAfterRename,
  NO_CHOICE,
  type CardCopy,
  type SurvivorChoice,
} from '../../utils/dictionary/SurvivorChoice';

/** What the user did on one conflict's card. Kept per family and source; dropped when the
 * target changes and after a gather. */
export interface ConflictState extends SurvivorChoice {
  /** The copies (`copySetKey`) the user decided over by picking a survivor or accepting the
   * card, or `null`. A copy added or gone since reopens the conflict: it was not decided. */
  decidedOver: string | null;
}

export const FRESH_CONFLICT: ConflictState = { ...NO_CHOICE, decidedOver: null };

/** The copies a conflict decision was made over, as one string. */
export function copySetKey(copies: readonly CardCopy[]): string {
  return copies.map((copy) => copy.dictionaryId).join('\t');
}

/** A `copySetKey` over the same copies, under their dictionaries' new ids. */
function copySetAfterRename(key: string, renames: readonly DictionaryRename[]): string {
  return key
    .split('\t')
    .map((id) => renamedId(id, renames))
    .join('\t');
}

/** Never changed in place: each write builds a new one. */
export interface FamilyBasket {
  /** The basket, in the order added, by `entryRefKey`. */
  readonly refs: ReadonlyMap<string, EntryRef>;
  /** The search's filters: dictionary chips, active, VAR and types. */
  readonly filters: BasketFilters;
  /** The gather's target, or `null`. */
  readonly target: string | null;
  /** A target picked through "Create …": the proper-nouns id Gather creates. The picker offers
   * one only for an id that does not exist, so no rename maps it; `renamed` carries it anyway. */
  readonly pendingCreate: string | null;
  /** The "Not in target" filter. */
  readonly notInTarget: boolean;
  /** The conflict decisions, by source. */
  readonly conflicts: ReadonlyMap<string, ConflictState>;
  /** The Gather's "keep them" tick: back on when the target changes. */
  readonly keep: boolean;
}

export const EMPTY_FAMILY_BASKET: FamilyBasket = {
  refs: new Map(),
  filters: NO_BASKET_FILTERS,
  target: null,
  pendingCreate: null,
  notInTarget: false,
  conflicts: new Map(),
  keep: true,
};

/** The same basket under the renamed dictionaries' new ids, in every field that holds one. */
export function renamed(basket: FamilyBasket, renames: readonly DictionaryRename[]): FamilyBasket {
  const id = (of: string): string => renamedId(of, renames);
  const refs = new Map<string, EntryRef>();
  for (const ref of basket.refs.values()) {
    const next = { ...ref, dictionaryId: id(ref.dictionaryId) };
    refs.set(entryRefKey(next), next);
  }
  const conflicts = new Map<string, ConflictState>();
  for (const [source, state] of basket.conflicts) {
    conflicts.set(source, {
      ...choiceAfterRename(state, renames),
      decidedOver: state.decidedOver && copySetAfterRename(state.decidedOver, renames),
    });
  }
  return {
    ...basket,
    refs,
    filters: { ...basket.filters, dictionaries: new Set([...basket.filters.dictionaries].map(id)) },
    target: basket.target === null ? null : id(basket.target),
    pendingCreate: basket.pendingCreate === null ? null : id(basket.pendingCreate),
    conflicts,
  };
}

/**
 * The basket with `target` picked. A new target hides what it already holds: those sources are
 * merges into it, which the user opts back into by turning the filter off. It also turns "keep
 * them" back on and drops the conflict decisions. Picking the same target again changes only
 * `pendingCreate`, and leaves the filter as the user set it.
 */
export function retargeted(
  basket: FamilyBasket,
  target: string,
  pendingCreate: string | null
): FamilyBasket {
  if (basket.target === target) return { ...basket, pendingCreate };
  return { ...basket, target, pendingCreate, keep: true, notInTarget: true, conflicts: new Map() };
}

/** The basket after a gather of `moved` landed: those refs leave it, and so do the decisions. */
export function landed(basket: FamilyBasket, moved: readonly EntryRef[]): FamilyBasket {
  const refs = new Map(basket.refs);
  for (const ref of moved) refs.delete(entryRefKey(ref));
  return { ...basket, refs, conflicts: new Map() };
}

/** The basket with every filter off, "Not in target" included. */
export function filtersCleared(basket: FamilyBasket): FamilyBasket {
  return { ...basket, filters: NO_BASKET_FILTERS, notInTarget: false };
}
