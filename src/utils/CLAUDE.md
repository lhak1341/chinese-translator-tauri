# src/utils — Gotchas

The app files, and rules that hold across this folder. Rules for one folder load with that folder:

- [`reader/`](reader/CLAUDE.md): the Reader's window, lines and highlight
- [`dictionary/`](dictionary/CLAUDE.md): saved data, what a key can match
- [`pattern/`](pattern/CLAUDE.md): what a pattern's variables are
- [`text/`](text/CLAUDE.md): searching
- [`ui/`](ui/CLAUDE.md): hotkeys

The engine is Rust: [`src-tauri/src/engine/CLAUDE.md`](../../src-tauri/src/engine/CLAUDE.md).

---

## Code that looks redundant and is not

- **A stand-in that can also be empty reads a real value as absent.** `||` loses a limit of `0`, `if (cached)` repeats the work for a cached `null`, and a query tested after folding drops input that folds away. Test the absence itself (`!== undefined`, the raw text's `trim()`).
- Before deleting anything, use the [Dead-Code Deletion](../../docs/guides/development.md#dead-code-deletion) checklist, and confirm that an entry here still has a production caller before honoring it: two once defended code that never ran.

---

## Implementations that must move together

Two copies of one rule drift, and no test sees it at the seam. Derive the copy from one owner, or pin both with a shared fixture; change the fixture first. Logic that uses the same data at a different granularity is not a copy.

| Rule                            | Copies                                                                                                                              | Pinned by                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| The names a book is read with   | `validateBookRecord` then `activeProperNounsOfBook()`; `active_names` in `src-tauri/src/word_counts.rs`, which reads the raw record | `src/test/fixtures/book-active-names.json`   |
| Which characters are variables  | `PatternTemplateEngine.isVariableChar()`; `is_variable()` in `src-tauri/src/engine/patterns.rs`                                     | `test-fixtures/pattern-variable-parity.json` |
| The longest numeral a `#` takes | `MAX_NUMERAL_SPAN`; `LONGEST_IN_PATTERN` in `src-tauri/src/engine/numbers.rs`                                                       | `NumberVariableSpan.sourceScan.test.js`      |

---

## State has one owner

Each of these once had copies, and the copies drifted.

- **App file cache, lock and unread refusal: `createAppFile`** (`appFile.ts`; GLOSSARY.md "App file"). A file's module supplies only IPC calls, a parser and its failed-read behavior: no `let cache`, hand-made lock or `unread` flag, and no save that is not a `transform`. A component reads one only through `useAppFile` (`src/hooks`), never a mount-time load effect.
- **Every call of the engine: `nativeCalls`** (`reader/ReaderEngine.ts`), for both tabs. There is no queue: the engine holds no state between calls and runs off the page's thread.

📖 `// @ts-check` patterns and testing gotchas: [`docs/guides/gotchas.md`](../../docs/guides/gotchas.md#ts-check-coverage) ([testing](../../docs/guides/gotchas.md#testing-gotchas)).
