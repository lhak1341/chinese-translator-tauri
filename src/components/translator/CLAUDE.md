# src/components/translator — Translator and engine lifecycle

Covers `Translator.jsx` and `EngineContext.jsx` (one folder up), `full-translation/`, and the engine, streaming, reload and highlighting hooks in `src/hooks`. General component rules: [`../CLAUDE.md`](../CLAUDE.md). Which hook feeds which (the `executionCtx`/`forceReloadCtx` fan-in) is in `Translator.jsx`'s SECTION 2 banner.

## Hook owners

- **Highlighting**, `useHighlightInteraction.ts` (GLOSSARY.md "Click-to-Highlight Lifecycle"): state is one `LitUnit`, and `resolveHighlights` derives what each panel shows, so add no state field for something it can derive. The Original and Full Translation panels both get `litIndex`. The hook also owns the click-scroll timer and the Character-Only scroll effect; don't re-inline either in Translator.
- **Translation output**, `useTranslationResults.js`: named operations only. `setError` (destructured as `setTranslationError`) and `setStatusMessage` clear every array with the text.
- **Streaming**, `useStreamingTranslation.js`: `throttledStreamingState` for the UI (100 ms, the only throttle, ADR-105) and `latestPartialText`, unthrottled, for a run that ends early.
- **Cache poisoning**, `useCachePoisoningGuard.ts`: it fires its own `toast.error`; don't toast again in the caller.
- **Engine internals**: never reach into `semanticArrayBuilder` or `properNounTranslations` from `Translator.jsx`.

## Engine lifecycle: `EngineContext` / `useEngine()`

Only one engine may exist at a time: the WASM pattern and number processors are module-scope singletons. `EngineContext.d.ts` lists the exposed fields. What it cannot tell you:

- **`EngineProvider`'s `ErrorBoundary` never sees an init failure.** The provider's own hooks run outside it, and `reinitializeEngine` reports through `initError`. So each tab shows one itself (the Translator's error panel, `ReaderEngineErrorBanner`). The native engine's failures never reach `initError`: they are the index fault that `EngineIndexBanner` shows in both tabs.
- **A tab that moves to the native engine stops following today's engine's state, not only its calls.** Replacing the translate calls leaves everything that reads `enginePhase`, `initError` or `engineVersion`: `ReaderEngineErrorBanner` still said "this book stays in Chinese" over a translated page (#166), and readiness and cache versions had to change too. Grep the tab for all three when moving it.
- **`engineVersion` counts constructed engines, not dictionary edits.** A dictionary edited on disk without a reload does not bump it, correctly: the running engine has not seen the edit either.
- **`reinitializeEngine(rawDictionaries, options)` is the only door, and never throws.** It resolves `{ ok: true } | { ok: false, error }`; read that outcome outside React, since `enginePhase` is async state. Pass raw, unfiltered dictionaries. For a force reload pass `forceConfigReload: true` instead of calling `invalidateAppConfig` yourself.
- **The init lock lives inside it.** A call arriving mid-init is queued, and queued calls collapse into one run with the latest arguments (GLOSSARY.md "Engine Reinitialization"). `handleForceReload` must not add a lock of its own.
- **Destroy-before-replace is structural.** `runEngineInit` destroys the outgoing engine first, on every path. The swap and `destroyEngine()` are each one `engineAccess.replace` turn (ADR-085 addenda), so they wait for the engine call in flight. So never call `reinitializeEngine` from inside an `engineAccess.run` callback (it would wait on itself), and await `destroyEngine()`. It does nothing while an init runs: that engine is half-built, and the reload's own rebuild is queued behind it.
- **Dictionary priorities are not an engine option**: `priorityOf` (`utils/dictionary/DictionaryIdClassifier.ts`) is the one ladder.
- **`showReadinessOverlay` must not test `initializationError`.** When init fails, adding `!initializationError` hides the overlay and lets users work against a broken engine.

## Running a translation

- **A cancelled or timed-out run is inert (`TranslationRunner.ts`).** A new callback or setter inside the task goes through `guard(...)` or sits after the last `await`, where an aborted run never arrives because the engine throws first. When `cleanup` gets `superseded: true`, a newer run owns the streaming flags: leave them.
- A run ended early by preempt, timeout or engine error writes `latestPartialText()` to `translatedText` in the `catch`; a plain `TranslationCancelledError` does not (ADR-105).
- **`translateText` resolves `{ status: 'done', text }` or `{ status: 'skipped', reason }`** (`TranslateTextOutcome`). Every skip has already toasted or logged, so a caller returns quietly (`useAutoTranslateTrigger`) or throws (`useReloadRetranslate`, which `useForceReload` reports). A timeout or any cancel still rejects, and `useAutoTranslateTrigger` toasts every rejection as an error. So code that cancels a run for a reason of its own (the move to the native engine) also makes `translateText` resolve `skipped` for it.
- **Only `Translator.nativeEngine.test.tsx` renders `Translator.jsx`, for which engine is asked, so logic written inside `translateText` is untested.** Put the stateful part behind a hook with its own test and leave Translator a one-line call. Extracting `translateText`, or only its guards or error mapping, was declined (ADR-091).
- **`cancelAllTranslations()` returns `{ count, cleanupComplete }`, not a Promise.** Await `cleanupComplete` when `count > 0`; awaiting the call itself waits for nothing.
- **`consumeReloadTransition()` is called once, at the top of `useAutoTranslateTrigger`'s effect, before any early return**: it reads and updates the previous reload state together, so a skipped call breaks reload-skip detection.

**Before "fixing" a stale closure, trace every caller: the frozen value may be what lets a path through.** Two on purpose, both for the retranslate that runs inside the reload window, before `useForceReload` clears the flag:

- `translateText` reads `isDictionaryReloading` from its render's closure. A live flag would refuse the reload's own retranslate.
- `translateCharacterOnly` has no reload guard, and must not get one: `useReloadRetranslate` calls it in that window, so a live check would silently drop the character-only retranslate. User-driven callers guard themselves. Its identity must also stay stable across reload toggles, since `useAutoTranslateTrigger` lists it in its deps.

## The native engine's path (`config.translator.nativeEngine`, #170)

`useNativeTranslation` owns it (GLOSSARY.md "Native document"); the panels only swap what is inside their scrollers.

- **While it is on, today's hooks get `todaysInput`, which is empty.** That is what keeps the trigger, a reload and the deferred retranslate off today's engine, and what starts today's translation when the setting goes off. A new hook that translates the input takes `todaysInput` too.
- **The setting is taken up when the tab is shown**, since `EngineAccess` refuses a hidden Translator: turned off behind another tab, the text would stay untranslated.
- **A Reader-triggered reload defers nothing here** (`handleReaderReload`). The deferred retranslate and the trigger would both run once the setting is off, and the second cancels the first with an error toast.
- **What a store's notification puts in a ref (`held`, each panel's top line) is cleared after every draw**, by a layout effect with no deps. A run ended and begun in one update publishes twice and draws the same values, so an effect keyed on them is skipped, and the old place undid the user's scrolling later.
- **Word a failure's message for everything that can cause it, not the case that prompted it: list the callers first.** An index rebuild follows an edit, but also opening a book, a toggle and Cmd-R, so "Your last dictionary change is saved but not used…" was untrue after a book opened or Cmd-R (#181). Say what is true of the text now.
- **The panels are not virtualized**, as on today's engine: a text is pasted, not a whole book, and a click redraws two lines at most (`NativeTextPanel`). Measure a tab switch with a very long text before changing that.
- **Translate stays enabled during a run**, and the same text pasted again goes on after Stop or a failure (`translateAgain`): the input does not change then, so no effect would see it.

## The JS↔TS boundary

`type-check` skips JavaScript; `type-check:ratchet` checks it, catching a missing import and a wrongly typed prop value. Neither catches:

- **Handlers.** A JS function's parameters are untyped there, so a `.tsx` prop type for a `Translator.jsx` handler is checked against almost nothing. After narrowing a handler type, trace the `.jsx` producer.
- **Hand-written `.d.ts` files.** A key added to `EngineProvider`'s `value` is added to `EngineContext.d.ts` by hand. `engineConformance.ts` checks the `TranslationEngine` interface's member names against the class, not their signatures. The `Translator.jsx` → `useTranslationResults.js` hop is unchecked. An `as any` at one consumer hides a wrong declaration from the next: trace the producer.

## `ClickableTranslationOptimized` paragraphs

It breaks on every `\n` with an inline `useMemo`. `groupSegmentsIntoParagraphs` is no substitute: it detects Chinese indentation, which the Vietnamese text does not have. Empty paragraphs are kept so the source's blank lines render (`.paragraph`'s `min-height: 1lh` gives them height), so do not guard the flush with `currentParagraph.length > 0`.
