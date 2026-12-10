/**
 * WASM Pattern Processor Wrapper
 * Provides a JavaScript interface to the Rust/WASM pattern matcher.
 *
 * The matching itself (two phases, first-token indexing, composition, variable resolution) is
 * Rust: `wasm-core/src/pattern_processor/`. This module owns the instance's lifetime: init through
 * `WasmProcessorLifecycle`, retire on a panic, and the one `processTokensWasm` call.
 *
 * Performance: 0.07 ms per call at p50 (ADR-096).
 *
 * No fallback: if WASM fails to load, Phase 1 is skipped and the user is told (ADR-101).
 *
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 * CSP SECURITY NOTICE
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 *
 * This WASM module requires 'wasm-unsafe-eval' in Content Security Policy (CSP).
 *
 * WHY REQUIRED:
 * Under a script-src policy the WebView refuses to compile or instantiate any
 * WebAssembly unless the policy allows it. 'wasm-unsafe-eval' allows only that:
 * eval() and new Function() stay blocked, and the generated glue
 * (../../wasm/translation_wasm_core.js) uses neither.
 *
 * MITIGATIONS IN PLACE:
 * 1. WASM is loaded only from the app bundle (src/wasm/), never downloaded.
 * 2. The instance's expected methods are checked after creation (wasmInstanceCheck.js).
 * 3. Init retries transient failures with exponential backoff (WasmProcessorLifecycle.js).
 * 4. A failed init or a panic skips Phase 1 and the app keeps translating (ADR-101).
 *
 * The binary itself is not hashed (ADR-080): the hash would ship beside the binary, so it
 * could not detect tampering. Tampering with the bundle is a code-signing concern.
 *
 * CSP CONFIGURATION:
 * src-tauri/tauri.conf.json:23
 * "csp": "... script-src 'self' 'wasm-unsafe-eval'; ..."
 *
 * See: docs/CSP_SECURITY.md for the full analysis
 * ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 */

import { logger } from '../logger';
import { WasmProcessorLifecycle } from './WasmProcessorLifecycle';
import { registerCascadeHandler, fireCascadeRetire } from './WasmCascadeRegistry';
import { loadSharedWasmModule } from './WasmSharedModule';

const lifecycle = new WasmProcessorLifecycle({
  name: 'PatternProcessor',
  expectedMethods: ['initialize', 'processTokens', 'free'],
});

let wasmPatternProcessor = null;

function retireWasmPatternProcessorOnSharedPanic() {
  // @ts-ignore — __destroy_into_raw is a wasm-bindgen internal absent from the generated types
  wasmPatternProcessor?.__destroy_into_raw();
  wasmPatternProcessor = null;
  lifecycle.permanentlyFail();
}
registerCascadeHandler(retireWasmPatternProcessorOnSharedPanic);

/**
 * Initialize the WASM Pattern Processor
 * @param {Object} patternsDict - Pattern dictionary (e.g., {"X的Y": "Y của X"})
 * @returns {Promise<boolean>} True if initialization succeeded
 */
async function initializeWasmPatternProcessor(patternsDict) {
  const success = await lifecycle.initialize(async () => {
    const wasmModule = await import('../../wasm/translation_wasm_core.js');

    logger.debug('Initializing the shared WASM module...');
    await loadSharedWasmModule();

    const instance = new wasmModule.WasmPatternProcessor();

    const patternSuccess = instance.initialize(JSON.stringify(patternsDict));
    if (!patternSuccess) {
      throw new Error('Failed to initialize pattern processor with patterns');
    }

    logger.log('✅ WASM Pattern Processor initialized successfully');
    wasmPatternProcessor = instance;
    return instance;
  });

  if (!success) {
    // @ts-ignore — __destroy_into_raw is a wasm-bindgen internal absent from the generated types
    wasmPatternProcessor?.__destroy_into_raw();
    wasmPatternProcessor = null;
    logger.error('Pattern matching will not be available. Please check WASM configuration.');
  }

  return success;
}

/**
 * Process semantic tokens with two-phase pattern matching
 * @param {Array} semanticTokens - Array of semantic token objects
 * @param {Object} variableCache - Variable translation cache
 * @returns {Promise<Object>} Result object with { success: boolean, results: Array, error?: string }
 */
export async function processTokensWasm(semanticTokens, variableCache) {
  // Degrade gracefully instead of throwing: patterns enhance translation quality but aren't
  // essential. TwoPhasePatternProcessor gates on isWasmPatternProcessorReady() first, so this
  // guard is only a backstop; without it a null processor would throw a TypeError into the
  // catch below, which retires every WASM processor.
  if (!wasmPatternProcessor) {
    return {
      success: false,
      results: [],
      error: 'WASM Pattern Processor not initialized - skipping pattern processing',
    };
  }

  try {
    // Synchronous WASM, so no timeout is possible (docs/guides/gotchas.md).
    // processTokens takes/returns JSON strings — zero JS interop inside WASM Rc borrow window
    const results = JSON.parse(
      wasmPatternProcessor.processTokens(
        JSON.stringify(semanticTokens),
        JSON.stringify(variableCache)
      )
    );
    return {
      success: true,
      results: results ?? [],
    };
  } catch (error) {
    const errorMsg = `WASM pattern processing error: ${error.message}`;
    logger.error('❌ Error in WASM pattern processing, skipping patterns:', error);
    fireCascadeRetire();

    // No toast here: PatternStore decides what the user sees (ADR-101).
    // MEDIUM FIX: Return structured error object
    // Log error but don't block translation - patterns are quality enhancement
    // Translation can continue without patterns (proper nouns + phrases + characters still work)
    return {
      success: false,
      results: [],
      error: errorMsg,
    };
  }
}

/**
 * Check if WASM Pattern Processor is ready to use (available and not failed)
 * @returns {boolean} True if WASM is loaded, initialized, and has not failed
 */
export function isWasmPatternProcessorReady() {
  return lifecycle.isReady;
}

/**
 * Re-initialize pattern processor with new patterns
 * @param {Object} patternsDict - New pattern dictionary
 * @returns {Promise<boolean>} True if re-initialization succeeded
 */
export async function reinitializeWasmPatternProcessor(patternsDict) {
  if (!lifecycle.reset()) return false;
  // @ts-ignore — __destroy_into_raw is a wasm-bindgen internal absent from the generated types
  wasmPatternProcessor?.__destroy_into_raw();
  wasmPatternProcessor = null;
  return initializeWasmPatternProcessor(patternsDict);
}

// Start loading the shared WASM module at import time, so the first
// initializeWasmPatternProcessor call (which has to wait for patternsDict) doesn't
// block on network I/O during the critical translation path. loadSharedWasmModule() is safe to
// call concurrently and a failed load is simply tried again by the lifecycle's own init;
// creating the WasmPatternProcessor instance still waits for patternsDict.
if (import.meta.env.MODE !== 'test') {
  loadSharedWasmModule()
    .then(() => logger.debug('🔥 WASM PatternProcessor module pre-warmed'))
    .catch((err) => logger.warn('WASM PatternProcessor pre-warm failed (non-critical):', err));
}
