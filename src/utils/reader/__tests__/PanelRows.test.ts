import { describe, test, expect } from 'vitest';
import { rowAt, type Panel } from '../PanelRows';
import { readNativeLines } from '../NativeLines';
import { isBlankLine } from '../TranslationWindow';
import { fakeNativeEngine, WORDS } from './fakeNativeEngine';

const PANELS: Panel[] = ['translation', 'original', 'characterOnly'];

describe('rowAt — before the line is translated', () => {
  test('a Vietnamese row shows its Chinese, dimmed and without runs', () => {
    for (const panel of ['translation', 'characterOnly'] as const) {
      const row = rowAt(undefined, panel, '你好');
      expect(row).toEqual({ text: '你好', isPending: true, lang: 'zh', isBlank: false });
      // Runs describe the Vietnamese the row will become, not the stand-in.
      expect(row.segments).toBeUndefined();
    }
  });

  test('the original row is pending only on its own page, never on translation', () => {
    expect(rowAt(undefined, 'original', '你好')).toMatchObject({
      text: '你好',
      isPending: false,
      lang: 'zh',
    });
    expect(rowAt(undefined, 'original', undefined)).toMatchObject({
      text: undefined,
      isPending: true,
    });
  });

  test('is blank in every panel exactly when isBlankLine says so', () => {
    for (const line of ['', '  ', '你好', undefined]) {
      for (const panel of PANELS) {
        expect(rowAt(undefined, panel, line).isBlank).toBe(isBlankLine(line));
      }
    }
  });
});

describe('rowAt — once the line is translated', () => {
  const [line] = readNativeLines([{ line: 0, text: '说' }], fakeNativeEngine(WORDS)('说'));

  test('each panel shows its own reading, with runs that add up to it', () => {
    const rows = PANELS.map((panel) => rowAt(line, panel, '说'));
    expect(rows.map((row) => [row.text, row.lang, row.isPending])).toEqual([
      ['nói', 'vi', false],
      ['说', 'zh', false],
      ['nói', 'vi', false],
    ]);
    for (const row of rows) expect(row.segments?.map((run) => run.text).join('')).toBe(row.text);
  });

  test('once its page is gone the Chinese is pending, and the Vietnamese stays', () => {
    expect(rowAt(line, 'original', undefined)).toEqual({
      text: undefined,
      isPending: true,
      lang: 'zh',
      isBlank: false,
    });
    expect(rowAt(line, 'translation', undefined)).toMatchObject({ text: 'nói', lang: 'vi' });
  });
});
