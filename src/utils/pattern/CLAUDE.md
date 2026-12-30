# src/utils/pattern — what a pattern's variables are

The engine matches patterns in Rust (`src-tauri/src/engine/patterns.rs`). Nothing here matches: this folder holds what the dictionary forms and the Candidate finder need to know about a pattern.

## What is a variable

Exactly X, Y, Z and `#`; a letter touching a lowercase letter is literal, and `#` always counts. Two implementations hold the rule: `PatternTemplateEngine.isVariableChar()` (used by the validator `PatternEntryRules.ts`; UI code asks `extractPatternVariables` which variables a text has and colours them with `highlightPatternVariables`, never `source.includes('X')`) and `is_variable()` in `src-tauri/src/engine/patterns.rs`. `test-fixtures/pattern-variable-parity.json` pins both: change it first, and never write a raw `[A-Z]` test.

The longest numeral a `#` takes is also written twice, `MAX_NUMERAL_SPAN` (`Numerals.ts`) and `LONGEST_IN_PATTERN` (`numbers.rs`), pinned by `NumberVariableSpan.sourceScan.test.js`.

## Variable types

- **`allowedVariableTypes` is compared in Rust as plain strings**, and Rust has no list of types. So a change to `src/constants/SemanticTypes.ts` needs no Rust change. One exception: a number fills only `#`, and `#` takes only a number.
- **An entry's own `semanticType` is authoritative**, in the fiction dictionaries too, which hold every type.
