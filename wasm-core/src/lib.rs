// WASM core of today's engine. Rules and traps: wasm-core/CLAUDE.md.
//
// - pattern_processor: the Phase 1 pattern matcher, exported as WasmPatternProcessor. It is the
//   only one; there is no JS fallback (ADR-101).
// - number_processor: the spec for JS NumberProcessor.js, run by tests only. Its #[wasm_bindgen]
//   was removed on purpose (ADR-041).

pub mod number_processor;
pub mod pattern_processor;

// Re-export WASM wrappers for JavaScript
pub use pattern_processor::wasm_wrapper::WasmPatternProcessor;

// Enable better error messages in debug mode
pub use console_error_panic_hook::set_once as set_panic_hook;
