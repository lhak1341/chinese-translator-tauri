# Content Security Policy

The policy is the `csp` key in `src-tauri/tauri.conf.json`.

`script-src` has no `'unsafe-inline'`, `'unsafe-eval'` or `'wasm-unsafe-eval'`: the app runs only its own bundled scripts, and no WebAssembly (the last module went with the old engine, ADR-121). A dependency that needs one of them fails only in a production build, since dev is relaxed. Before adding a source back, find out what asked for it.

The `sha256-` sources in `style-src` are `@lhak/style`'s `STYLE_HASHES` (NumberFlow's shadow-root styles and Motion's empty `<style>`); `src/__tests__/CspStyleHashes.test.ts` fails if one is missing.

Tampering with the bundle is a code-signing concern: Tauri code signing (and macOS notarization) covers the embedded frontend assets.
