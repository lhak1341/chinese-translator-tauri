# src/components — Gotchas

Rules for any component or hook. Read the matching file as well before touching:

- **`Translator.jsx`, `EngineContext.jsx`, an engine, streaming, reload or highlighting hook, or `full-translation/`**: [`translator/CLAUDE.md`](translator/CLAUDE.md).
- **A hotkey, or anything that displays one**: [`src/utils/ui/CLAUDE.md`](../utils/ui/CLAUDE.md).
- **A test of a component or hook, or a new provider, toast or IPC call on a tab's mount path (it breaks other tests)**: [`src/test/CLAUDE.md`](../test/CLAUDE.md).

## Every tab is mounted at once

`TabbedInterface` toggles tabs with CSS `visibility`, never conditional render. A new tab is a `TabPanel` (`tabDomIds` pairs its ARIA ids with the nav button's). A tab that needs to know it is showing takes `isActive` from `TabbedInterface` and never defaults it to `true`.

**Anything listening globally is gated by tab identity, or by something only one tab can hold.** Hotkeys are the first kind (`ownTab`). `SelectionMapping`'s mapper registry is the second: the DOM selection sits in one panel, so only one mapper answers; don't add tab gating to it.

**A mounted tab costs on every switch.**

- Every tab component is `memo`'d (`__tests__/TabbedInterface.renders.test.tsx`) and reads `useVisibleTab` only in a child (`<HotkeyHandler>`), never in its own body.
- Any list whose length comes from the user's data is virtualized (drawing all 545 rules cost 240–440 ms per switch).
- A switch flips the inherited `visibility` of every descendant, so a rule giving many elements a transition on `all` or `visibility` starts one per element and keeps the old tab painted until they end (~650 ms once). Count them with `document.getAnimations()` right after a switch.
- Already tried: `content-visibility: hidden` is slower, and `display: none` resets every inner scroller.

**A hidden tab is still reachable, but its modals are not.** A hotkey can drive another tab's component through `useImperativeHandle` (`RulesManagerHandle`). A modal opened that way renders via `createPortal(..., document.body)`, or it inherits `visibility: hidden` from its panel despite `position: fixed`.

**Gating a reaction on the tab being visible drops, not defers, what arrives while it is hidden, and some signals only ever arrive then** (fonts change on the Appearance tab, most reloads start on the Translator). Record the event while hidden and apply it on the `isActive` false→true edge (`ReadingAnchor.setActive`). A hidden panel keeps its layout and measures at real size.

## One owner per concern

A second copy (a re-declared type, a re-derived style, a caller reaching into an owner's state or refs) drifts silently. Use the owner's named operations.

- **Error messages**: `extractErrorMessage(error)` (`src/utils/errorHelpers.ts`). The inline `instanceof Error` ternary misses `string`, `{ message }` and `null`.
- **Shared types**: `ThrottledStreamingState` is in `UITypes.d.ts`; `DictionaryEntryMetadata`, `MoveEntryData` and `EditingEntryData` in `DictionaryTypes.ts` (`src/types/`).
- **Search and filter toolbar**: `SearchFilterHeader`, `FilterPanel` and `FilterDimensionRow` (`SearchFilterHeader.tsx`), presentational, with state owned by the caller. A new table or list view imports them (`showFilterButton={false}` for the search box alone). `RulesManager` and `useDictionaryEntryFilter` share only this markup and `toggled()`: their dimensions and reset rules differ, so don't merge them into one filter hook.

## Types that `tsc` lets through

- An optional property through an `&&` spread widens (`SemanticType` → `string`): assign it imperatively. An inline array literal passed to a generic component's prop widens its `value` fields unless it carries `as const`, and fails only at the generic call site.
- Two swapped arguments of one type pass (`addEntry(dictionaryId, source, translation)`): a new caller gets a test asserting the order against a mock (`useCandidateFinder.add.test.ts`).

## Refs, effects and stores

**Frequently-updating values reach a subscription by ref, not by dep array.** An effect that creates a `setInterval` or `addEventListener` reads `ref.current`, or it is torn down on every update (`useHotkeyHandler.ts` mirrors all its props into one `optionsRef`). The mirror is not enough when the callback itself closes over state: a key-repeated `]` fires before React re-renders, so `step` in `useChapters.ts` asks `readLine()` instead of using its closed-over `anchorLine`.

**Whatever a component renders from arrives as a prop or in its store snapshot.** A getter on a stable object, a ref, or a store method read during render signals nothing when its answer changes: a memoized child calling `virtualizer.getVirtualItems()` stops re-rendering on scroll. Pass the value, or a version counter (`useWindowedTranslation`'s `contentVersion`). Before memoizing, list what the component reads that no prop describes. The inverse also defeats it: a prop that changes on every scroll step re-renders every memoized row.

**Anything memoized is rebuilt, and its inner state dropped, whenever any dep changes.** Keep a cache in state keyed on its own invalidation value, not in a `useMemo` beside a volatile dep (tab visibility emptied a gloss cache on every switch). A `Set`, the Dictionary Store's `dictionaries` and an array filtered per publish are new references on every write: an effect that writes the DOM keys on the value it writes (the Basket's `cursorTop`), and expensive work over one consistent set reads it once at the start (`snapshotFinderDictionaries`).

**State whose correctness is ordering across async work (a queue, a generation counter, a flag cleared at several exits) lives in a plain module with `subscribe`/`getSnapshot`, and the hook adapts it with `useSyncExternalStore`** (`ReadingAnchor`, `DictionaryStore`, `WindowFiller`, `BookBindingStore`). The adapter makes the module once in `useState`, calls `open()` in a mount effect and `close()` in its cleanup. A remount reuses the instance, so `open()` is idempotent and results after `close()` are dropped (`ChapterOutlineStore`).

**A store's consumers subscribe to the fields they read, never to its whole snapshot** (ADR-117), since every tab is mounted. For the binding: `useBookBindingSelector(select)` for fields, `useBookBindingActions()` for operations, `useBookBindingUi()` for the provider's own state. A hidden tab showing a binding field passes `{ frozen: !isActive }`, which delays a value and drops nothing. A `useContext` re-renders its caller on every value change, whatever it destructures: a hook needing only a stable function takes it from the store's actions hook (`useDictionaryActions()`, ADR-117 addendum), never `useDictionary()`.

**When two async requests land in one place, only the latest-started may land.** Apply a result only if its request's count still matches (`useLibrary.ts`'s `scan`).

- Every way off the screen also retires the request and releases its double-click guard (`BookOpening`, ADR-118).
- Retiring drops the result, not the work: a sent Tauri command still writes Rust-side state.
- Share a counter only between requests producing the same output. `ChapterOutlineStore`'s mount fetch and `setOverride` both write `headers`, but only the fetch produces `candidates`: guard only the contended output.
- A queued operation takes the user's choice at the call, saved state at its turn: an earlier copy can undo a write ahead of it (`BookBindingStore`).

**State set inside an effect stays out of that effect's deps**, or it re-triggers itself.

**`exhaustive-deps` only sees what it can read at the call site.** List a ref returned by a custom hook by hand (`useReaderPanel`'s `scrollRef`). For a callback built by a factory use `useMemo(() => factory(...), deps)`, or `useState(() => factory(...))` when it never needs rebuilding (`useReaderEngine`); `useCallback(factory(...), deps)` warns even with correct deps.

## React state and context

**Store the question, derive the answer.** State holds only what the user did; anything computable from it and the live inputs is computed each render (the Add form's existing-entry notice is `findExistingEntry`). A stored decision also records the inputs it was made over and lapses when they change, or it silently covers one added since (a gather conflict's `decidedOver`). That is owed only to a decision that can be committed while its inputs are out of sight: the Worklist card records none, since Enter commits it as shown.

**A render-time "adjust state on prop change" block calls only this component's own setters.** A store operation (`workspace.leave()`) publishes to every subscriber mid-render: run it in an effect keyed on the prop.

**A state updater is pure**: React may run it twice, so no `throw` and no assigning an outer `let`. Check and compute from the closed-over value before `setState`; undo/redo-style history reads a ref.

**A provider's `value` is `useMemo`'d and every function in it `useCallback`-stable**, including those returned by a wrapped hook, or every consumer re-renders with the provider.

**There is one engine, above the tabs.** Consume it with `useEngine()`; never call `useTranslatorEngine` from a tab (a second engine silently shares the WASM singletons). Each tab shows an init failure itself: `EngineProvider`'s `ErrorBoundary` catches render failures only. Key anything holding translated output on `engineVersion`.

## Appearance travels as CSS variables, never as state

`useAppearanceSettings` is called only from `AppearanceManager.tsx`, and `applyAppearanceToCssVars` writes custom properties to the root (ADR-024). Anything the browser re-renders needs no wiring. **Anything measuring in JS must watch for the write itself** (`useAppearanceVersion`): a font change leaves every box as wide as it was, so `ResizeObserver` reports nothing. The Translator's typography is its inline `var(…)` style objects plus `.panel` in `TranslatorDisplayPanels.module.css`; matching it means reading both.

## The app runs in macOS WebKit, not Chrome or jsdom

Each of these passed in jsdom or Chrome and broke in the app:

- **Option/Alt hotkeys match `event.code` (`'Digit1'`), never `event.key`**: macOS remaps Option+key per layout. `preventDefault` too, or the character lands in the focused input.
- **A control reached with Tab needs `tabIndex={0}`**: WebKit leaves buttons and checkboxes out of the Tab order.
- **Enter-to-submit skips `keyCode === 229`, not just `isComposing`**: `compositionend` fires before the committing Enter's keydown, so an IME submits half-typed text.
- **A virtualized scroller needs per-row offsets and `overflow-anchor: none`**, or scroll anchoring pulls `scrollTop` back and the list sticks. Position each row at its own offset, never one slice shifted as a block. A fixed-height table renders through `VirtualTableBody` (GLOSSARY.md "Virtual table body"). Paint per row too: an opaque band from the global index, never one background on the spacer (a gradient that tall never painted) or a colour mixed with `transparent`.
- **A change WebKit stores in every element's style restyles the whole document, and no DOM write shows it.** Adding the first `wheel` listener on `window`, passive too, cost 22–35 ms per Reader open (#87, #90; mechanism inferred). Register a window listener once for the app's life, or use a React handler. `profile:reader --forced-reads --watch bisect` names the call that dirtied the style.

## Config is read and written through `appConfig.ts`

Read with `loadAppConfig()`; `window.electronAPI.loadConfiguration()` returns unvalidated data. `transformAppConfig()` (which `saveAppConfig()` wraps) is the only writer: a write that decides from what it read uses `transformAppConfig(current => ({ value, result }))`, never a load then a save. A component renders from `useAppConfig()`, not a mount-time copy. When a save rejects with "Couldn't read config.json; not saving over it", surface it, don't retry (GLOSSARY.md "Unreadable app files").

**A setting reaching `appConfig.ts` is not a setting reaching the engine**: an option the engine never reads is dropped silently. Wire it through a constructor option the receiving module reads, and test that it arrives.
