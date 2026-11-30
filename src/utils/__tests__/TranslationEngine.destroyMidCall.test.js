/**
 * A call still running when its engine is destroyed, against the real WASM binary (2026-11-30).
 * Cmd+R destroyed the engine under a Reader chunk; the chunk's Phase 1 read the disposed
 * dictionaries, and its sentence chunks, counted as matcher failures, toasted "attempt 1/3" and
 * then "turned off". Two guards stop that: `destroy()` retires the Pattern Store, and only a
 * `PatternMatcherError` counts. Each is pinned on its own in PatternStore.test.js; this pins
 * the pair end to end. The WASM mocks are TranslationEngine.phase1.test.js's.
 */
import { test, expect, vi } from 'vitest';
import { createTranslationEngine } from '../TranslationEngine.js';
import { isWasmPatternProcessorReady } from '../wasm/WasmPatternProcessor.js';

vi.mock(
  import('../../wasm/translation_wasm_core.js'),
  async (importOriginal) => await importOriginal()
);
vi.mock(import('../wasm/WasmSharedModule.js'), async () => {
  const core = await import('../../wasm/translation_wasm_core.js');
  const fs = await import('fs');
  let loading;
  return {
    loadSharedWasmModule: () =>
      (loading ??= core.default({
        module_or_path: fs.readFileSync('src/wasm/translation_wasm_core_bg.wasm'),
      })),
  };
});

vi.mock(import('../toast'), () => ({
  default: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), default: vi.fn() },
}));

import toast from '../toast';

const dictionaries = {
  characters: { 这: '这', 些: '些', 书: 'sách', 籍: 'tịch', 说: 'nói', 好: 'tốt' },
  phrases: { 书籍: { translation: 'sách vở', allowAsPatternVariable: true } },
  patterns: { 这些X: 'những X này' },
  properNouns: { 墨子: 'Mặc Tử' },
  conversion: {},
};
// Forty sentence chunks, so a batch of them is past Phase 1's start when the destroy lands.
const text = '墨子说这些书籍好，'.repeat(40) + '。';

test('destroying the engine under a running call neither counts pattern failures nor toasts', async () => {
  const engine = createTranslationEngine();
  await engine.initialize(dictionaries, { activeProperNouns: ['properNouns'] });
  expect(isWasmPatternProcessorReady()).toBe(true);
  const reportFailure = vi.spyOn(engine.patternStore.failureTracker, 'reportFailure');

  const call = engine.translateWithSegments(text).catch(() => null);
  await new Promise((resolve) => setTimeout(resolve, 0));
  engine.destroy();
  await call;

  expect(reportFailure).not.toHaveBeenCalled();
  expect(toast.warning).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
}, 60_000);
