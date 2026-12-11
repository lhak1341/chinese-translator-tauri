# src/components/dictionary — Gotchas

## `sortDictionaryEntries` is stateless

**`sortDictionaryEntries(dictionary)`** is one full sort with no cache and no hint. Do not give it a per-dictionary memory of the last result: a failed save rolls a dictionary back outside the sorter, so a cache would hand the failed value to the next commit (see `docs/guides/deleted-symbols.md`).

## `DictionaryContext.tsx` CRUD Audit Checklist

After touching any CRUD function or `useDictionaryHistory`, audit for:

1. Plans read dictionaries only through the plan's own `dicts` argument, inside the commit turn — never from a closure or the provider's `dictionaries` (`patchEntry`'s and `renameEntry`'s current value is the case that matters)
2. Typed errors and the one toast (below)
3. Dep-array correctness
4. Metadata coverage (`allowAsPatternVariable`, `semanticType`, `allowedVariableTypes` for `phrases|patterns|properNouns-*`)
5. Raw fields in: `planAdd`/`planUpdate` (`DictionaryEdit.ts`) sanitize, validate and build the typed value for `addEntry`, `updateEntry`, `patchEntry` and `renameEntry`. `validatePersistEntry` (`utils/dictionary/PersistTimeValidator`) runs the same `checkEntry` as the Add/Edit form. Moves write no new value, so nothing validates there; `canMoveBetween` refuses a move into a lookup table.
6. No engine call. An edit never reaches the running engine; it shows in translations after a rebuild (Cmd/Ctrl-R or a binding change). Do not re-add a per-dictionary cache invalidation after a commit: the engine's lookups are fixed at `initialize`, so it has nothing to clear (ADR-106).

**Every dictionary error is toasted once, worded by `CommitFeedback.ts`** (pure: `describeFreshFailure`, `describeReplayFailure` and `describeOperationError` return a `Feedback` or `null`, and the caller toasts).

- Plans never toast. They return `{invalid}` (a missing dictionary included), which `commitOrThrow` (`useDictionaryCRUD.ts`) throws as a `ValidationError`, untoasted. A failed save is a `SaveError`, toasted where it is thrown.
- Every CRUD catch is `fail(error, verb, logMessage)`: it toasts a `ValidationError` at its own `severity`, says nothing for a `SaveError`, and gives `Could not <verb>: …` for anything else. So a check before the `try` throws `ValidationError`, never a bare `Error`.
- Moves never toast: `MoveDialog`'s inline banner owns their errors (invariant I4 in `useDictionaryCRUD.test.ts`).
- Undo/redo with nothing to undo is silent. `refused` has two wordings: a fresh plan's (a bug) and a replayed one's (a stale edit).

**One save protocol**: every CRUD method and undo/redo commits a Dictionary Edit through the `EditCommitter` interface, which the Dictionary Store satisfies (GLOSSARY.md "Dictionary Edit", "Dictionary Store"; ADR-052, ADR-055) — memory first, rollback plus write-back of saved dictionaries on a failed save. Callers own the plan and the toast; the plan cleans its own input (`sanitizeDictionaryEntry`). One user action is one commit: a plan may span dictionaries (`planMove`, `planDelete` over `EntryRef`s), so never loop commits per dictionary — that splits undo and leaves part of the action on disk (ADR-052 addendum 2026-10-21).

**One queue for every write to the dictionaries in memory** (`DictionaryStore.ts`, ADR-055): commits, the startup load, reloads, renames, force reload and import (including the import IPC itself: `importAll`, via the `importFiles` dep — a component never calls `importDictionaries` and then reloads). Never write the provider's dictionaries any other way — no `setState` beside the store, no second loader. A new IPC command that changes dictionary files becomes a store operation. Memory is the source of truth: do not re-read a dictionary from disk on selection.

**State that holds a dictionary id follows `onRename`** (GLOSSARY.md "Dictionary id holder"; `subscribeRenames` outside the provider), mapping it with `renamedId`, or it points at a dictionary that is gone and shows nothing. A saved file that names one goes in `DictionaryIdCarry.ts`. An effect keyed on an id holds one too: it reads a rename as a new choice (`lastSelectedRef` in `DictionaryManager.tsx` keeps the workspace open).

**After awaiting a store operation, read the store, not the render.** `dictionaries` from `useDictionary()` (and any ref mirroring it) is the last render's snapshot; a rename or load that just resolved is in `getDictionaries()` (the store's own snapshot) before React re-renders. Engine rebuilds in async sequences use it — `moveDictionaryTier` rebuilt the promoted pair under its old id and fiction priority otherwise. A caller that also needs `unreadDictionaryIds` reads both from one snapshot with `getDictionarySnapshot()` (the Candidate finder's run start, after awaiting the quick-add view).

**Load protocol**: every Dictionary Store load (startup, reload, rename, force reload, import) goes through `loadAllDictionaries()` in `src/utils/dictionary/DictionaryBackend.ts` (parallel batch + one batched retry), injected as the store's `load`. Do NOT call `window.electronAPI.loadDictionariesParallel` directly — that path has no retry. Failure outcome classification lives in `classifyLoadResult` in `DictionaryLoadClassifier.ts`. See ADR-014. The store runs it on every full load and keeps the result as the snapshot's `lastLoad`; `loadError` and the load-failure toast are rendered from that, never set by a caller (ADR-072 addendum 2026-10-21).

**A dictionary that fails to load is absent, never `{}`** (GLOSSARY.md "Unread dictionary", ADR-053). It is listed in the provider's `unreadDictionaryIds`, and every plan refuses it because it is not in memory. Do not add a `dictionaries[id] ?? {}` fallback on any path that can reach a save: that rebuilds the placeholder that let an Add save a one-entry file over an unread one. A missing file is not a failure; the parallel loader returns `{}` for it.

`undo`/`redo` live in `src/components/dictionary/useDictionaryHistory.ts`: undo commits `invert(edit)`, redo the edit itself, through the same store queue, which refuses one whose keys changed since. History is a ref (plus a version counter for `canUndo`/`canRedo`), so the cursor moves inside the commit turn.

**The Dictionary tab's selector filters with `quickAddChoices`, over the view from `useAppConfig()` and the binding through `quickAddViewForBinding`** (GLOSSARY.md "Quick-add choices"). Do not refresh it with a `loadQuickAddView()` effect (`src/utils/CLAUDE.md` §5), and do not filter over `loadAppConfig().engine.activeProperNouns`: config only caches what the open book's binding implies, and that copy hid the selected dictionary, so the `<select>` named a different dictionary from the table.

## Dictionary JSON Format: Two Tiers

**Pure lookup tables** (`characters`, `conversion`, `punctuation`): string values only, no metadata. The string branch in `DictionaryManager.js` is intentional — do NOT convert these to objects.

**Complex entry dicts** (`phrases`, `patterns`, `properNouns*`): values MUST be `DictionaryEntryValue` objects. `addEntry`/`updateEntry` always write objects (never strings). Any code iterating `DictionaryData` must guard: `typeof value === 'string' ? value : value.translation`.

## `VirtualRowComponent` Is at Module Scope

Lives in `VirtualRowComponent.tsx`, imported by `DictionaryTableView` (the per-dictionary view inside `EnhancedVirtualizedDictionaryTable`). Do NOT wrap it in `useMemo` or move it inside a render function: any dep change creates a new component _type_, which unmounts every row and destroys inline edit state (`sourceEdit`/`translEdit` from `useInlineFieldEdit`). Import `ITEM_HEIGHT` from `TableBuildingBlocks.tsx`, its owner; never redeclare it.

## Moving Entries — One Rule, Three Enforcement Points

`canMoveBetween(sourceId, targetId)` / `getMoveFamily(id)` (`DictionaryIdClassifier.ts`) is the only move rule: `patterns`/`patterns-f_*`/`patterns-_*` move among themselves, `phrases`/`properNouns*` among themselves, and lookup tables not at all (an object value would break their string-only format). It is enforced in `useMoveTargetDictionaries` (the dialog's list), in the context menu and `DictionaryManager`'s bulk Move button, and in `moveEntries` (throws `ValidationError`, no disk write). `MoveDialog` calls `loadDictionary` on a selected target that isn't in memory (an unread one), or the move throws "does not exist".

A move copies the value verbatim, with one exception (`movedValue` in `DictionaryEdit.ts`, #61): a proper noun moved into `phrases` gets `allowAsPatternVariable: true`. A proper noun's flag is never read (`variableFlag: 'always'`) and is stored `false` on almost every entry, while `phrases` reads it, so a verbatim copy silently stopped the entry filling pattern variables. Undo restores the original value.

**Move and gather stay two plans: do not re-propose a Move as a gather with resolutions (ruled out 2026-11-30).** A Move is a quick act on rows of one dictionary: it overwrites a target entry the source shares, after `MoveDialog`'s warning (`overwrittenByMove`), and undo restores it. A gather refuses an unresolved collision. Merging them changes nothing the user sees, and the caller would have to re-create ADR-110's missing-key policy, `movedValue`'s VAR flip, and a Move's deliberate lack of validation (ADR-052), without which an old invalid entry could become unmovable (inferred). A Move's book reach is a separate feature over `src/utils/dictionary/DictionaryReach.ts`, not a reason to merge.

Context-menu actions carry the row's own `dictionaryId` (`ContextMenuEntry`) — never `selectedDictionary`, which is wrong for every Rule Matches row from another dictionary.

**One right-click menu for every entry list.** `EntryContextMenu.tsx` renders the `useContextMenu` result in the Dictionary table and in the Rules tab's Matches view (`showEdit={false}` there, since fields edit inline); a new view listing entries renders it too. It is one kit `ContextMenu` around the table body (the `body` prop), and each row's `onContextMenu` names its entry, so a virtualised table mounts one menu, not one per row. Delete takes two clicks (`confirmingDelete`). While the menu is open, Base UI hides the page from the accessibility tree, so a test querying a toolbar button needs `hidden: true`.

What an entry can carry (the VAR toggle, a semantic type, X/Y variable types) is `entryCapabilities(id)` / `showsSemanticType(id, allowAsPatternVariable)` (`DictionaryIdClassifier.ts`; GLOSSARY.md "Entry capabilities"). Every surface reads those; kind checks (`isPatternsDict`, …) decide layout only, and a new "does this kind have X?" answer goes in that record. Rows render it through `EntryCells.tsx` (`EntryVarCell`, `EntrySemanticCell`, `EntryTypeCells`, `entryPatcher`; GLOSSARY.md "Entry cells"), never a hand-rolled badge or `patchEntry(...).catch`; pass `mixedKinds` when rows can come from dictionaries of different kinds. A rule keyed to a capability value reaches every kind holding it: `movedValue`'s `'toggle'` target matches `patterns` as well as `phrases`, so its tests pin a pattern → pattern move too.

## `SemanticType` Canonical Values

Canonical values, in `SEMANTIC_TYPE_LIST` order: `'character'`, `'creature'`, `'location'`, `'organization'`, `'concept'`, `'object'` (UI abbreviations: CHA/CRE/LOC/ORG/CON/OBJ). That order is also the Add form's digit keys (`SemanticTypePicker`: 1-6, 0 None, then 7/8 `$X`/`$Y`) — inserting a type renumbers them. Dictionary JSON stores these strings directly — a stale value (e.g. old `'person'`/`'place'`) displays no badge and fails filter matching silently. Bulk-migrate with `scripts/migrate-semantic-types.py`.

- `SEMANTIC_TYPE_ABBREVIATIONS` and `SEMANTIC_TYPE_LIST` (from `src/constants/SemanticTypes.ts`) are the canonical exports for toggle cells in `EnhancedVirtualizedDictionaryTable.tsx` — do NOT redeclare local lists.
- `classifyVariableType` in `VariableTypeClassifier.ts` returns canonical values when `metadata.semanticType` is set, but falls back to internal discriminators (`'proper_noun'`, `'character_unit'`, `'unknown'`) that are NOT canonical — `'proper_noun'` is special-cased to `null` (always include); `'character_unit'` and `'unknown'` fail `allowedVariableTypes` constraints intentionally.

## `$X`/`$Y` Variable-Derived Semantic Types (Patterns Only)

Pattern `semanticType` accepts `"$X"` or `"$Y"` — resolved at WASM match time from the variable's cache `var_type`. Constants in `src/constants/SemanticTypes.ts`: `PATTERN_SEMANTIC_TYPE_REF_LIST`. UI: `SemanticTypePicker.tsx` (via `DictionaryEntry.tsx`) and `SemanticTypeToggleCell` in `EnhancedVirtualizedDictionaryTable.tsx` (inline column, patterns branch only — NOT phrases/properNouns branches).

Resolution edge cases: `$-ref` to non-existent variable (e.g. `"$Z"` in an X-only pattern) → `None` silently, no error. `$X` where var has `var_type: Some("proper_noun")` (JS non-canonical sentinel for untyped proper-noun entries) → `Some("proper_noun")`, NOT `None` — canonical `allowedVariableTypes` constraints (e.g. `["character"]`) won't match it.

## Pattern Variable Contract

X is the optional first variable and Y the optional second, valid only beside X. A pattern with no variable is a supported literal entry. `PatternEntryRules.ts` is the one owner of the rules, which the form and every write reach through `checkEntry` (`PersistTimeValidator.ts`): no variable repeats in the source, variables appear in order (Y requires X, Z requires Y), and the source and translation sets match exactly. Two copies once let a pattern pass the form and fail at save, so a new rule goes there only.

A literal pattern beats a same-length variable pattern by `find_best_pattern_match`'s "fewer variables wins" tie-break (`wasm-core/src/pattern_processor/matcher.rs`), which is how to override one (这种马上 against 这X上). The existing-entry notice (`findExistingEntry`, GLOSSARY.md "Existing entry") covers patterns too.

**`#o` is a translation-only spelling.** The source side writes `#` (`第#章`); the translation writes `#` for the cardinal or `#o` for the ordinal (`nhất`/`tư` for 1/4, else the cardinal), e.g. `thứ #o`. Putting `#o` in the source makes `o` a literal letter that never matches. Mechanism: `wasm-core/CLAUDE.md`.

**A variable letter fused into fixed text (the `X` in `Xích`) counts on neither side**, because `checkVariableSymmetry` is `isVariableChar`-based. A translation whose only `X` is fused, such as a missing-space typo, therefore already fails. Check that before proposing another template-safety check.

## Dictionary Type Classification

Answer every kind, tier, fiction or pairing question with the helpers in `DictionaryIdClassifier.ts` (`isPatternsDict`/`isPhrasesDict`/`isProperNounsDict`/`isLookupTableDict`, `tierOf(id)`; GLOSSARY.md "Dictionary Kind / Dictionary Tier"), never a literal: a raw `=== 'patterns'` misses `'patterns-f_*'` with no error. `SourceConventionScan.test.js` fails on a raw `=== 'patterns'`, a kind-prefix `startsWith` and a hand-built `'patterns-' + …` id anywhere but that file. It reads the literal, not the type, so branch on a union spelled like an id (a `MoveFamily`) through a `Record` keyed by it (`pickerCaption`'s `FAMILY_NOUN`), never an exemption. `isValidDictionaryId` decides what an id may be; Rust's `validate_dictionary_id` guards safety only, is looser on purpose and must not tighten (ADR-060 addendum 2026-10-03).

**`=== 'phrases'` is deliberately not covered** (2026-08-31): fiction dictionaries exist only as `properNouns-f_*` and `patterns-f_*`, so `'phrases'` has no variant to miss. Reverse this only if a `phrases-f_*` type is introduced.

## Fiction Pattern Merge Order Is Load-Bearing

`FictionDictionaryFilter.ts`'s conflict merge must spread global `patterns` FIRST, generic entries next, fiction entries LAST (`{ ...global, ...generic, ...fiction }`) so fiction wins on a same-template conflict (ADR-027, ADR-048). The reverse order was a live bug until 2026-07-16 — silently let global patterns override fiction-specific ones with no error. Verify with a same-key conflict test before touching this line again.

## `DictionaryInfo` Name Collision

`DictionaryTypes.ts` has a LOCAL `interface DictionaryInfo { label, description }` — display-only type for dictionary type metadata. NOT the same as `ComponentTypes.d.ts::DictionaryInfo { id, name, path, isActive, ... }` which is the API/IPC type used by `ElectronTypes.d.ts`. Do not re-export the local one, do not merge the two. Import `DictionaryInfo` from `../../types/ComponentTypes` for the API type.

## State Ownership — Not in `EnhancedVirtualizedDictionaryTable` (EVDT) or `VirtualRowComponent`

Each concern below is owned by an extracted hook/component, not re-inlined into the two god-components. Don't hand-roll a second copy of any of these — no raw setters escape any of these hooks except where noted.

- **Edit/move state: `useEntryEditAndMove.ts`.** Use `closeEdit()`/`closeMove()`, not `setEditingEntry`/`setMoveEntry`. Takes `withScrollPreservation` from `useVirtualScrollRange`.
- **Move-target list: `useMoveTargetDictionaries.ts`.** Feeds `MoveDialog.tsx`, the one dialog for single and bulk moves. Derived from the store's `dictionaryTypes`, so a created or renamed dictionary shows up without a refetch.
- **Per-dictionary transient state: `DictionaryTableView.tsx`.** Selection, edit/move and the context menu live in the view EVDT renders with `key={selectedDictionary}`; the remount is the reset (GLOSSARY.md "Dictionary table view"). New per-dictionary state goes inside it; state that must survive a switch goes in EVDT. Scroll returns to the top through `useVirtualScrollRange`'s `resetKey`.
- **Selection, bulk delete, bulk move: `useEntrySelection.ts`.** Speaks `EntryRef`s (`isSelected(ref)`, `setSelected(ref, on)`), keyed by `entryRefKey`, which is never parsed back. The bulk-delete confirm dialog renders in the **parent**. `onBulkMove` is `undefined` when `canBulkMove` is false, and the parent shows Move on that alone. Bulk delete is one `bulkDeleteEntries(selectedRefs)` call ("One save protocol"). `SelectionState` is declared here only.
- **Filter state: `useDictionaryEntryFilter.ts`.** Named ops only (`toggleSemanticType`, `togglePatternType`, `setVariable`, `clearFilters`); `setSearchTerm`/`setShowFilterPanel` are the only raw setters that escape. There is no reset op: on a dictionary switch the hook clears, during render, only the filters `availableFiltersFor(newDict)` rules out.
- **Single-field edits: `patchEntry(dictionaryId, source, patch)` (`useDictionaryCRUD.ts`).** It reads the current entry inside its commit turn, so callers pass only the change, never a snapshot of the other fields (the table goes through `patchEntryWithScrollPreservation`). A source rename is `renameEntry` for the same reason: renaming through `updateEntry` wrote back a VAR that a queued patch had just changed. The allowed-variable-type toggle passes an updater over `toggleVariableType` (`EntryValue.ts`), which drops a variable's key with its last type.

The Dictionary table view and the Rules tab render their rows through `VirtualTableBody` (GLOSSARY.md "Virtual table body"), which owns `src/components/CLAUDE.md`'s virtualized-list rule (absolute `top: index * ITEM_HEIGHT` rows, `overflowAnchor: 'none'`); each row paints its own band (`RowShell`'s `index`, the global index `renderRow` receives, which the kit's `TableRow` turns into an opaque stripe and `aria-rowindex`), as that rule says. The header, rows and cells are the kit's table parts (`Table`, `TableHeader`, `TableHeaderCell`, `TableBody`, `TableRow`, `TableCell`; @lhak/style kit issue 15); the data logic and virtualisation stay here.

## Hook Tests — jsdom Gotchas (Dictionary-Specific)

General jsdom/RTL testing techniques (RAF mocking, event-bubbling for context menus, closure-mocking hook arguments, ref-callback event capture) live in `docs/guides/gotchas.md`'s jsdom section — the one below is dictionary-specific.

**Patterns-dict source text is not a single text node** — `VirtualRowComponent` renders it through `highlightPatternVariables(source)`, which splits it into styled spans per X/Y variable. `screen.getByText(sourceString)` will fail to match; assert on the (plain-text) translation string instead.

## Reusable Row/Badge Building Blocks — `TableBuildingBlocks.tsx`

**A table-shaped view imports its row and chip parts; it never re-derives their padding, font size or colours, which drift silently** (eleven hand-copies were closed in 2026-08 and 2026-09). `TableBuildingBlocks.tsx` exports:

- `RowShell`: the kit's `TableRow` at `ITEM_HEIGHT`; `index` is the global index, for the stripe and `aria-rowindex`.
- `CheckboxCell` for rows and `SelectAllCheckboxHeaderCell` for the header, deliberately separate.
- `SemanticTypeToggleCell`: one active type per row. Pass `rowLabel` wherever many rows render, or every row's chips share one accessible name.
- `SemanticTypeFilterChips` (the filter bar's multi-select) and `FilterChipButton` (any active/inactive filter chip).
- `BadgeChip`: the one owner of the active/inactive style, rendered by `TypeToggleCell`, `SemanticTypeToggleCell` and the Rules tab's `BinaryToggleChips`.

Deliberately apart from `BadgeChip`: `MetadataBadge` (the VAR chip), the dashed `$X`/`$Y` chips (dashed means inherited, not selected), and `SemanticTypePicker.tsx`'s local `AccessibleBadgeChip` (unexported until a second caller exists).

**No automated check catches this drift, and the two tried are ruled out (2026-09-08):** `fallow find_dupes` found nothing on a planted near-copy, and a source-scan regex cannot see an absent property. Review against this section; do not re-propose either without a new detection approach.

**A real `<tr>`'s `height` is a minimum, not a cap**, so content can make it taller. To match the Dictionary table's row density use `RowShell`'s fixed-height flex `div`, not a `<table>`.

**Testing a `RowShell`-based row directly:** it renders `<div role="row">`, so render the component on its own, not inside `<table><tbody>` (invalid nesting). `getByRole` works without table markup.

## The cross-dictionary workspace follows the store, it does not copy it

`CrossDictionaryWorkspace.ts` (GLOSSARY.md "Cross-dictionary workspace", "Worklist") reads the Dictionary Store through `getDictionaries` and `subscribeDictionaries`. It rebuilds only while open, and only when the `dictionaries` object, the family or the active list changed.

- **Both modes read one family index** (`buildFamilyIndex`, `FamilyIndex.ts`; GLOSSARY.md "Family index"), so a Tab between modes walks the dictionaries once (pinned in `CrossDictionaryWorkspace.basket.test.ts`). Never give a mode its own walk.
- **Keep the build in the module.** A `useMemo` over the provider's `dictionaries` rebuilds on every edit anywhere and drops the cursor, which the module keeps by group key.
- **`differingFields` (`DuplicateGroups.ts`) is the one comparison** behind _Differs_ and the card's marks. The card shows every field it compares (a stored-but-unread type muted).

**The card stores what the user did and derives the rest** (GLOSSARY.md "Survivor card"). Ticks, the survivor pick, edits and the home are kept per group key, and dropped when the card's group changes or after a commit. The survivor's fields, the marks and the `planGather` plan are derived on every publish.

- Which copy survives, what is locked and what a tick or pick does is `SurvivorChoice.ts`'s (GLOSSARY.md "Survivor choice"), for this card and a Gather conflict alike. Only a conflict records `decidedOver` (why: `src/components/CLAUDE.md` "Store the question").
- The plan is made from the dictionaries the groups were built from, never from the commit turn's `dicts`. So an Enter queued behind an edit to one of its copies comes back `refused` with the key named, instead of overwriting the edit (`CrossDictionaryWorkspace.consolidate.test.ts`).
- It commits through the context's `commitEdit`, so one Cmd+Z undoes it. `consolidate` returns its message and `DictionaryManager` toasts it.
- A partial consolidation also writes an intentional mark (GLOSSARY.md "Intentional duplicate") after its commit, with a history effect that takes it back on undo. Plain I writes the marks file and never history.

**The Basket searches inside the module too** (GLOSSARY.md "Basket"): `buildSearchIndex` (`BasketSearch.ts`) is kept per family index, and a search per index, query and filters, both only while the Basket shows.

- The query arrives debounced: the search box's text is `BasketView`'s own state, through `useThrottledValue` at the Dictionary tab's 150 ms, and ↓ in the box applies it at once.
- The basket holds `EntryRef`s only, per family, and reads what it shows from the store on every publish. A ref to a deleted entry is invisible until an undo restores it, so pin basket cleanup through undo (`CrossDictionaryWorkspace.gather.test.ts`).
- Its filter rules are shared with the table through `EntryFilters.ts` and the filter markup through `EntryFilterRows.tsx`.
- `BasketView` renders from the snapshot alone and calls no workspace method while rendering (`src/components/CLAUDE.md`, "Whatever a component renders from"). A result's flags are `basket.flagsOf(group)`, so only the rows on screen pay for them (an empty query lists about 53,000 sources). Whether anything filters is `basket.filtering`; Clear filters is `clearBasketFilters`.

**A gather is planned the way a consolidation is**: `deriveGather` builds the `planGather` plan on every publish and `gather` commits that plan, so a Gather queued behind an edit to a basket entry comes back `refused` with the key named.

- Conflict decisions are kept per family and source, and dropped when the target changes. Identical collisions get their `write`/`keepTarget` resolution here, never in the plan, which stays strict.
- A Gather commits what was on screen when it was pressed. A plan re-derived after an `await` (a pending target's create, #70) is compared with the confirmed family, target and moved refs, and refused on any change (`CrossDictionaryWorkspace.create.test.ts`). A new await before a commit needs the same check.
- Both commit points end in one `commitMove`. Only an `ok` commit runs the caller's cleanup, the recent move target (`rememberMoveTarget`), the tick and the mark. A thrown commit is rethrown: each caller's `finally` clears its busy flag, and `DictionaryManager` toasts `Could not <verb>` (`CrossDictionaryWorkspace.commit.test.ts`).

**The impact line is derived on every publish too, and its tick is applied only after the commit lands** (GLOSSARY.md "Reach"): `impactOf` reads the book records through the `books` dep (`bookRecordsFile`, loaded on `attach` and subscribed), and `applyKeep` runs after an `ok` commit, so a refused or failed commit gives no book the target. The tick is not part of the edit: undo leaves every set it wrote, and its history effect only says so. The workspace never writes config or records itself; it calls the Book Binding Store's `keepReading`, which owns the open-book versus closed-book split.

**Every publish derives both modes; deriving only the shown one was ruled out (2026-11-30), do not re-propose it without new numbers.** On the production dictionaries a J/K press in the Worklist costs 0.4–0.6 ms median and 1.2 ms p95, against a threshold of one 16 ms frame. The costliest case is the Basket with a target and an empty query (4.4 ms median, 6.6 ms p95), nearly all in `deriveBasket`: look there first if the Basket ever feels slow. `setTarget`'s double publish was declined with it. These time the publish in Bun, not the React re-render in WebKit.

## Dictionary id order is the disk's, not sorted

`Object.keys(dictionaries)` follows the disk listing (`list_dictionaries_with_prefix`, unsorted), so its order is arbitrary. Anything that lists ids, or stops at the first dictionary holding something, goes through `inDisplayOrder` (`DictionaryIdClassifier.ts`, GLOSSARY.md "Dictionary display order"), never a `localeCompare` of its own; `quickAddChoices` already returns that order. A disk-order loop in `findExistingEntry` hid the Add form's overwrite warning until 2026-11-26.
