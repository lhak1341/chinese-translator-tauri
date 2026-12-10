# Content Security Policy and WASM

Why the app's CSP allows `'wasm-unsafe-eval'`, and what protects the WASM binary. The policy itself is the `csp` key in `src-tauri/tauri.conf.json`.

## Why `'wasm-unsafe-eval'` is there

The pattern matcher (Phase 1) is a WASM module. Under a `script-src` policy a browser refuses to compile or instantiate WebAssembly unless the policy allows it, and `'wasm-unsafe-eval'` is the narrowest source that does. It allows only WebAssembly: `eval()` and `new Function()` stay blocked, which `'unsafe-eval'` would not do. The generated glue (`src/wasm/translation_wasm_core.js`) uses neither.

Without it, the module fails to load and Phase 1 is skipped.

`script-src` has no `'unsafe-inline'`. The `sha256-` sources in `style-src` are `@lhak/style`'s `STYLE_HASHES` (NumberFlow's shadow-root styles and Motion's empty `<style>`); `src/__tests__/CspStyleHashes.test.ts` fails if one is missing.

## What protects the binary

- **It comes only from the app bundle.** `src/utils/wasm/WasmSharedModule.js` is the one loader. It fetches a URL fixed at build time, never one from user input or the network. Keep it that way: a WASM URL that user data can reach would remove the main protection.
- **Tampering with the bundle is a code-signing concern.** Tauri code signing (and macOS notarization) covers the embedded frontend assets.
- **A corrupt or mismatched binary fails init.** `WebAssembly.instantiate` rejects a corrupt file, and `src/utils/wasm/wasmInstanceCheck.js` rejects an instance missing an expected method (strict, ADR-080 addendum).

## When WASM fails

`WasmProcessorLifecycle.js` retries a transient init error with exponential backoff, up to `MAX_RETRIES` times. If it still fails, or a panic retires the module, Phase 1 is skipped and an error toast says so. There is no JavaScript fallback for patterns (ADR-101). The other four phases are plain JavaScript and keep working.

## Removed: the binary hash check

A SHA-256 check of the binary against a bundled manifest was deleted on 2026-10-06 (ADR-080). The manifest shipped beside the binary, so anyone able to rewrite one could rewrite the other: it caught corruption, not tampering, and a stale manifest disabled pattern processing in a production build. Do not add a hash step back unless the expected hash is held outside the bundle.

## When to revisit

After a major `wasm-bindgen` update, or before adding any source to the policy. Search the generated glue for `eval(` and `new Function(`: if either appears, this policy blocks it.
