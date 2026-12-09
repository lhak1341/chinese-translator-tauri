/**
 * `initialize` awaits the caller's `yieldFrame` between building the tries and the WASM
 * pattern processor, so each half lands in a frame of its own (#128). The engine makes no DOM
 * call itself: the yield is an option (`useTranslatorEngine` passes the real one).
 */
import { describe, test, expect, vi } from 'vitest';
import { createTranslationEngine } from '../TranslationEngine.js';

const dictionaries = {
  characters: { 林: 'lâm' },
  phrases: {},
  patterns: { X的Y: { translation: 'Y của X' } },
  properNouns: {},
  conversion: {},
};

describe('initialize and its yield option', () => {
  test('awaits the yield after the tries and before the pattern processor', async () => {
    const engine = createTranslationEngine();
    const order = [];
    const load = engine.dictionaryManager.loadDictionaries.bind(engine.dictionaryManager);
    vi.spyOn(engine.dictionaryManager, 'loadDictionaries').mockImplementation(async (d) => {
      await load(d);
      order.push('tries');
    });
    vi.spyOn(engine.patternStore, 'initializePatterns').mockImplementation(async () => {
      order.push('patterns');
    });
    /** @type {() => void} */
    let releaseFrame = () => {};
    const yieldFrame = vi.fn(
      () =>
        new Promise((resolve) => {
          order.push('yield');
          releaseFrame = () => resolve(undefined);
        })
    );

    const initialized = engine.initialize(dictionaries, {
      activeProperNouns: ['properNouns'],
      yieldFrame,
    });
    await vi.waitFor(() => expect(yieldFrame).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Held in the yield: the pattern processor waits for the next frame.
    expect(order).toEqual(['tries', 'yield']);

    releaseFrame();
    await initialized;
    expect(order).toEqual(['tries', 'yield', 'patterns']);
    engine.destroy();
  });

  test('initializes without one', async () => {
    const engine = createTranslationEngine();
    vi.spyOn(engine.patternStore, 'initializePatterns').mockResolvedValue(undefined);

    await engine.initialize(dictionaries, { activeProperNouns: ['properNouns'] });

    expect(engine.patternStore.initializePatterns).toHaveBeenCalledTimes(1);
    engine.destroy();
  });
});
