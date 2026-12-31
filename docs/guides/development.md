# Development Guide

Logging conventions, debugging tools, testing conventions, CI/CD, and production build requirements.

---

## Logging

Use the `logger` utility instead of `console.*` — it's a no-op in production (avoids overhead and exposing internals), except `logger.warn`/`logger.error` which always show.

```typescript
import { logger } from './utils/logger';
logger.log('Translation started:', text); // dev only
logger.warn('Dictionary not found:', dictId); // always
```

Scoped logging for component-specific logs: `createScopedLogger('Bookshelf')` returns a logger that prefixes messages with the component name.

An ESLint rule warns on new `console.*` usage (see `eslint.config.js`).

---

## Development Debugging Tools

**Every `window.*` debugging API must be wrapped in a dev-only guard** — `if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development')`. Exposing internal state in production leaks internals. There is none today: `window.electronAPI` is the app's own IPC wrapper, not a debugging API.

To see why a text translates as it does, run `bun run explain` ([troubleshooting.md](./troubleshooting.md), Step 0).

---

## Testing Infrastructure

**Test runner**: Vitest + React Testing Library. Config: `vitest.config.ts`, `src/test/setup.ts` (the `@tauri-apps` modules are auto-mocked here). `window.electronAPI` is a plain global that tests stub per file: `installFakeConfigDisk()` (`src/test/fakeConfigDisk.ts`) for config, a hand-built object elsewhere (ADR-014).

`bun run test` runs in watch mode; `bun run test --run` runs once (used by CI and pre-commit). See root `CLAUDE.md` for the "silent when piped" gotcha.

---

## CI/CD Pipeline

**GitHub Actions**: `.github/workflows/ci.yml`

**Automated checks** (runs on push and PR):

1. Rust tests (`cargo test --manifest-path src-tauri/Cargo.toml`), with the corpus tests skipped: CI has no novel library
2. Clippy over every target, tests and examples included (`bun run lint:rust`)
3. Type checking (`bun run type-check`)
4. Type checking of tests and JavaScript (`bun run type-check:ratchet`)
5. Linting (`bun run lint`)
6. Formatting (`bun run format:check`)
7. Tests (`bun run test --run`)

**Pragmatic CI philosophy**: CI catches development errors (types, lint, Rust and JS tests). Full production app builds (`bun run tauri:build`) are verified locally before releases, not in CI — build works locally, that's what matters for releases.

**Pre-commit hooks** (Husky + lint-staged, installed via `bun install`'s `prepare` script): the two doc checks (`bun run lint:docs`), Prettier and ESLint auto-fix on staged files, a full type-check when a staged `.ts`/`.tsx` file is under `src/` or `scripts/`, then the lint and type ratchets when any JS/TS file is staged.

---

## Production Build Requirements

See [CSP_SECURITY.md](../CSP_SECURITY.md) for the full CSP directive rationale.

**Test production builds before releasing**: `bun run tauri:build`, then open the built `.app` and manually check dictionary loading and translation in both tabs — this is not covered by CI (see CI/CD Pipeline above).

---

## Gotchas Reference

Moved to [gotchas.md](gotchas.md) — environment and tooling traps, JavaScript/TypeScript, types and imports, Rust, testing, and CSS.

---

## Dead-Code Deletion

Code that looks unused is a starting point, not a deletion list. This is the one checklist; the guides and scoped `CLAUDE.md` files point here.

**Before: is it really dead?** Search all of `src/`, the target's own directory included, with `git grep`. These hide a caller or fake one:

1. **Class dead is not file dead.** `export class Foo` and `export const foo = new Foo()` are separate exports. Check every export of a file before deleting the file.
2. **Call shapes.** Search `engine.X(`, `this.X(` and the optional `x.X?.(`: a `getDictionary\(` sweep missed `getDictionary?.('phrases')`. Follow a chain across the IPC seam into Rust.
3. **Shared names.** Confirm each hit belongs to this class, not to a sibling with the same method name. A hit can also be a comment.
4. **Dynamic imports**: `import(.*filename` across `src/`.
5. **JSDoc types.** Many `.js` files are typed by `@import {...} from` and `@type {import('...').X}`, so a live `.d.ts` may have no ES import.
6. **CSS `composes`.** Before deleting a `.module.css`, grep `composes.*from.*'./filename'` in every CSS file.
7. **Tests are callers, but not production ones.** An export used only in `__tests__/` stays if its tests cover real edge-case logic that needs the direct import. A trivial constant, or logic the public function already covers, goes.
8. **A trivial body can still be a named seam.** A function that looks like a rename may be what three files receive as an injected parameter.
9. **Check [deleted-symbols.md](./deleted-symbols.md) for "do not delete".**
10. **Written is not read.** A field filled in at every site looks alive on grep: search for its reads (`.data`). One that nothing read kept six JSON files in the bundle.
11. **Git may not hold all of it.** Compare `git ls-files <dir>` with `ls -A <dir>`: a tracked folder can hold ignored files that no checkout brings back. Move those to `~/.Trash` instead of deleting them.

The mistake runs the other way as well: a documented method with an `@example` can have no caller. A `dispose()` said to prevent a leak was never called, and the leak ran for months.

**After: what did it leave behind?** A green type-check and suite prove little, because orphans compile.

- **What only it used or read**: grep each helper, constant, toast id, type, field it wrote, dev-dependency and guard-test list entry, and each field that others fill in for it. A flag that told the store when to rebuild the old engine outlived it, kept looking alive by its tests (#174).
- **JavaScript callers of a method deleted from a TypeScript class**: grep the name in `*.js`, `*.jsx` and `.d.ts` option types. A `typeof x.m === 'function'` guard hides a dead call for good, and a call on a failure-only branch throws only there, so drive that branch in a test.
- **What its tests also pinned**: a deleted test file can hold the only tests of a module that stays. Read its test titles, not its name, and move those that test live code. The frame budget and frame clock (`FramePacing.ts`) were pinned only in the old Reader engine's tests, so nothing failed when both went (#174).
- **Names that fail no check**: grep the class and its methods with no file-type filter, since they also live in `*.d.ts` (`ElectronTypes.d.ts` included), `@import` lines, comments, file headers, the `fix:` messages of guard tests (`SourceConventionScan.test.js`), `docs/`, `GLOSSARY.md` and `.claude/skills/`.
- **The behaviour in words** (`invalidat` for an invalidation): ADRs, `GLOSSARY.md` and the text the user reads describe behaviour, not symbols, so a name-only sweep misses them. Comments keep the old mechanism's words too: after the engine went, `chunk`, `streaming` and `at its turn` still described a queue and a chunk plan that no longer existed (#174). When one of several senders of an event goes, read what its banner, toast and log say: the corruption banner went on blaming the dictionary cache after only the book cache could raise it (#177).
- **What its replacement checks and it did not**: folding a narrow operation into a general one adds the general one's refusals. The rules' On checkbox, moved to `updateRule`, met its conflict check, so one of two duplicate rules could not be turned off.
- **What you write about the deletion**: `git grep` each symbol an ADR addendum or `deleted-symbols.md` calls deleted. `lint:docs` skips both, and one addendum called the live `DictionaryReloadRegistry` deleted (#174).
- **A removed glossary entry**: read to the next `##` first, or a trailing paragraph is left orphaned.

The inverse: **changing who calls a function, what it returns or a text on screen falsifies every sentence that states it**, and `lint:docs` passes, since it checks only that names exist. Grep the function's name and the old on-screen text in `GLOSSARY.md`, comments and tests, and run the full suite. When writing such a sentence, say what kind of code calls it, not a closed list ("the sole caller", "called from A, B and C") or a universal ("every IPC wrapper checks it"): one exception makes it false, and nothing fails. For a list the code holds, name the constant, not its members: the glossary still gave three of the six `READER_ANSWER_FIELDS`.

**Replacing a mechanism orphans whatever it was the reason for, and nothing fails**: limits tuned to it, guards against it, comments and ADR index rows that explain by it. Grep the old mechanism's words (queue, frame, chunk), not only its deleted symbols, and measure each limit again. The chapter titles' batch size stayed at the JavaScript engine's 200 characters after the native engine made 2,000 cheap.

**Verify each batch:**

```bash
bun run type-check && bun run type-check:ratchet && bun run test --run
bun run tauri:dev  # catches a broken dynamic import(), which the checks above miss
```

---

## Related Guides

- [Architecture Guide](./architecture.md) - The engine, its index, the two tabs
- [Performance Guide](./performance.md) - Performance monitoring and optimization
- [Deleted Symbols](./deleted-symbols.md) - What's already been removed, and why
- [Troubleshooting Guide](./troubleshooting.md) - Debugging steps and resolved bug postmortems
