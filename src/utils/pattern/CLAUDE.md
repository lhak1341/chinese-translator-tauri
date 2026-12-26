# src/utils/pattern — Phase 1

- **WASM is the only pattern matcher** (ADR-101). Nothing here matches, so a fix to matching goes in `wasm-core/src/pattern_processor/` and is checked with `cargo test --manifest-path wasm-core/Cargo.toml`. In vitest only `TranslationEngine.phase1.test.js` loads the real binary.
- **`PatternStore` alone decides whether Phase 1 runs**, counts matcher failures and shows every Phase 1 toast; its header has the rules. Do not add a failure counter, a flag or a pattern toast to the engine or `WasmPatternProcessor.js`. Throw `PatternMatcherError` only for a failure of the matcher: any other error stays uncounted, or a JS fault switches off a matcher that works.
- **Readiness is `isWasmPatternProcessorReady()`.** Do not build a second check from the wrapper's internals.
- **The variable cache's lookup stages live in `PatternVariableCache.js`**, not in `TwoPhasePatternProcessor`. Do not re-add a stage that reads `translated` off the tokens: Phase 1 runs on freshly tokenized text, so none is set. An untyped phrase is `'concept'`, not `'phrase'` (`resolveType`).

## What is a variable

Exactly X, Y, Z and `#`; a letter touching a lowercase letter is literal, and `#` always counts. Three implementations hold the rule: `PatternTemplateEngine.isVariableChar()` (used by the validator `PatternEntryRules.ts` and the Pattern Store; UI code asks `extractPatternVariables` which variables a text has and colours them with `highlightPatternVariables`, never `source.includes('X')`), `is_variable_at()` in `wasm-core/src/pattern_processor/variable.rs`, and `is_variable()` in `src-tauri/src/engine/patterns.rs` (ADR-121). `test-fixtures/pattern-variable-parity.json` pins all three: change it first, and never write a raw `[A-Z]` test.

## Variable types

- **`allowedVariableTypes` is compared in Rust as plain strings** (`matcher.rs::is_variable_type_allowed`), and Rust has no list of types. So a change to `src/constants/SemanticTypes.ts` needs no Rust change. One exception: `number` fills only `#` (`wasm-core/CLAUDE.md`).
- **An entry's own `metadata.semanticType` is authoritative**, in the fiction dictionaries too, which hold every type. The word heuristic runs only when it is absent.
