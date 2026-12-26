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

Scoped logging for component-specific logs: `createScopedLogger('TranslationEngine')` returns a logger that prefixes messages with the component name.

An ESLint rule warns on new `console.*` usage (see `eslint.config.js`).

---

## Development Debugging Tools

**Every `window.*` debugging API must be wrapped in a dev-only guard** — `if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development')`. Exposing internal engine/dictionary state in production enables reverse engineering and leaks internals; this is the one rule in this section that's actually load-bearing, not just a catalog of current APIs (those rot — grep `window\.` assignments in `src/` for the current list rather than trusting a hardcoded one here).

Two real examples of the pattern, current as of this writing: `window.translationEngine` (engine state; `dictionaryManager.getMemoryUsage()` and `.getGlobalStats()` are read from it) and `window.performanceDashboard.getStats()` (translation timing).

---

## Testing Infrastructure

**Test runner**: Vitest + React Testing Library. Config: `vitest.config.ts`, `src/test/setup.ts` (the `@tauri-apps` modules are auto-mocked here). `window.electronAPI` is a plain global that tests stub per file: `installFakeConfigDisk()` (`src/test/fakeConfigDisk.ts`) for config, a hand-built object elsewhere (ADR-014).

**API contract testing**: critical methods that must stay synchronous (e.g. `translate()`) are pinned with `expect(result).not.toBeInstanceOf(Promise)` — see `DictionaryManager.apiContract.test.js`. Add a case here before changing a hot-path method's sync/async shape.

`bun run test` runs in watch mode; `bun run test --run` runs once (used by CI and pre-commit). See root `CLAUDE.md` for the "silent when piped" gotcha.

---

## CI/CD Pipeline

**GitHub Actions**: `.github/workflows/ci.yml`

**Automated checks** (runs on push and PR):

1. wasm-core Rust tests (`cargo test --manifest-path wasm-core/Cargo.toml`)
2. src-tauri Rust tests (`cargo test --manifest-path src-tauri/Cargo.toml`), with the corpus tests skipped: CI has no novel library
3. Clippy over every target of both crates, benches included (`bun run lint:rust`)
4. WASM dev build (`bun run build-wasm-dev`), needed before the JS test suite can run
5. Type checking (`bun run type-check`)
6. Type checking of tests and JavaScript (`bun run type-check:ratchet`)
7. Linting (`bun run lint`)
8. Formatting (`bun run format:check`)
9. Tests (`bun run test --run`), which rebuild stale WASM first via `scripts/ensure-wasm-fresh.mjs`

**Pragmatic CI philosophy**: CI catches development errors (types, lint, wasm-core tests, JS tests). Full production app builds (`bun run tauri:build`) are verified locally before releases, not in CI — build works locally, that's what matters for releases.

**Pre-commit hooks** (Husky + lint-staged, installed via `bun install`'s `prepare` script): the two doc checks (`bun run lint:docs`), Prettier and ESLint auto-fix on staged files, a full type-check when a staged `.ts`/`.tsx` file is under `src/` or `scripts/`, then the lint and type ratchets when any JS/TS file is staged.

---

## Production Build Requirements

See [CSP_SECURITY.md](../CSP_SECURITY.md) for the full CSP directive rationale (`'wasm-unsafe-eval'`) and its mitigations — this section covers only what that doc doesn't.

**Vite WASM plugin order matters**: `wasm()` must come before the React plugin in `vite.config.ts`'s `plugins` array — WASM modules need to be processed before React transformation runs.

**WASM asset filenames must not be content-hashed** — wasm-pack's generated glue code imports the `.wasm` file by its literal name; Vite's default content-hashing breaks that import. `rollupOptions.output.assetFileNames` needs an explicit `.wasm` exception (`assets/[name][extname]`, no hash).

**Test production builds before releasing**: `bun run tauri:build`, then open the built `.app` and manually check WASM number processing, dictionary loading, and translation quality — this is not covered by CI (see CI/CD Pipeline above).

---

## Gotchas Reference

Moved to [gotchas.md](gotchas.md) — environment and tooling traps, JavaScript/TypeScript, types and imports, Rust/WASM, testing, and CSS.

---

## Dead-Code Deletion

Code that looks unused is a starting point, not a deletion list. This is the one checklist; the guides and scoped `CLAUDE.md` files point here.

**Before: is it really dead?** Search all of `src/`, the target's own directory included, with `git grep`. These hide a caller or fake one:

1. **Class dead is not file dead.** `export class Foo` and `export const foo = new Foo()` are separate exports. Check every export of a file before deleting the file.
2. **Call shapes.** Search `engine.X(`, `this.X(` and the optional `x.X?.(`: a `getDictionary\(` sweep missed `getDictionary?.('phrases')`. Follow a chain across the JS → WASM → Rust seam.
3. **Shared names.** Confirm each hit belongs to this class, not to a sibling with the same method name. A hit can also be a comment.
4. **Dynamic imports**: `import(.*filename` across `src/`.
5. **JSDoc types.** Many `.js` files are typed by `@import {...} from` and `@type {import('...').X}`, so a live `.d.ts` may have no ES import.
6. **CSS `composes`.** Before deleting a `.module.css`, grep `composes.*from.*'./filename'` in every CSS file.
7. **Tests are callers, but not production ones.** An export used only in `__tests__/` stays if its tests cover real edge-case logic that needs the direct import. A trivial constant, or logic the public function already covers, goes.
8. **A trivial body can still be a named seam.** `setStreamingText` looks like a rename, but three files receive it as an injected parameter.
9. **Console tools have no caller in the code.** `window.translationEngine` exposes every engine method to devtools, so decide on purpose. Check [deleted-symbols.md](./deleted-symbols.md) for "do not delete" too.

The mistake runs the other way as well: a documented method with an `@example` can have no caller. A `dispose()` said to prevent a leak was never called, and the leak ran for months.

**After: what did it leave behind?** A green type-check and suite prove little, because orphans compile.

- **What only it used**: grep each helper, constant, toast id, type, field it wrote, dev-dependency and guard-test list entry.
- **JavaScript callers of a method deleted from a TypeScript class**: grep the name in `*.js`, `*.jsx` and `.d.ts` option types. A `typeof x.m === 'function'` guard hides a dead call for good, and a call on a failure-only branch throws only there, so drive that branch in a test.
- **Names that fail no check**: grep the class and its methods in `*.d.ts` (`ElectronTypes.d.ts` included), `@import` lines, comments, file headers, `docs/`, `GLOSSARY.md` and `.claude/skills/`.
- **The behaviour in words** (`invalidat` for an invalidation): ADRs, `GLOSSARY.md` and the text the user reads describe behaviour, not symbols, so a name-only sweep misses them. When one of several senders of an event goes, read what its banner, toast and log say: the corruption banner went on blaming the dictionary cache after only the book cache could raise it (#177).
- **What its replacement checks and it did not**: folding a narrow operation into a general one adds the general one's refusals. The rules' On checkbox, moved to `updateRule`, met its conflict check, so one of two duplicate rules could not be turned off.
- **A removed glossary entry**: read to the next `##` first, or a trailing paragraph is left orphaned.

The inverse: **a second caller falsifies every "sole caller" and "the only phase that" claim.** Grep those phrases in `GLOSSARY.md`, comments and tests, and run the full suite.

**Verify each batch:**

```bash
bun run type-check && bun run type-check:ratchet && bun run test --run
bun run tauri:dev  # catches a broken dynamic import(), which the checks above miss
```

---

## Related Guides

- [Architecture Guide](./architecture.md) - Execution paths, semantic arrays, token contracts
- [Performance Guide](./performance.md) - Performance monitoring and optimization
- [Deleted Symbols](./deleted-symbols.md) - What's already been removed, and why
- [Troubleshooting Guide](./troubleshooting.md) - Debugging steps and resolved bug postmortems
