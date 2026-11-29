import { describe, expect, test } from 'vitest';
import {
  activeAfterPreset,
  parseDictionaryPresets,
  presetNameProblem,
  presetsAfterRename,
  withPresetDeleted,
  withPresetRenamed,
  withPresetSaved,
} from '../DictionaryPresets';

const CULTIVATION = {
  name: 'Tu tiên',
  dictionaries: ['properNouns-_TuTien', 'properNouns-_PhatGiao'],
};

describe('parseDictionaryPresets', () => {
  test('keeps well-formed presets, trimming names', () => {
    expect(parseDictionaryPresets([{ ...CULTIVATION, name: '  Tu tiên ' }])).toEqual([CULTIVATION]);
  });

  test('one malformed preset costs only itself; a taken name is dropped', () => {
    expect(
      parseDictionaryPresets([
        null,
        { name: '', dictionaries: [] },
        { name: 'No list' },
        CULTIVATION,
        { name: 'Tu tiên', dictionaries: ['properNouns-_Other'] },
      ])
    ).toEqual([CULTIVATION]);
    expect(parseDictionaryPresets('nope')).toEqual([]);
  });

  test('never holds fiction, a non-proper-nouns id or a duplicate', () => {
    expect(
      parseDictionaryPresets([
        {
          name: 'Mixed',
          dictionaries: [
            'properNouns-_TuTien',
            'properNouns-f_TapDo',
            'phrases',
            'properNouns-_TuTien',
            'properNouns',
          ],
        },
      ])
    ).toEqual([{ name: 'Mixed', dictionaries: ['properNouns-_TuTien', 'properNouns'] }]);
  });
});

describe('saving, renaming and deleting', () => {
  test('saving takes the non-fiction dictionaries of the active list, in order', () => {
    expect(
      withPresetSaved([], ' Hiện đại ', [
        'properNouns',
        'properNouns-_AiCap',
        'properNouns-f_TapDo',
      ])
    ).toEqual([{ name: 'Hiện đại', dictionaries: ['properNouns', 'properNouns-_AiCap'] }]);
  });

  test('a name must be non-empty and not taken, except by the preset being renamed', () => {
    expect(presetNameProblem([CULTIVATION], '   ')).toMatch(/needs a name/);
    expect(presetNameProblem([CULTIVATION], 'Tu tiên')).toMatch(/already exists/);
    expect(presetNameProblem([CULTIVATION], 'Tu tiên', 'Tu tiên')).toBeNull();
    expect(presetNameProblem([CULTIVATION], 'Kiếm hiệp')).toBeNull();
  });

  test('rename keeps the dictionaries and the place; delete removes only that preset', () => {
    const other = { name: 'B', dictionaries: [] };
    expect(withPresetRenamed([CULTIVATION, other], 'Tu tiên', ' Tiên hiệp ')).toEqual([
      { ...CULTIVATION, name: 'Tiên hiệp' },
      other,
    ]);
    expect(withPresetDeleted([CULTIVATION, other], 'Tu tiên')).toEqual([other]);
  });
});

describe('activeAfterPreset', () => {
  const exists = (id: string) => id !== 'properNouns-_PhatGiao';

  test('adds what exists and is not active, turning nothing off', () => {
    expect(activeAfterPreset(['properNouns', 'properNouns-f_TapDo'], CULTIVATION, exists)).toEqual({
      activeProperNouns: ['properNouns', 'properNouns-f_TapDo', 'properNouns-_TuTien'],
      changed: true,
      skipped: ['properNouns-_PhatGiao'],
    });
  });

  test('a preset already active changes nothing', () => {
    const result = activeAfterPreset(['properNouns-_TuTien'], CULTIVATION, exists);
    expect(result.changed).toBe(false);
    expect(result.activeProperNouns).toEqual(['properNouns-_TuTien']);
  });
});

describe('presetsAfterRename', () => {
  test('renames the id in every preset that holds it', () => {
    expect(
      presetsAfterRename([CULTIVATION], 'properNouns-_TuTien', 'properNouns-_TienHiep')
    ).toEqual([
      { ...CULTIVATION, dictionaries: ['properNouns-_TienHiep', 'properNouns-_PhatGiao'] },
    ]);
  });

  test('a demotion to fiction drops the id, since a preset never holds fiction', () => {
    expect(
      presetsAfterRename([CULTIVATION], 'properNouns-_TuTien', 'properNouns-f_TuTien')
    ).toEqual([{ ...CULTIVATION, dictionaries: ['properNouns-_PhatGiao'] }]);
  });

  test('returns the same array when no preset holds the id, so nothing is saved', () => {
    const presets = [CULTIVATION];
    expect(presetsAfterRename(presets, 'properNouns-_X', 'properNouns-_Y')).toBe(presets);
  });
});
