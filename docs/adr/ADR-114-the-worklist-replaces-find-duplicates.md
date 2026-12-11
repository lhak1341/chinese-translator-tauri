# ADR-114: The Worklist Replaces Find Duplicates

**Status:** Decided
**Date:** 2026-11-29
**Supersedes:** [ADR-113](./ADR-113-skip-splitting-the-duplicate-view.md)

## Context

ADR-113 kept Find Duplicates as a mode of the Dictionary tab's table (one `showDuplicatesMode` flag branching in `DictionaryManager`, `EnhancedVirtualizedDictionaryTable`, `DictionaryTableView` and `useDictionaryEntryFilter`) and named when to revisit: a duplicate-view feature that filter or selection behaviour `useDictionaryEntryFilter`/`useEntrySelection` cannot express.

Consolidation (GLOSSARY.md "Consolidation", spec #63, ticket #66) is that feature. Resolving a duplicate group means choosing which copies take part, which copy survives (edited if needed) and the dictionary it lives in, then committing all of it as one Dictionary Edit. The table's row selection holds entries, not a group's survivor, its fields or its home, and Find Duplicates' filters drop whole groups by tier or translation, not by the _Differs_ comparison or per-novel status the Worklist (#65) already classifies.

## Decision

Delete Find Duplicates and every duplicate-mode branch. The cross-dictionary workspace's Worklist is the one place to resolve duplicates:

- **One plan.** `planGather` (`DictionaryEdit.ts`) takes the dictionaries, the moved `EntryRef`s, a target and a resolution per source, and returns one `DictionaryEdit` (outcome `gathered`): every incoming copy deleted, the survivor written to the target, the target's own entry kept when that is the resolution. A written survivor goes through the same sanitize → `validatePersistEntry` path as `planAdd`; a selection spanning two move families is refused; an unresolved source with one incoming copy moves through `movedValue`, the #61 rule `planMove` uses. The Basket's gather will commit the same plan.
- **The workspace owns the card.** `CrossDictionaryWorkspace.ts` keeps what the user did on the card (ticks, survivor, edits, home) and derives the rest: the survivor as the home's kind holds it, the "differs" marks (`differingFields`, the comparison behind _Differs_), the plan. Enter commits it through the Dictionary Store, recorded in history, so one Cmd+Z restores every copy.
- **Planned against what the card shows.** The plan is built from the dictionaries the card was built from, so a commit queued behind an edit to one of its copies is refused with the changed keys named instead of overwriting it.

## Reasoning

- **ADR-113's revisit clause is met.** Its objection was that a split moved branches without removing the shared surface. Here the shared surface goes too: the Worklist has its own card, and nothing in the table needs to know duplicates exist.
- **Two places to resolve duplicates drift.** Find Duplicates and the Worklist answered "is this a duplicate?" with different rules (all dictionaries but `characters`, against one move family with lookup tables left out).

## Consequence

The Dictionary tab's table shows one dictionary only. A review that misses the duplicate view should look at the Worklist (Cmd-7), not restore a mode flag. Intentional marks, the Basket and the impact line are later tickets of spec #63.

## Addendum (2026-12-11): every publish derives both modes

Ruled out 2026-11-30, recorded here from `src/components/dictionary/CLAUDE.md`: deriving only the mode on screen. Do not re-propose it without new numbers.

On the production dictionaries a J/K press in the Worklist costs 0.4–0.6 ms median and 1.2 ms p95, against a threshold of one 16 ms frame. The costliest case is the Basket with a target and an empty query (4.4 ms median, 6.6 ms p95), nearly all in `deriveBasket`: look there first if the Basket ever feels slow. `setTarget`'s double publish was declined with it. These time the publish in Bun, not the React re-render in WebKit.
