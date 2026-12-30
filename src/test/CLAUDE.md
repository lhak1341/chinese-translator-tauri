# src/test — Testing components and hooks

For tests under any `__tests__` folder that render a component or hook. General mock, timer and jsdom traps: [`docs/guides/gotchas.md`](../../docs/guides/gotchas.md#testing-gotchas).

## Mocks and fakes

**A test that depends on a module's own semantics (its lock, "same value saves nothing", a cache a Rust-side write drops) fakes that module's IPC edge, not the module**, since a hand mock re-implements the lock and drifts. `installFakeConfigDisk()` backs the real `appConfig` with a fake `config.json` (set a field on `disk.raw` to play a Rust write). It wraps `installFakeAppFile({ load, save }, initial)`, which fakes any App file's pair; the returned `load`/`save` are `vi.fn`s, so override one to play a failure. A hand mock is fine while `appConfig` is not what the test is about.

**Anything on a tab's mount path is a test change too, and its failures point at the wrong file.** Every tab mounts for real in a test rendering `TabbedInterface`, so a new toast or IPC call in a tab's mount effect reaches it: stub the tab.

**A context mock returns every field its consumers destructure and every export they import**; a missing one fails inside the consumer. A new provider, a field newly read from one, or a dependency added to a store needs every mock and hand-built fake updated (`useDictionary: () =>` mocks, `realStores.tsx`, each `createBookBindingStore(` or `createDictionaryStore(` in a test): grep them first, since a run of the touched files' tests never reaches them. `type-check:ratchet` finds only the typed ones. Keep pure helpers out of a mocked module (the binding's selectors live in `BookBindingStore.ts`).

- A mocked binding selector hands `select` a whole snapshot.
- A mock that reads refs must also notify (`useSyncExternalStore` over a version counter): tabs are memoized, so `rerender` with the same props skips them (`notifyContextChange` in `DictionaryManager.composition.test.tsx`).
- What a test feeds into effect deps keeps one identity across renders: hoist mocks with `vi.hoisted`, or run over the real stores (`configuration/__tests__/realStores.tsx`).

**A bare `vi.fn()` returns `undefined`, so a production `save().catch(log)` throws synchronously inside its caller.** Give the mock a resolved promise. Where a best-effort write must never break its caller, production wraps it in an async `try`/`catch` instead (`rememberReading` in `BookOpening.ts`).

## Hotkeys

**A test pressing a tab's hotkey renders under `<VisibleTabProvider initialTab="<tab>">`**: the default is `'reader'`, and ownership drops every other tab's keys with no error. Only that tab's own registration is mounted there, so an `'app'` key (Cmd+L's `focusSearch`) does nothing: pin its wiring instead.

## What jsdom lacks

- Missing: `navigator.clipboard`, `window.getSelection`, `Element.isContentEditable` (which every hotkey reads through `isEditableTarget`) and `ResizeObserver`. `setup.ts` does not mock the last: pass `react-resizable-panels`' components through as fragments, and `vi.stubGlobal` a no-op class for `useVirtualScrollRange` (its `containerHeight` stays `600`, so a small list renders fully).
- Every size and `getBoundingClientRect()` is `0`: stub the getters (`vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get')`) and the rects (`DictionaryEntry.test.tsx`). `scrollTop` is settable but fires no scroll event, so a scroll test dispatches the echo itself (`usePanelSync.test.ts`).
- **A custom element's own methods, so a kit component built on one can mount and then crash on its first new value.** `StatFigure` throws `willUpdate is not a function` from React's commit, which names no component of ours: stub it where a test changes the number (`Translator.test.tsx`).
- **Open the kit Select (Base UI) from the keyboard: focus the trigger, then ArrowDown or Space.** Once one Select in a file has opened by keyboard, a click stops opening a later one (cause not traced; `DictionaryManager.composition.test.tsx`).
- Inline styles read back normalized: hex as `rgb(…)`, `'0'` as `'0px'`, `border: 'none'` split into its parts (assert `borderStyle`). CSS Modules give real hashed names, so `getElementsByClassName(styles.x)` can assert that two elements share a class.
- Read-only sizes (`scrollHeight`) need `Object.defineProperty(node, 'scrollHeight', { get: () => 8000 })`.

## Rendering and events

- **`renderHook` dep objects are stable `const`s outside the callback**; an inline one is new each render and loops until out of memory. No DOM node is attached, so an effect that returns early on `!ref.current` never runs its body.
- **A key event's `target` is what the test dispatches on, not the focused element**: a guard reading `event.target` (`isEditableTarget`) sees focus only if you fire on that element; it still bubbles to `window`.
- An event on any descendant's text bubbles to its row's handler (`fireEvent.contextMenu`), with no `.closest()` walk. For a ref-callback node, capture it in the callback and fire on it.
- **To test state that holds only while an async call runs, give the mock a promise the test resolves**: assert, resolve, assert again. A flag set inside the mock proves only that the mock ran (an `isDeleting` test passed with the `setIsDeleting(true)` line removed).
- **Flush what mounting queued before the test acts**, or that leftover frame, timer or promise does the work the test credits to its own action. `useReaderPanels`' follower tests passed with the scroll handler removed, since the mount's sync frame aligned the panels: run it in the shared `setup()`.
- Set a fixture's final state before `render()`: mutating it later keeps the reference, so `useMemo` never sees it.
- To test a closure passed to a hook, mock the hook, capture the argument and call it (`VirtualRowComponent.test.tsx`). Test a plain function returning JSX inside a fragment.
- The kit's `TableHeader` is a `rowgroup` too, so `getByRole('rowgroup')` finds two in a whole table: the scroller is the last one (`RuleMatchesModal.test.tsx`).
- RTL adds an outer `div`: `div > div` also matches the component's own container.

## Stores and re-renders

**Test a store module directly, and keep a few provider tests for wiring.** An operation with no promise to await (`announceClosedBook`) needs one macrotask flush: `await new Promise((r) => setTimeout(r, 0))`.

**Unmounting does not close what a store opened, so earlier tests' stores still answer module-level events.** A binding store with a book open stays subscribed to `appConfig` until `announceClosedBook`, so a config write in a later test also calls the shared `setBookDictionarySet` spy for each of them, and "not called" fails though the code is right (it passes run alone with `-t`). Assert such an absence in the store's own tests, or close the book first.

**Count re-renders with `<Profiler onRender>` around the real component** under the real provider, with no mock (`BookBindingContext.renders.test.tsx`). A spy double needs `vi.mock` of the child, which poisons any sibling test asserting the real child's output: give it its own file.
