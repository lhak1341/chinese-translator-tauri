# Tauri Backend — Gotchas

Rules for the engine are in [`src/engine/CLAUDE.md`](src/engine/CLAUDE.md). What a shared helper does is in its doc comment; this file says which one you must use, and what goes wrong when you don't.

## One helper per kind of file access

The compiler asks for none of these, and a new command starts with none of them.

- **Writing any file, a dictionary included: `write_atomic`.** Clippy rejects `fs::write`. Its `context` names the file in the user's error message, so pass the right noun. Get the dictionary folder from `get_or_create_dictionary_dir`, since `get_dictionary_path` does not create it.
- **Reading a dictionary: `read_dictionary_file`, always from the disk.** Put no cache in front of it: Cmd-R once got an old copy, which the next edit would have saved over a change made outside the app (#177). **A missing file is `{}`, not a failure** (ADR-053).
- **Dictionary JSON from outside: `validate_dictionary_payload`**, on every path in. Do not write its checks out again.
- **An id that becomes a file name: `validate_dictionary_id`.**
- **`config.json` and the other single JSON files: `load_json_file_with_default` and `save_json_file`** (size cap, depth cap, atomic). Reading one this way renames a damaged file aside, so a background job that only reads takes its own read (`read_json` in `word_counts.rs`).
- **An App File read in Rust is unrepaired; the app reads the same file only after its TypeScript repair.** So a value the app treats as absent still counts here (a book bound to a generic dictionary). Make the same repairs, and pin both sides with a fixture of raw records, damaged ones included (`book-active-names.json`): a fixture of valid ones agrees while the two differ.
- **A ZIP entry: `.take(MAX + 1)` while reading, then check the length.** The size the archive reports is the attacker's.

**A new App File** is one row in `app_files!` (`dictionary_commands.rs`), which also puts it in every backup, two one-line commands and its name in `test_app_file_filenames_are_the_ones_on_disk`. In TS it also needs its `createAppFile` module, `CMD` entries and wrappers in `tauriAPI.ts`, and a row in `emptyAppFilePayloads.test.ts` and `UnreadFileNeverSavedOver.test.ts`. In docs: its filename in `EXTERNAL_PATHS` (`scripts/check-doc-claims.ts`), GLOSSARY.md "App file", the invalidate list in `docs/guides/gotchas.md` and the app-owned list in the root CLAUDE.md.

**A command that rewrites many dictionary files at once** starts with a safety copy and does not run without it (`backups::before_import`, ADR-122).

**Whatever deletes old files is told what is in use, and counts its own by-products apart.** A restore makes a safety copy and then cleans up, so it deleted the backup it was reading, and restores pushed out the copy from before an import (`prune` and `kept` in `backups.rs`, ADR-122 addendum). Test such a rule by repeating the user's action past the limit, not only by counting what is kept.

**Rust cannot list an enum's variants, so a hand-written `ALL` can miss a new one and nothing fails.** Generate the enum and its list from one table (`app_files!`), or, for a list whose order matters, write an exhaustive `match` in a test, so a new variant does not compile until someone looks at the list (`pattern_ids_match_the_typescript_list`).

## What an error may say, and what it must

- **No error reaches the frontend with a path or file content in it.** I/O errors go through `sanitize_io_error`, those pushed into a response list included. `zip`, `serde_json` and Tauri plugin errors can carry file names, snippets or paths: replace them with fixed text (`.map_err(|_| "Failed to …".to_string())`), naming at most the dictionary id.
- **`Result<DictionaryResponse, String>` fails in two ways.** `Ok(DictionaryResponse::err(…))` lets the caller go on and roll back; `Err` leaves through `?` and skips the caller's rollback. Check which one a function uses before calling it from another.
- **A command whose second write may fail returns what is really there afterwards**, read again (`ok_with_dicts`), never a bare `ok()`. Twice the frontend showed a change that had not happened.
- **A command that skips some files names them**: `success` with `error` set and the names in `message`, which the Dictionary tab shows in its banner (export, import). Dropping one with `.ok()?` told the user a partial export was whole.

## Changing a file and something that names it

**Work out every move and prepare the config in memory, check every target, move the files, save the config last, and undo the moves if a step fails (`carry_out`).** Any other order can leave `config.json` naming a file that is gone. `rename_proper_nouns_dictionary_impl` is the only command that does this today. Its other rules hold for the next one too:

- An unreadable config refuses the change before anything moves; a missing one does not.
- Check that every target is free before the first move (`FileMove::target_is_free`), since `fs::rename` overwrites without a word: the paired patterns file too, even when there is none to move, or a leftover one is taken over. A file is not in its own way: this disk ignores case, so plain `exists()` refused a change of capitals.
- Report a rollback that itself failed, naming the files.

## Locks and long work

- **Never compute while holding a lock other commands need.** Clone the `Arc` out, release, then scan: `open_book_handle` for the open book, the one way in from outside `book_commands.rs`.
- **A command outlives the page that called it.** A reload (WebKit's crash recovery, the error screens' buttons) starts new frontend queues while the old command still runs, so order kept only in TypeScript breaks. A slow command that reads files and then replaces shared state holds a Rust lock over both, taken inside the function that does the work, not in the command (`EngineIndex::rebuild`, #164). One that waits for a file dialog and then writes what a page holds in memory checks that its page is still there (`import_for_live_page`).
- **One `Mutex` per cache**: value and bookkeeping under two locks drifted apart (ADR-068). A poisoned lock whose value is only replaced whole (`BookCache`, `EngineIndex`) is taken silently with `PoisonError::into_inner`; a cache edited in place would have to empty itself.
- **`SystemTime` can go backwards**: make a subtraction of two timestamps saturate at zero.

## Text

`.len()` counts bytes, 3 per Chinese character: compare and rank with `.chars().count()`. `String::with_capacity` does take bytes, so leave `.len()` there.

## Building, checking, measuring

- **Never run `cargo fmt`.** The crate is not rustfmt-clean, so it rewrites code you didn't touch. Match the style by hand.
- **Bare `cargo check` skips the test modules**: a broken test signature shows only in `cargo check --tests` or `cargo test`.
- **CI builds on Linux, and with its own Rust version**: it installs the current stable and can fail on a lint yours lacks. Before pushing: `rustup toolchain install <ver> -c clippy`, then `RUSTUP_TOOLCHAIN=<ver> bun run lint:rust`. Warnings are errors locally too (`/.cargo/config.toml`); fix the cause rather than adding `#[allow(...)]`. An item whose only caller is behind `#[cfg(target_os = "macos")]` is dead code there, and fails there alone: give it the same cfg.
- **A measurement after a failed build runs the old binary.** A `grep` on the build's output hid the error, and a 30-run sweep gave one result for every setting. Build alone, check the exit status, and make one run that must differ before a sweep.
- **To try a private module on real data**, copy the app data to the scratchpad and append a temporary `#[test]` that reads the folder from an env var; run it with `--release … -- --nocapture`, then write the file back and delete the copy. An example cannot reach private functions, and no command has to run on the live folder. For public ones (`elect`, `EngineIndex`) a throwaway file in the examples folder is enough.
- **A `tauriAPI` wrapper proves nothing about use**, since `IpcCommands.parity.test.ts` demands one for every command. Count callers outside `tauriAPI.ts`, `lib.rs`, `.d.ts` files and the command's own tests.

## Testing commands

- **Put the work in an `_impl` function that takes paths and plain borrows**, or in a method of the managed state it changes (`EngineIndex::rebuild`), the order of its steps and its lock included; the command only resolves the path, the dialog or the `State`. A step a test cannot cause (a dialog's answer, the page dying meanwhile, a disk that fills mid-write) comes in as a closure, so the order around it is tested too (`import_for_live_page`, `write_then_rename`). Test the `_impl` over a temp folder (`temp_test_dir`), with no `AppHandle` mock. For an open book use `book_commands::tests::cache_with_open_book`.
- **`DictionaryResponse` has no `Debug` or `PartialEq`**, so `assert_eq!` and `unwrap_err` on it do not compile: `match` instead.
- **Assert a file name's capitals on the folder listing, not with `exists()` or a read**: the Mac's disk accepts either form, so those pass when nothing was renamed. A test that needs that clash gets `#[cfg(target_os = "macos")]`, since CI's disk tells the two apart.
- **To test that work waits for a lock, hold the lock in the test**, start the work on a thread, and assert after a short sleep that it is not finished. Racing threads and comparing their results can pass with the lock removed, since a second lock may already keep the results apart. This needs a unit test in the module, where the lock is in reach (`a_rebuild_and_a_launch_recount_wait_for_their_turn` in `engine_index.rs`).

## Reader corpus tests

- **A file name from `read_dir` is NFD on macOS and a literal in source is NFC**, so `==` fails on a Vietnamese title though opening the path works. Match on the Chinese part, which has one form; the same goes for `ls | grep` on the library.
- **`SKIP_READER_CORPUS_TESTS=1` is not a green run.** Run plain `cargo test` after touching `book_loader.rs` or `chapter_outline.rs`. The library grows, and "corpus size changed" fails before any book is checked, so it hides every real mismatch. When the count moves, print elected against expected for every book with a temporary loop that does not panic, and class each mismatch (wrong expectation, wrong election, unsupported heading) before editing. A Chinese title key can also catch a new title.
- **What a chapter change reaches depends on the half it touches.** Election reaches only books never opened: `books.json` keeps each book's `chapterOutline`, with no version, and a reopen uses it. Before calling such a fix done, read the user's `books.json` (never write it) for the affected titles and say whose outline has to be cleared. The header list (`build_headers`) is built again on every open, so a change there reaches every book and moves no election: prefer it when the outline is wrong but the elected pattern is right (#83).
- **Try a new limit at several values, and print each book's elected pattern at each.** One that passes the corpus test can sit between two that fail: filtering election's hits at 40 characters changed no book, at 35, 50 and 60 it changed one. To count false headers without printing book text, check whether each number continues its neighbours'.
