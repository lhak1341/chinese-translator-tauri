# wasm-core

The Phase 1 pattern matcher that today's engine runs as WASM (`pattern_processor`), and a number spec that only tests run (`number_processor.rs`).

**A native engine in `src-tauri/src/engine` will replace this crate and `TranslationEngine.js` (ADR-121).** Until it does, today's engine is not fixed to match it: where the two should differ, the answer goes in the `today` block of a case in `src/test/fixtures/engine-cases.json` (`src-tauri/src/engine/CLAUDE.md`).

## A pattern that does not fire gives no error

Every gate below has the same symptom, so work through them as a checklist. `bun run explain` shows which candidates were refused.

- **Index lookup is by first char.** `get_index_key` (`index.rs`) files a pattern under the first char of its first literal (`传` for `传奇级X`). Look up with the token's first char, never its whole value: `传奇` finds nothing.
- **Variable span.** A letter variable reaches as far as the longest non-number key in the cache (`letter_variable_span`, ADR-115); Phase B widens that to cover its Phase A results. Never pass a span from anywhere else: a fixed cap of 6 silently dropped 245 proper nouns. `#` has its own bound, and everything that reads a span goes through `span_cap` (ADR-097). Patterns that start with `#` sit in `by_first_literal_wide`; in the narrow map they are dropped silently, and in `always` they double the median call time.
- **Phase B length rule.** A Phase B match over protected tokens must be strictly longer, in chars, than the Phase A match it covers (`get_max_phase_a_length`).
- **Types.** `is_variable_type_allowed` is the one type check, shared by the matcher and the Phase A bonus. `semanticType: "$X"` resolves at match time, and Phase B tests the resolved type, so a wrong type on the inner result kills the composite.
- **`#` takes only numbers, and numbers fill only `#`.** The parser injects that constraint. The number entries come from `src/utils/pattern/NumberVariable.js`, and only when some pattern contains `#`.
- **`#o` in a template is the ordinal reading** (`nhất` for 1, `tư` for 4, otherwise the cardinal). The cache entry's `ordinal` fills it, and `build_result` tries longer names first. The Chinese side still writes `#`.
- **Two competing `allowAsPatternVariable: true` patterns.** The longer outer one can win Phase A, take the tokens the inner one needed, then fail the length rule above. Set it to `false` on the outer pattern.
- **Phase 1 may be off.** `PatternStore` disables it after repeated matcher failures, or at once after a panic, and there is no JS fallback (ADR-101). If a rebuilt binary seems to change nothing, the old one probably tripped this: reload the dictionaries or the WebView.

**A result's indices are not positions in `semantic_tokens`** (ADR-098). `start_index` and `end_index` count the caller's full token array, whitespace and punctuation included. Convert with `position_of` or `position_after` before slicing or walking `semantic_tokens`; comparing result indices with each other needs no conversion. Test with gaps in `original_index`, or the mistake cannot show.

## Which match wins

- **Phase A** (`select_non_overlapping_phase_a`): own chars plus `compute_composite_bonus`, the chars an outer pattern would add around this candidate. So a shorter candidate wins when it enables a longer composite. If the wrong one wins, check that the loser's type passes the outer pattern's `allowedVariableTypes`, then the tie-break in `calculate_priority` (fewer variables wins).
- **The leading and trailing bonuses are not mirror images**, so a test of one proves nothing about the other. Trailing stops at the next variable, then adds that variable's longest direct cache hit. Leading keeps only the last literal run before the variable. When a pattern has literals on both sides, both must match for either to count.
- **At one position** (`find_best_pattern_match`): longer, then fewer variables, then higher priority, then whichever came first. That last step means any change to how candidates are gathered must keep their original order, literal-starting before variable-starting, or it changes output.
- **Try literal-starting and variable-starting patterns together at every position**, in both phases. Trying the second only when the first is empty skips patterns silently.
- **Variable-before-variable span: the shortest valid one** (`resolve_variable_with_lookahead`). The loop runs longest to shortest and must not break on the first hit, or the first variable takes the tokens the next one needs.
- **`detect_hierarchical_composition` checks token range containment before comparing text.** Unrelated matches often share a common Vietnamese word.
- **`translation_source` strings must be in JS's `PHASE_PRIORITIES`.** An unknown one ranks below the character fallback, with no error. `TranslationSourcePriority.sourceScan.test.js` checks production literals, not those in test modules.

**Reproduce production state, not only its scale.** Small hand-made cases have given confident wrong answers about correctness (three patterns hid an interference that the real dictionary showed), speed (an empty cache rated a filter 2–7x faster that was 2–3x slower in production) and input shape (whole passages panicked where the engine's short chunks never do). Use the real `patterns.json`, a realistic cache, and the token arrays the engine really sends; the `corpus-ab` skill has the harness. For one question, a throwaway cargo example (`cargo run --example <name>`, sandbox off, deleted after) that calls `parse_patterns_dict` and `process_tokens` is enough. Before a bulk rewrite of `patterns.json`, run old and new through it and diff the output.

## Number spec and parity

**`number_processor.rs` is a spec, not dead code** (ADR-041, which to read before proposing its deletion). Do not add `#[wasm_bindgen]` back. `NumberProcessor.js` is what runs; `test-fixtures/number-parity.json` pins it, this file and the native engine to the same conversions.

- **When two implementations disagree, look for the narrower one.** It truncates its input instead of failing: a shorter token window, a regex that lists fewer forms, a stricter range check. 三千二百十五 once became 3200 this way. So assert the end index, not only the text, and after widening one limit look for a second behind it.
- **Keep the `(.*)` remainder in `THOUSANDS_RE` and `HUNDREDS_RE`.** JS's top-level `CONVERSION_PATTERNS` must stay enumerated, since it decides how many characters to consume.
- **A parity test must call production code and assert on the result.** One that re-implements the algorithm, or ends in `let _ = result`, cannot fail on a wrong answer.
- Offsets returned to JS are UTF-16 units (`encode_utf16().count()`), never `chars().count()`.

## Before calling code live, dead or hot

Trace the real caller, on real text. A comment, a `cfg` gate and a name that sounds like the hot path have each been wrong here.

- Dictionary lookup is the JS trie in `DictionaryManager`; nothing in this crate does it.
- A `#[cfg(target_arch = "wasm32")]` gate can outlive its reason: check that the code still uses something wasm-only.
- **To remove or rename a `pub` item, or change a `parse_pattern` argument, let the compiler find the callers:** `cargo build --tests`, then `bun run lint:rust` for `benches/`. Grep misses positional arguments and the inline test modules.
- After deleting a module, drop any dependency only it used from `Cargo.toml`.

## The JS boundary

- **No JS call inside a `#[wasm_bindgen]` method.** One made while the instance is borrowed has panicked and left the borrow stuck, so every later call threw "recursive use of an object detected" until a reload. Take and return JSON strings through `serde_json`, and time from the JS side. The error returns do build a `JsValue`; that is accepted, because the callers discard the instance after a throw.
- **A new field on a struct that JS sends must be an `Option<T>` or have `#[serde(default)]`**, or be added on the JS side too: one missing field fails the whole batch.
- **Validate values, not types, on what Rust returns.** Serde already guarantees that a field which is not an `Option<T>` is present and well typed. What goes wrong is an index out of range, as `isPatternMatchInBounds` checks.
- **`web-sys` is a wasm32-only dependency**, since a console call would abort a native `cargo test`. Gate each call with `#[cfg(target_arch = "wasm32")]`, and put any other JS-bound crate in the same `Cargo.toml` table.

## Build profile and debug-build panics

`bun run dev`, `bun run tauri:dev` and `bun run test` can all leave a debug binary in `src/wasm/`, over a release one. Never time that: it was about four times slower on one input. To profile, run `bun run build-wasm`, then `bunx tauri dev` or `./node_modules/.bin/vite`. Both builds write to `src/wasm/`, which is what the app loads.

Debug builds check overflow and assertions, and release builds do not. If a WASM panic does not reproduce under `cargo test`, suspect one of these:

1. The shadow stack ran out in a deep unoptimized call chain: split the work across calls.
2. A stale FinalizationRegistry callback, where a JS wrapper dropped its instance without `__destroy_into_raw()`. It trips an assertion in `alloc/rc.rs`, and the fix is in JS (`src/utils/wasm/CLAUDE.md`).
3. A `lazy_static` or `Regex` first used while the instance is borrowed. The exported code has neither today; if you add one, initialize it in the constructor and run `.find("")` on each regex there, as `NumberProcessor::new` does.

To narrow a location, log checkpoints with a gated `web_sys::console::log_1`, and remove them before committing.

## Toolchain posture

- **Warnings are errors locally, as in CI** (`/.cargo/config.toml`), but CI installs the current stable Rust and can fail on a lint your version lacks. Before pushing: `rustup toolchain install <ver> -c clippy`, then `RUSTUP_TOOLCHAIN=<ver> bun run lint:rust`. The Linux gap is in `src-tauri/CLAUDE.md`. Fix the cause rather than adding `#[allow(...)]`: a dead-code lint here once marked a real parity hole.
- **wasm32 linker flags go in `/.cargo/config.toml`**, never as an inline `RUSTFLAGS=` in a `package.json` script, which leaks into host builds that Apple's linker rejects.
- **Do not run `cargo fmt` on this crate.** It has never been formatted, so every file shows drift, and a mass reformat would bury the `git blame` that liveness checks rely on. Fix only lines your diff touches; check one file with `rustfmt --check <path>` from inside `wasm-core/`.

## Tests

A `pub(crate)` function cannot be reached from `wasm-core/tests/`: test it in its own file's `mod tests`. Everything else goes in `wasm-core/tests/`.
