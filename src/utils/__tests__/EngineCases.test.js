/**
 * The shared case list (src/test/fixtures/engine-cases.json) against today's engine, with the real
 * WASM binary. The native engine runs the same list in src-tauri/tests/engine_cases.rs, which also
 * checks the spans; this side checks the text and the entries it was built from. Where the two
 * should differ, a case's "today" block holds this engine's answer and why (ADR-121).
 */
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { createTranslationEngine } from '../TranslationEngine.js';
import { isWasmPatternProcessorReady } from '../wasm/WasmPatternProcessor.js';
import { compareByTokenIndex } from '../highlighting/TextPositionMapper';
import { containsHan } from '../text/TextTokenizer';
import fixture from '../../test/fixtures/engine-cases.json';

vi.mock(
  import('../../wasm/translation_wasm_core.js'),
  async (importOriginal) => await importOriginal()
);
vi.mock(import('../wasm/WasmSharedModule'), async () => {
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

/**
 * The [source, translated] units of a result, in text order. A source is compared without its
 * spaces: a phrase's unit leaves them out, a pattern's keeps them.
 */
function units({ original, translated, metadata }) {
  return original
    .map((source, i) => ({
      pair: [source.replace(/\s/g, ''), translated[i]],
      tokenIndex: metadata[i].tokenIndex,
    }))
    .sort((a, b) => compareByTokenIndex(a.tokenIndex, b.tokenIndex))
    .map(({ pair }) => pair)
    .filter(([source]) => containsHan(source)); // Latin runs and digits are units here, not entries
}

/** The kinds of span an entry makes; the rest is marks, plain text and characters with no entry. */
const ENTRY_KINDS = new Set(['pattern', 'name', 'number', 'phrase', 'character']);

/** What the case expects here: the entries of its span list, unless "today" says otherwise. */
function expected(testCase, reading) {
  const { text, spans } = testCase.today?.[reading] ?? testCase[reading];
  const entries = spans
    .filter(([source, kind]) => ENTRY_KINDS.has(kind) && containsHan(source))
    .map(([source, , output]) => [source.replace(/\s/g, ''), output]);
  return { text, entries };
}

describe("shared engine cases: today's engine", () => {
  beforeAll(async () => {
    // Any pattern makes the store load the matcher; without one the run would prove nothing.
    await createTranslationEngine().initialize({ patterns: { 这些X: 'những X này' } }, {});
    expect(isWasmPatternProcessorReady()).toBe(true);
  }, 30_000);

  test('a case where the engines differ says why, and does differ', () => {
    const differing = fixture.cases.flatMap((testCase) =>
      testCase.today ? [{ testCase, today: testCase.today }] : []
    );
    expect(differing.length).toBeGreaterThan(0);
    for (const { testCase, today } of differing) {
      const { why, ...answers } = today;
      expect(why, testCase.name).toMatch(/\S/);
      expect(Object.keys(answers), testCase.name).not.toEqual([]);
      for (const reading of Object.keys(answers)) {
        expect(answers[reading], testCase.name).not.toEqual(testCase[reading]);
      }
    }
  });

  test.each(fixture.cases)('$name', async (testCase) => {
    const engine = createTranslationEngine();
    await engine.initialize(testCase.dictionaries, {
      activeProperNouns: testCase.active ?? ['properNouns'],
    });

    const full = await engine.translateWithSegments(testCase.text);
    const characterOnly = await engine.translateWithCharactersOnly(testCase.text);

    const seen = ({ translatedText, semanticArrays }) => ({
      text: translatedText,
      entries: units(semanticArrays),
    });
    expect({ full: seen(full), characterOnly: seen(characterOnly) }).toEqual({
      full: expected(testCase, 'full'),
      characterOnly: expected(testCase, 'characterOnly'),
    });
    engine.destroy();
  });
});
