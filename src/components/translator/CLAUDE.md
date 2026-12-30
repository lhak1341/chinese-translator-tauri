# src/components/translator — the Translator tab

Covers `Translator.jsx` (one folder up), the panels here, and `useNativeTranslation` in `src/hooks`. General component rules: [`../CLAUDE.md`](../CLAUDE.md). `Translator.jsx` stays JavaScript.

## Running a translation

`useNativeTranslation` owns the text, the lit entry and what an Add needs (GLOSSARY.md "Native document"); the panels only draw.

- **What a store's notification puts in a ref (`held`, each panel's top line) is cleared after every draw**, by a layout effect with no deps. A run ended and begun in one update publishes twice and draws the same values, so an effect keyed on them is skipped, and the old place undid the user's scrolling later.
- **Word a failure's message for everything that can cause it, not the case that prompted it: list the callers first.** An index rebuild follows an edit, but also opening a book, a toggle and Cmd-R, so "Your last dictionary change is saved but not used…" was untrue after a book opened or Cmd-R (#181). Say what is true of the text now. `EngineIndexBanner` shows the fault, in both tabs. **Advice is a claim too: read the recovery before writing it.** The book cache banner asked for a restart "to ensure data integrity" when Rust had already recovered with the book intact, and its Restart button only reloaded the page, which leaves Rust running.
- **The panels are not virtualized**: a text is pasted, not a whole book, and a click redraws two lines at most (`NativeTextPanel`). Measure a tab switch with a very long text before changing that.
- **Translate stays enabled during a run**, and the same text pasted again goes on after Stop or a failure (`translateAgain`): the input does not change then, so no effect would see it.

## The dictionary reload

Cmd/Ctrl-R in either tab, and the button, run the one `useForceReload`, published through `registerDictionaryReload`. It reads the dictionaries, then the config, and starts no translation: the engine's index follows both, and the text follows the index. Its order is in the hook's header.

**Cache poisoning**, `useCachePoisoningGuard.ts`: it fires its own `toast.error`; don't toast again in the caller. The toast's text is in `poison_report.rs` and the banner's in `Translator.jsx`, and no test reads either: change both together.

## The JS↔TS boundary

`type-check` skips JavaScript; `type-check:ratchet` checks it, catching a missing import and a wrongly typed prop value. It does not catch handlers: a JS function's parameters are untyped there, so a `.tsx` prop type for a `Translator.jsx` handler is checked against almost nothing. After narrowing a handler type, trace the `.jsx` producer.
