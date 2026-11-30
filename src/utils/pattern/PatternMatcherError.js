/**
 * A failure of the WASM pattern matcher itself: it was not ready, or its call returned failure.
 * `TwoPhasePatternProcessor` throws only this for the matcher, and `PatternStore.matchTokens`
 * counts only this as a matcher failure. Any other error from the processor (a JS error while
 * extracting tokens or building the variable cache, such as a read of a destroyed engine's
 * dictionaries) is the caller's, and propagates to `translateSinglePass`'s Phase 1 catch.
 */
export class PatternMatcherError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'PatternMatcherError';
  }
}
