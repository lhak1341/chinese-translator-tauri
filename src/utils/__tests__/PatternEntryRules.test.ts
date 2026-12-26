import { describe, test, expect } from 'vitest';
import {
  extractPatternVariables,
  checkVariableStructure,
  checkVariableSymmetry,
  validatePatternVariables,
} from '../dictionary/PatternEntryRules';

describe('extractPatternVariables', () => {
  test('extracts standalone X/Y/Z', () => {
    expect(extractPatternVariables('X给Y的Z')).toEqual(new Set(['X', 'Y', 'Z']));
  });

  test('ignores letters fused to a real word', () => {
    // "Yến" must not be read as variable Y.
    expect(extractPatternVariables('X họ Yến')).toEqual(new Set(['X']));
  });

  test('ignores non-X/Y/Z uppercase letters', () => {
    expect(extractPatternVariables('ABC')).toEqual(new Set());
  });

  test('returns empty set for a literal string', () => {
    expect(extractPatternVariables('没有变量')).toEqual(new Set());
  });
});

describe('checkVariableStructure', () => {
  test('accepts a 0-variable literal pattern', () => {
    expect(checkVariableStructure('没有变量')).toBeNull();
  });

  test('accepts X alone', () => {
    expect(checkVariableStructure('X的')).toBeNull();
  });

  test('accepts X, Y, Z introduced in order', () => {
    expect(checkVariableStructure('X给Y的Z')).toBeNull();
  });

  test('rejects Y without X', () => {
    expect(checkVariableStructure('是Y的')).toBe(
      'Source has "Y" but no "X": add "X" first, or remove "Y".'
    );
  });

  test('rejects Z without Y', () => {
    expect(checkVariableStructure('X和Z')).toBe(
      'Source has "Z" but no "Y": add "Y" first, or remove "Z".'
    );
  });

  test('rejects a repeated X', () => {
    expect(checkVariableStructure('X给X')).toBe('Source can use "X" only once.');
  });

  test('rejects a repeated Y even when X is present', () => {
    expect(checkVariableStructure('X给Y和Y')).toBe('Source can use "Y" only once.');
  });

  test('accepts # alone and # with X', () => {
    expect(checkVariableStructure('第#层')).toBeNull();
    expect(checkVariableStructure('#大X之一')).toBeNull();
  });

  test('rejects a repeated #', () => {
    expect(checkVariableStructure('#到#倍')).toBe('Source can use "#" only once.');
  });
});

describe('checkVariableSymmetry', () => {
  test('accepts matching single variable', () => {
    expect(checkVariableSymmetry('X的书', 'sách của X')).toBeNull();
  });

  test('accepts matching multi-variable pattern', () => {
    expect(checkVariableSymmetry('X给Y的Z', 'Z của Y cho X')).toBeNull();
  });

  test('accepts a 0-variable pair', () => {
    expect(checkVariableSymmetry('的书', 'sách của')).toBeNull();
  });

  test('requires # in the translation when the source uses it', () => {
    expect(checkVariableSymmetry('#大X之一', 'một trong # đại X')).toBeNull();
    expect(checkVariableSymmetry('#大X之一', 'một trong đại X')).toBe(
      'Translation is missing "#".'
    );
  });

  test('rejects translation missing a source variable', () => {
    expect(checkVariableSymmetry('X给Y的书', 'sách của X')).toBe('Translation is missing "Y".');
  });

  test('says so when the missing letter is there, but inside a word', () => {
    const message = 'Translation is missing "X" (the "X" inside a word doesn\'t count).';
    expect(checkVariableSymmetry('X山', 'Xích Sơn')).toBe(message);
    expect(checkVariableSymmetry('这些X', 'những Xnày')).toBe(message);
  });

  test('rejects translation with an extra variable not in source', () => {
    expect(checkVariableSymmetry('X的书', 'sách của X và Y')).toBe(
      `Translation has "Y", but the source doesn't.`
    );
  });

  test('does not misread a Vietnamese proper noun as an extra variable', () => {
    expect(checkVariableSymmetry('燕姓X', 'X họ Yến')).toBeNull();
  });
});

describe('validatePatternVariables', () => {
  test('runs structure check only when translation is undefined', () => {
    expect(validatePatternVariables('是Y的')).toBe(
      'Source has "Y" but no "X": add "X" first, or remove "Y".'
    );
    expect(validatePatternVariables('X的')).toBeNull();
  });

  test('runs structure check only when translation is blank', () => {
    expect(validatePatternVariables('X的', '')).toBeNull();
    expect(validatePatternVariables('X的', '   ')).toBeNull();
  });

  test('runs symmetry check once translation is non-blank', () => {
    expect(validatePatternVariables('X的', 'của người')).toBe('Translation is missing "X".');
  });

  test('structure error takes priority over symmetry error', () => {
    // Repeated X is a structure error; also happens to be symmetric with translation.
    expect(validatePatternVariables('X给X', 'X cho X')).toBe('Source can use "X" only once.');
  });

  test('accepts a fully valid multi-variable pattern', () => {
    expect(validatePatternVariables('X给Y的Z', 'Z của Y cho X')).toBeNull();
  });
});
