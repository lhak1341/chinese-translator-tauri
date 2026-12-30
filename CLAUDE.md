# Chinese-Vietnamese Translation App

React/Tauri desktop app translating Chinese novels to Vietnamese, with a translation engine in Rust.

---

## Essential Commands

```bash
cargo check --manifest-path src-tauri/Cargo.toml  # NOT cd + cargo — zoxide breaks it
cargo test --manifest-path src-tauri/Cargo.toml
bun run lint:rust  # clippy over every target, warnings denied (CI); cargo does not track clippy.toml, so touch a .rs file after editing it or the cached pass stands
bun run test --run  # default reporter prints ~nothing when backgrounded/piped — silence ≠ hung; check `ps` CPU or add --reporter=verbose before assuming a stall. There is no `basic` reporter: that flag dies at startup. `bunx vitest --run <path>` for one file
bun run type-check  # 0 errors expected; excludes test files and checks no JavaScript (checkJs: false)
bun run lint:docs  # markdown allowlist; a scoped CLAUDE.md holds at most 12,000 characters; every backticked name and path in a live doc must exist (ADRs and deleted-symbols.md exempt; spans with spaces and `file.rs:fn()` forms go unchecked)
bun run explain "<text>" [--book <title part>]  # why a text translates as it does: the real engine and production dictionaries; the chosen entries, the splits and entries that lost, and the step that decided. Run it before reading code (docs/guides/troubleshooting.md, Step 0)
bun run type-check:ratchet  # tests and src/ JavaScript (tsconfig.test.json); any new error fails, counts in .type-ratchet-baseline.json only fall; errors are keyed by full message, so a type change rewords existing errors in untouched files into "new" ones: fix those literals, never raise the baseline. A count that falls (a deleted test file) also exits 1; the pre-commit hook lowers and stages the baseline itself, so commit rather than running `:baseline` by hand (auto mode refuses it)
```

The full test run, `bun run lint` (the ratchet) and `git commit` (pre-commit hook: prettier, eslint, a full `tsc --noEmit`, then the lint and type ratchets over the whole tree, tests included) take over 300 s cold (warm on 2026-11-30: commit 18 s, `type-check:ratchet` 5–8 s, full suite 65 s) and each load every core: run them one at a time with `run_in_background`, never side by side. In parallel, untouched engine tests fail on load (`Failed to start forks worker`, 30 s hook timeouts; 2026-11-14) and pass when rerun alone. After a commit, check `git log` rather than trusting the exit code.

Tauri-wide conventions (standard scripts, lint ratchet, deploy, WebView limits, app-data and sandbox rules): `tauri-app-dev` skill.

---

## Architecture

**One engine, in Rust** (`src-tauri/src/engine/`, ADR-121), translates every text of both tabs: it cuts the text into pieces no entry can split, covers them with entries by the scoring rule (fewer entries, then word counts, then the longer first entry), and writes the finished text with a span for each entry. Its rules start as cases in `src/test/fixtures/engine-cases.json`; read `src-tauri/src/engine/CLAUDE.md` before changing one.

**Every highlight comes from the engine's spans.** Never search for a word in the output. Both tabs read an answer with `readNativeLines` (`src/utils/reader/NativeLines.ts`).

---

## Critical Constraints

**DO NOT modify dictionaries** without permission. Production: `~/Library/Application Support/com.lhak.chinese-translator/dictionaries/`. When permission is given for a bulk edit (of a dictionary or any app-owned JSON below), make it with `scripts/edit-app-json.py` (unsandboxed, `--dry-run` first), never a hand-written rewrite: it refuses while the app runs (the app saves its cached copy over the edit), and refuses a file that does not re-serialize byte for byte, so the diff is only the transform's; it backs the file up first. What a transform must check itself is in the script's docstring.

**App-owned files** in `~/Library/Application Support/com.lhak.chinese-translator/`: dictionaries, `transform-rules.json`, `config.json`, `appearance.json`, `books.json`, `intentional-duplicates.json` (the Worklist's intentional marks). Editing any of them follows the `tauri-app-dev` app-data rules (unsandboxed write and read, full quit and relaunch). Dated ZIPs of them all: `com.lhak.chinese-translator.backups`, beside that folder (ADR-122).

**Large files are intentional.** Can extract: pure functions → `src/utils/`; single-concern hooks → `src/hooks/`. Cannot extract: anything using `setState`, refs, or requiring 10+ parameters. **Intentionally JavaScript (never TypeScript):** `Translator.jsx`.

---

## Where Everything Else Lives

This file stays short on purpose — everything task-scoped moved to where it's discoverable when you actually need it:

- **Tooling/environment gotchas** (repo-wide search and ad-hoc scripts importing `src/` — read before either; Edit tool silent-failure modes, test placement, regex Unicode traps, Rust command guards) → [`docs/guides/gotchas.md`](docs/guides/gotchas.md).
- **Deleted-symbols history** — what's already been removed; check before recreating anything that looks missing, and before deleting a method with no production callers (contract tests look dead on grep) → [`docs/guides/deleted-symbols.md`](docs/guides/deleted-symbols.md).
- **Debugging steps, resolved bug postmortems, and the "verify claims before acting" discipline** (Explore subagents and architecture-review reports both fabricate/overstate specifics — always re-verify with `Grep`/`Read` before deleting or citing, and before presenting a candidate run the prior-decision greps in troubleshooting.md: rounds 23, 28 and 30 shipped candidates an ADR addendum or scoped `CLAUDE.md` had already declined) → [`docs/guides/troubleshooting.md`](docs/guides/troubleshooting.md).
- **Engine rules and tests** → `src-tauri/src/engine/CLAUDE.md`; the commands and app data around it → `src-tauri/CLAUDE.md`.
- **`src/utils/` contracts** → `src/utils/CLAUDE.md` and the ones in its folders.
- **Component and hook contracts** → `src/components/CLAUDE.md`, which points at `translator/` (`Translator.jsx`, highlighting), `src/utils/ui/` (hotkeys) and `src/test/` (component tests); dictionary, rules and reader have their own.
- **Domain glossary** (what a module is, in this codebase's own vocabulary) → `GLOSSARY.md`; grep it for the term, since it is too large to read whole.
- **Architectural decisions** → `docs/adr/`; adding or superseding one has a checklist at the top of `docs/adr/README.md`.

📖 [Architecture](docs/guides/architecture.md) · [Development](docs/guides/development.md) · [Troubleshooting](docs/guides/troubleshooting.md) · [Hotkeys](docs/HOTKEYS.md) · [ADRs](docs/adr/) · [CSP Security](docs/CSP_SECURITY.md)
