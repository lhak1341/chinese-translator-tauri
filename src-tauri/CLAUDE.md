# Tauri Backend — Gotchas

Rules for `wasm-core/` are in [`wasm-core/CLAUDE.md`](../wasm-core/CLAUDE.md), for the native engine in [`src/engine/CLAUDE.md`](src/engine/CLAUDE.md). What a shared helper does is in its doc comment; this file says which one you must use, and what goes wrong when you don't.

## One helper per kind of file access

The compiler asks for none of these, and a new command starts with none of them.

- **Writing any file: `write_atomic`.** Clippy rejects `fs::write`. Its `context` names the file in the user's error message, so pass the right noun.
- **Writing a dictionary: `write_dictionary_bytes`**, which drops the cached copy before and after the write; both are needed. Get the folder from `get_or_create_dictionary_dir`, since `get_dictionary_path` does not create it.
- **Reading a dictionary: `read_guarded`, by one of two doors.** `load_dictionary_file` serves the frontend through `DictionaryCache`. `read_dictionary_uncached` is for a job that reads many at once (`word_counts.rs`, `engine_index.rs`) and would push the ones in use out of the 5-entry cache. **A missing file is `{}`, not a failure, and is not cached** (ADR-053).
- **Dictionary JSON from outside: `validate_dictionary_payload`**, on every path in. Do not write its checks out again.
- **An id that becomes a file name: `validate_dictionary_id`.**
- **`config.json` and the other single JSON files: `load_json_file_with_default` and `save_json_file`** (size cap, depth cap, atomic). Reading one this way renames a damaged file aside, so a background job that only reads takes its own read (`read_json` in `word_counts.rs`).
- **A ZIP entry: `.take(MAX + 1)` while reading, then check the length.** The size the archive reports is the attacker's.
- **Cache keys are bare dictionary ids** (`get_cache_key`). A path would leak into logs, and a prefixed key makes every targeted invalidation do nothing, silently.

**A new App File** is one `BlobKind` variant and two one-line commands. In TS it also needs its `createAppFile` module, `CMD` entries and wrappers in `tauriAPI.ts`, and a row in `emptyAppFilePayloads.test.ts` and `UnreadFileNeverSavedOver.test.ts`. In docs: its filename in `EXTERNAL_PATHS` (`scripts/check-doc-claims.ts`), GLOSSARY.md "App file", the invalidate list in `docs/guides/gotchas.md` and the app-owned list in the root CLAUDE.md.

## What an error may say, and what it must

- **No error reaches the frontend with a path or file content in it.** I/O errors go through `sanitize_io_error`, those pushed into a response list included. `zip`, `serde_json` and Tauri plugin errors can carry file names, snippets or paths: replace them with fixed text (`.map_err(|_| "Failed to …".to_string())`), naming at most the dictionary id.
- **`Result<DictionaryResponse, String>` fails in two ways.** `Ok(DictionaryResponse::err(…))` lets the caller go on and roll back; `Err` leaves through `?` and skips the caller's rollback. Check which one a function uses before calling it from another.
- **A command whose second write may fail returns what is really there afterwards**, read again (`ok_with_dicts`), never a bare `ok()`. Twice the frontend showed a change that had not happened.
- **A cache lock found poisoned is reported only through `poison_report::record_mutex_poisoning`**, the `on_poison` hook: emitting the event directly skips its rate limit.

## Changing a file and something that names it

**Prepare in memory, move the file, save the config, and undo the move if the save fails.** Any other order can leave `config.json` naming a file that is gone. `rename_proper_nouns_dictionary_impl` is the only command that does this today. Its other rules hold for the next one too:

- An unreadable config refuses the change before anything moves; a missing one does not.
- Check that every target is free first (`collision_message`), the paired patterns file included: `fs::rename` overwrites without a word.
- Report a rollback that itself failed.

## Locks and long work

- **Never compute while holding a lock other commands need.** Clone the `Arc` out, release, then scan: `open_book_handle` for the open book, the one way in from outside `book_commands.rs`.
- **A command outlives the page that called it.** A reload (WebKit's crash recovery, the error screens' buttons) starts new frontend queues while the old command still runs, so order kept only in TypeScript breaks. A slow command that reads files and then replaces shared state holds a Rust lock over both (`turn` in `engine_index.rs`, #164).
- **One `Mutex` per cache** (ADR-068). A second one is what the old phantom-entry patches were for. After a panic `LruCache` empties itself, since its contents are suspect; `BookCache` keeps the open book on purpose, since an `Arc` replaced whole is never half-written.
- **`SystemTime` can go backwards**: subtract timestamps with `saturating_sub`.

## Text

`.len()` counts bytes, 3 per Chinese character: compare and rank with `.chars().count()`. `String::with_capacity` does take bytes, so leave `.len()` there.

## Building, checking, measuring

- **Never run `cargo fmt`.** The crate is not rustfmt-clean, so it rewrites code you didn't touch. Match the style by hand.
- **Bare `cargo check` skips the test modules**: a broken test signature shows only in `cargo check --tests` or `cargo test`.
- **CI builds on Linux, and with its own Rust version** (`wasm-core/CLAUDE.md`, "Toolchain posture"). An item whose only caller is behind `#[cfg(target_os = "macos")]` is dead code there, and fails there alone: give it the same cfg.
- **A measurement after a failed build runs the old binary.** A `grep` on the build's output hid the error, and a 30-run sweep gave one result for every setting. Build alone, check the exit status, and make one run that must differ before a sweep.
- **A `tauriAPI` wrapper proves nothing about use**, since `IpcCommands.parity.test.ts` demands one for every command. Count callers outside `tauriAPI.ts`, `lib.rs`, `.d.ts` files and the command's own tests.

## Testing commands

- **Put the work in an `_impl` function that takes paths and plain borrows**; the command only resolves the path, the dialog or the `State`. Test the `_impl` over a temp folder (`temp_test_dir`), with no `AppHandle` mock. For an open book use `book_commands::tests::cache_with_open_book`.
- **`DictionaryResponse` has no `Debug` or `PartialEq`**, so `assert_eq!` and `unwrap_err` on it do not compile: `match` instead.
- **What an LRU cache evicts is tested in `lru_cache.rs`.** `DictionaryCache`'s tests cover only its size and `invalidate`.

## Reader corpus tests

- **A file name from `read_dir` is NFD on macOS and a literal in source is NFC**, so `==` fails on a Vietnamese title though opening the path works. Match on the Chinese part, which has one form; the same goes for `ls | grep` on the library.
- **`SKIP_READER_CORPUS_TESTS=1` is not a green run.** Run plain `cargo test` after touching `book_loader.rs` or `chapter_outline.rs`. The library grows, and "corpus size changed" fails before any book is checked, so it hides every real mismatch. When the count moves, print elected against expected for every book with a temporary loop that does not panic, and class each mismatch (wrong expectation, wrong election, unsupported heading) before editing. A Chinese title key can also catch a new title.
- **A change to chapter election reaches only books never opened**: `books.json` keeps each book's `chapterOutline`, with no version, and a reopen uses it. Before calling such a fix done, read the user's `books.json` (never write it) for the affected titles and say whose outline has to be cleared.
