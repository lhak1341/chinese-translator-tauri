# ADR-117: Binding Consumers Select Their Fields

**Status:** Decided (supersedes ADR-064)
**Date:** 2026-12-09

## Context

ADR-064 kept `useBookBinding()` as one context value and declined a selector hook, until a profile showed binding events re-rendering while a book was being opened. #110 measured it: a reopen published twice before its pages landed and once after, and each publish re-rendered every `useBookBinding()` consumer in every tab, hidden ones included. That was 7–27 ms of render per click frame, 4–18 ms of it the hidden Configuration tab, and put the click frame over 50 ms in 10 of 42 runs. The decision was made in #111.

## Decision

1. `announceOpenBook` publishes `isApplying: true` in the same `set` as `openBook` and `binding`, so a reopen publishes once before its pages and once after.
2. Consumers read the binding through `useBookBindingSelector(select)` (`useSyncExternalStore` over the store, re-rendering only when the selected value changes), `useBookBindingActions()` (one stable object) and `useBookBindingUi()` (`isDialogOpen` and `fictionDictionaries`, which are the provider's React state). `useBookBinding()` is deleted. Only the binding dialog selects `isApplying`.
3. `ConfigurationManager` takes `isActive` and selects its binding fields with `frozen: !isActive`: hidden, it keeps the values it last showed, and reads the live ones on its first render once shown.

## Reasoning

- Two contexts, one for the actions and one for the snapshot, would still re-render every snapshot consumer on `isApplying: false`, which lands near the Reader's mount frame. A selector re-renders only the dialog.
- Configuration has to be frozen as well: a reopen after Back changes `isBookOpen` for real, so no selector skips it. Freezing delays a value rather than dropping an event (`src/components/CLAUDE.md`, "Gating a reaction…"), and nothing can act on the tab's rows while it is hidden.
- `<Activity mode="hidden">` was ruled out: it hides with `display: none`, which resets inner scrollers, and tears down the hidden tab's effects.

## Consequence

A new binding consumer selects the fields it shows, never the whole snapshot. Pinned in `BookBindingStore.test.ts` ("what an open publishes"), `BookBindingContext.renders.test.tsx` (an `isApplying` change re-renders the dialog and no other consumer) and `useDictionaryConfigManagement.binding.test.tsx` ("Configuration while its tab is hidden"). The timing gate is measured on the last ticket in the #111 chain.

## Addendum (2026-12-12): the Dictionary Store's stable reads

The rule reaches the Dictionary Store too. `useDictionary()` is one context value that changes on every write, so any `useContext` of it re-renders on every edit, even a hook that only takes the stable `getDictionarySnapshot` from it. `BookReader` is memoized and mounted behind the Dictionary tab, and two of its hooks did that (`useCandidateFinder` and `useDictionaryModals`), so every Dictionary-tab edit rendered the Reader's body again. The cost per render was not measured: the change was made for the rule, not for a profile (architecture review 2026-12-12, candidate #2).

- `DictionaryProvider` also publishes `useDictionaryActions()`: `getDictionaries`, `getDictionarySnapshot`, `subscribeDictionaries` and `subscribeRenames`. All four are built from the store alone, so the value never changes after mount. The writers stay out until their stability is checked.
- A consumer that reads the dictionaries when it acts (an opener, a run) uses `useDictionaryActions()` and reads the snapshot at that moment. A consumer that renders dictionary contents keeps `useDictionary()`, and lives in the subtree that shows them: the Candidate finder's adder and dismissals are read inside `CandidateFinderPanel`, which is mounted only while open.
- `useDictionary()` stays whole: most of its consumers render the dictionaries anyway. A field selector over the store is not added; reopen that when a consumer needs one field and re-renders too often.

Pinned in `BookReader.dictionaryWrites.test.tsx`: under the real provider, a write does not render `BookReader`'s body, with the Candidate finder closed or open, and renders the open panel again.
