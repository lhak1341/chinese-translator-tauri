import { describe, expect, test } from 'vitest';
import { createGlossCache, glossOf } from '../CharacterGloss';

const characters = { 天: 'thiên', 上: 'thượng', 的: { translation: 'đích' } };

describe('glossOf', () => {
  test('reads each Han character in characters, one word each', () => {
    expect(glossOf('天上', characters)).toBe('thiên thượng');
  });

  test('reads an object value by its translation', () => {
    expect(glossOf('的', characters)).toBe('đích');
  });

  test('keeps a run of non-Han characters as written, as one word', () => {
    expect(glossOf('X的Y', characters)).toBe('X đích Y');
    expect(glossOf('天AB3上', characters)).toBe('thiên AB3 thượng');
    expect(glossOf('乔-天', characters)).toBe('乔 - thiên');
  });

  test('keeps a Han character characters lacks as written', () => {
    expect(glossOf('天地', characters)).toBe('thiên 地');
  });

  test('with no characters dictionary, the source as written', () => {
    expect(glossOf('天上', undefined)).toBe('天 上');
  });
});

describe('createGlossCache', () => {
  test('answers from its cache while characters is the same object', () => {
    const gloss = createGlossCache();
    const dict: Record<string, string> = { 天: 'thiên' };
    expect(gloss('天', dict)).toBe('thiên');
    dict['天'] = 'trời'; // a mutation is not how the store changes a dictionary
    expect(gloss('天', dict)).toBe('thiên');
  });

  test('drops its cache when characters is replaced', () => {
    const gloss = createGlossCache();
    expect(gloss('天', { 天: 'thiên' })).toBe('thiên');
    expect(gloss('天', { 天: 'trời' })).toBe('trời');
  });
});
