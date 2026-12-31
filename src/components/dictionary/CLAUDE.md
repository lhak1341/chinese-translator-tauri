# src/components/dictionary — Gotchas

Vocabulary is in GLOSSARY.md (terms in quotes below are its headings). Each module's header comment says what it does; this file holds what you would get wrong without it.

## CRUD and the Dictionary Store

**One path for every write.** CRUD, undo/redo, loads, reloads, renames and import are operations on the store's one queue (`DictionaryStore.ts`; "Dictionary Store", ADR-055). Memory is the source of truth.

- No `setState` beside the store, no second loader, no re-read from disk on selection. A command that changes dictionary files runs inside a store turn, the file change as well as the reload (`restoreFiles`, `rename`): ahead of it, a waiting edit saves the old file back. Only create is exempt (ADR-055).
- One user action is one commit. A plan may span dictionaries, so never loop commits per dictionary: that splits undo and can leave part of the action on disk (ADR-052 addendum).
- Loads go through `loadAllDictionaries()`. `window.electronAPI.loadDictionariesParallel` has no retry (ADR-014). `loadError` and its toast are rendered from the snapshot's `lastLoad`, never set by a caller.
- An `ok` commit may have changed nothing, and then no save, `onSaved` or rebuild follows: test `changes.length` before waiting for one.
- The engine's index follows every save by `onSaved`. Anything else that reads the dictionary files goes through `betweenWrites`, or it can read half of an edit that then rolls back.

**Read entries at the moment they are used.**

- A plan reads only its own `dicts` argument, inside the commit turn, never a closure or the provider's `dictionaries`. So callers pass only the change: `patchEntry` for fields, `renameEntry` for a source. Renaming through `updateEntry` wrote back a VAR that a queued patch had just changed.
- After awaiting a store operation, read `getDictionaries()`, or `getDictionarySnapshot()` when you also need `unreadDictionaryIds`. The rendered `dictionaries` is still the old one.
- Context-menu actions use the row's own `dictionaryId`, never `selectedDictionary`, which is wrong for Rule Matches rows.

**A dictionary that fails to load is absent, never `{}`** ("Unread dictionary", ADR-053). A `dictionaries[id] ?? {}` fallback on any path that can reach a save lets an Add write a one-entry file over the unread one.

**State that holds a dictionary id follows `onRename`** ("Dictionary id holder"; `subscribeRenames` outside the provider), every id in it, by `renamedId` (a book's answers by `answersAfterRename`). A missed one shows nothing, or is saved back later (`openSet`). An effect is too late for what runs in that turn (`onSaved`): React brings the new id afterwards, and Rust reads the old id's missing file as `{}`. A saved file naming one goes in `DictionaryIdCarry.ts`. Nor does an effect keyed on an id show what the user chose, since a rename, restore or fallback changes it too: the choosing handler acts (`workspace.leave()`).

**Every error is toasted once, worded by `CommitFeedback.ts`**, as is a landed Add or edit (`describeWrite`, from `outcome.replaced`).

- Plans never toast: they return `{invalid}`, which becomes an untoasted `ValidationError`. A `SaveError` is toasted where it is thrown.
- Every CRUD catch is `fail(error, verb, logMessage)`, which skips a `SaveError` and shows a `ValidationError` at its own severity. A check before the `try` throws `ValidationError`, never a bare `Error`.
- `moveEntries` never toasts an error: `MoveDialog`'s banner owns it (I4 in `useDictionaryCRUD.test.ts`). The workspace's Consolidate and Gather toast through `describeMove`.

**Entry values come from the plans.** `planAdd`/`planUpdate` take raw fields and sanitize, validate (the same `checkEntry` as the form) and build the value. A new metadata field must survive all of add, update, patch, rename, move and undo.

## Dictionary JSON Format: Two Tiers

Lookup tables (`characters`, `conversion`, `punctuation`) hold bare strings, on purpose: do not convert them to objects. Every other dictionary is written as `DictionaryEntryValue` objects. Code iterating `DictionaryData` handles both.

## Dictionary Type Classification

**Ask `DictionaryIdClassifier.ts`, never a literal or a prefix.** `=== 'patterns'` misses `'patterns-f_*'` with no error.

- Kind and tier: `isPatternsDict` and its siblings, `tierOf`. `SourceConventionScan.test.js` fails on a raw check. For a union spelled like an id (`MoveFamily`), branch through a `Record` keyed by it, never an exemption. `=== 'phrases'` is allowed, since phrases has no variants.
- What an entry can carry (VAR, semantic type, X/Y types): `entryCapabilities`/`showsSemanticType`, rendered through `EntryCells.tsx`. Kind checks decide layout only. A rule keyed to a capability value reaches every kind holding it, so test each one.
- Order: `Object.keys(dictionaries)` is arbitrary disk order. Anything that lists ids, or stops at the first match, uses `inDisplayOrder`; a disk-order loop once hid the Add form's overwrite warning.
- What the Dictionary tab's selector offers: `quickAddChoices` over `useAppConfig()` and `quickAddViewForBinding` ("Quick-add choices"). Not a `loadQuickAddView()` effect, and not `activeProperNouns` from config, which hid the selected dictionary.

## Moving entries

`getMoveFamily` is the only move rule: every surface asks it, or `canMoveBetween` for one source and one target. A move copies the value verbatim and unvalidated, with one exception: `movedValue` turns VAR on for a proper noun entering `phrases` (its stored `false` was never read before, and would be now). `MoveDialog` loads a target that is not in memory first.

Move and Gather stay two plans; merging them was ruled out (ADR-110 addendum).

## Semantic types

- `SEMANTIC_TYPE_LIST` (`src/constants/SemanticTypes.ts`) is the one list, and its order is the Add form's digit keys: inserting a type renumbers them.
- Dictionary JSON stores the strings. A stale value (`'person'`, `'place'`) shows no badge and fails filters silently: migrate with `scripts/migrate-semantic-types.py`.
- An untyped entry counts as `'unknown'` (`UNTYPED`, `patterns.rs`), so it fails every `allowedVariableTypes` constraint that does not list it.
- A pattern's `semanticType` may be `$X` or `$Y`: the type of what filled that variable, resolved in Rust at match time. An untyped filler or a variable the pattern lacks resolves to none, with no error.

## Pattern Variable Contract

`PatternEntryRules.ts` owns the rules (order X, Y, Z; none repeated in the source; both sides hold the same set), reached by the form and every write through `checkEntry`. Add a rule and its wording there only: two copies once let a pattern pass the form and fail at save, and a footer that worded the rules itself misread `#` and the X in `Xích`.

- A pattern with no variable is valid, and is how to override a same-length variable pattern: it comes first for the same text (这种马上 against 这X上).
- `#o` (ordinal) belongs in the translation only. In the source the `o` is a literal that never matches. Mechanism: `src-tauri/src/engine/patterns.rs`.
- A letter fused into a word (the `X` in `Xích`) is not a variable on either side, so a missing-space typo already fails validation. Check that before proposing another template check.

## Table state: each concern has one owner

Use the owner's named operations; do not add a copy or a raw setter to `EnhancedVirtualizedDictionaryTable` (EVDT) or `VirtualRowComponent`.

- Edit and move: `useEntryEditAndMove.ts`. Move targets: `useMoveTargetDictionaries.ts`. Selection and bulk actions: `useEntrySelection.ts`, in `EntryRef`s; `entryRefKey` is never parsed back. Filters: `useDictionaryEntryFilter.ts`.
- State for one dictionary lives in `DictionaryTableView.tsx`, whose `key` remount is the reset. State that survives a switch lives in EVDT.
- Every entry list uses the one right-click menu, `EntryContextMenu.tsx`, mounted once around the table body. While it is open Base UI hides the page from the accessibility tree, so tests query with `hidden: true`.
- `VirtualRowComponent` stays at module scope: created inside a render or a `useMemo`, it becomes a new component type and every row loses its inline edit.

## Reusable Row/Badge Building Blocks

**A table-shaped view imports its row and chip parts from `TableBuildingBlocks.tsx` and its scroller from `VirtualTableBody`; it never re-derives their padding, font size or colours.** Eleven hand copies drifted. No check catches this: `fallow find_dupes` and a source scan were tried and ruled out (2026-09-08), so review for it.

- `BadgeChip` owns the active/inactive style. Apart from it on purpose: `MetadataBadge` (VAR), the dashed `$X`/`$Y` chips (inherited, not selected) and `SemanticTypePicker.tsx`'s `AccessibleBadgeChip`.
- Pass `rowLabel` to `SemanticTypeToggleCell` where many rows render, or their chips share one accessible name.
- `RowShell` is a fixed-height `div` with `role="row"`, because a `<tr>`'s `height` is only a minimum. Give it the global index. In a test, render it alone, not inside a `<table>`.
- A pattern's source renders as several spans, so `getByText(source)` fails: assert on the translation.

## Cross-dictionary workspace

`CrossDictionaryWorkspace.ts` is a plain module holding what the user did; everything else is derived on each publish ("Survivor card", "Basket", "Reach").

- **Keep builds in the module, over the one family index** (`FamilyIndex.ts`). A `useMemo` over `dictionaries` rebuilds on every edit anywhere and drops the cursor. Never give a mode its own walk.
- **Render from the snapshot alone.** Views call no workspace method while rendering. Row flags come from `basket.flagsOf(group)` and glosses from `snapshot.gloss(source)`, so only rows on screen pay (an empty query lists about 53,000 sources).
- **Plan from the dictionaries on screen, not the commit turn's `dicts`**, the reverse of CRUD. A Consolidate or Gather queued behind an edit to one of its copies is then `refused` instead of overwriting it.
- **An `await` before a commit needs a re-check**: compare the re-derived preview with the one the user confirmed (`sameMove`: target, entries and values), and refuse on any change (`CrossDictionaryWorkspace.create.test.ts`).
- **Side effects wait for an `ok` commit and are not in the edit.** Both modes commit through `CommitPoint.ts` ("Commit point"), which then runs cleanup, the recent target and the "keep them" tick; `consolidate` writes its mark after that. Each returns one "Move outcome" for `describeMove` to word. Undo removes a partial consolidation's mark but leaves the book sets the tick wrote. The workspace never writes config or book records itself; it calls `keepReading`.
- **One owner per rule**: `differingFields` for what differs, `SurvivorChoice.ts` for what survives, `EntryFilters.ts` for filters shared with the table, `CommitPoint.ts`'s `preview` for what a commit point would do (plan, problem, impact): a consolidation is a gather of one group, so neither mode plans or builds its Reach input itself. `publish` stores the previews beside the snapshot, and the commit takes them back as shown; never put a plan on the snapshot or write one while deriving. `planGather` stays strict: identical collisions are resolved here, before it.
- **Each mode's place in its list is a `KeyedCursor`** ("Keyed cursor"). A list that was not built settles as `null`, never `[]`: an empty list makes the cursor start over, which lost the Basket's place on every Tab.
- A basket ref to a deleted entry is invisible until an undo restores it, so pin basket cleanup through undo.
- **Per-family Basket state is a field of `FamilyBasket`, and every transition resetting more than one field is a function in `FamilyBasket.ts`.** A new id-bearing field goes into `renamed` and into the deep-scan fixture in `FamilyBasket.test.ts`.
- Deriving both modes on every publish is measured and fine (ADR-114 addendum). If the Basket feels slow, look at `deriveBasket` first.
