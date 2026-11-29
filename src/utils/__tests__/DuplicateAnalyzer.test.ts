/**
 * Unit tests for DuplicateAnalyzer (`shouldSkipKey`), and the dictionary labels.
 */

import { describe, it, expect } from 'vitest';
import { shouldSkipKey } from '../dictionary/DuplicateAnalyzer';
import { getDictionaryLabel } from '../dictionary/DictionaryLabels';

describe('DuplicateAnalyzer', () => {
  describe('getDictionaryLabel', () => {
    it('should format base properNouns', () => {
      expect(getDictionaryLabel('properNouns')).toBe('Proper Nouns');
    });

    it('should format custom proper nouns', () => {
      expect(getDictionaryLabel('properNouns-HarryPotter')).toBe('HarryPotter');
      expect(getDictionaryLabel('properNouns-Novel1')).toBe('Novel1');
    });

    it('should capitalize base dictionaries', () => {
      expect(getDictionaryLabel('characters')).toBe('Characters');
      expect(getDictionaryLabel('phrases')).toBe('Phrases');
      expect(getDictionaryLabel('patterns')).toBe('Patterns');
    });
  });

  describe('shouldSkipKey', () => {
    it('skips the metadata keys', () => {
      for (const key of ['checksum', 'sourceFile', 'metadata', 'version', '__metadata__']) {
        expect(shouldSkipKey(key)).toBe(true);
      }
    });

    it('skips keys starting with an underscore or a dollar sign', () => {
      expect(shouldSkipKey('_metadata')).toBe(true);
      expect(shouldSkipKey('$internal')).toBe(true);
    });

    it('skips keys ending with .trie', () => {
      expect(shouldSkipKey('properNouns.trie')).toBe(true);
    });

    it('skips empty and blank keys', () => {
      expect(shouldSkipKey('')).toBe(true);
      expect(shouldSkipKey('  ')).toBe(true);
    });

    it('keeps an ordinary entry key, a pattern template included', () => {
      expect(shouldSkipKey('哈利')).toBe(false);
      expect(shouldSkipKey('在XY中')).toBe(false);
      expect(shouldSkipKey('test')).toBe(false);
    });
  });
});
