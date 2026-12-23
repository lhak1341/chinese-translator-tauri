import { describe, expect, it } from 'vitest';
import type { NativeSpan } from '../../../types/NativeEngineTypes';
import { nativeRowAt, readNativeLines, windowText } from '../NativeLines';
import type { SentLine } from '../NativeLines';
import type { Panel } from '../PanelRows';
import { fakeNativeEngine, WORDS } from './fakeNativeEngine';

const PANELS: Panel[] = ['translation', 'original', 'characterOnly'];
const translate = fakeNativeEngine(WORDS, 3);

const read = (...lines: SentLine[]) => readNativeLines(lines, translate(windowText(lines)));

/** A row as [text, the Chinese range it lights] pairs. */
const runs = (line: ReturnType<typeof read>[number], panel: Panel) =>
  line.rows[panel].runs.map(({ text, entry }) => [text, entry && [entry.start, entry.end]]);

describe('readNativeLines', () => {
  it('names an entry by the same Chinese in all three panels', () => {
    const [line] = read({ line: 7, text: '张三说。' });

    expect(runs(line, 'translation')).toEqual([
      ['Trương Tam', [0, 2]],
      [' ', null],
      ['nói', [2, 3]],
      ['.', null],
    ]);
    expect(runs(line, 'original')).toEqual([
      ['张三', [0, 2]],
      ['说', [2, 3]],
      ['。', null],
    ]);
    // Each character by itself, and each lights the entry that holds it.
    expect(runs(line, 'characterOnly')).toEqual([
      ['trương', [0, 2]],
      [' ', null],
      ['tam', [0, 2]],
      [' ', null],
      ['nói', [2, 3]],
      ['.', null],
    ]);
    expect(line.rows.translation.runs[0].entry?.line).toBe(7);
    expect(line.indexVersion).toBe(3);
  });

  it('places each line by itself, in the order sent, with offsets into the line', () => {
    const [far, near] = read({ line: 40, text: '说。' }, { line: 9, text: '　　张三说' });

    expect([far.line, near.line]).toEqual([40, 9]);
    expect(far.rows.translation.text).toBe('nói.');
    expect(near.rows.translation.text).toBe('Trương Tam nói');
    // The indent is dropped from the Vietnamese and stays in the Chinese.
    expect(runs(near, 'original')[0]).toEqual(['　　', null]);
    expect(runs(near, 'translation')[0]).toEqual(['Trương Tam', [2, 4]]);
  });

  it('the runs of a row are exactly its text', () => {
    for (const line of read({ line: 0, text: '　张三abc说。龘' }, { line: 1, text: '三。说' })) {
      for (const panel of PANELS) {
        const { text, runs: cut } = line.rows[panel];
        expect(cut.map((run) => run.text).join('')).toBe(text);
        cut.forEach((run) => expect(text.startsWith(run.text, run.lineStart)).toBe(true));
      }
    }
  });

  it('a character with no entry is clickable and shown as it is', () => {
    const [line] = read({ line: 0, text: '龘' });
    for (const panel of PANELS) expect(runs(line, panel)).toEqual([['龘', [0, 1]]]);
  });

  it('a mark inside a name lights with the name', () => {
    const span = (start: number, end: number, kind: NativeSpan['kind'], text: string) => ({
      source: { start, end },
      output: { start, end },
      kind,
      translation: text,
      origin: null,
      variables: [],
    });
    const [line] = readNativeLines([{ line: 0, text: '甲·乙' }], {
      indexVersion: 1,
      full: { text: 'A·B', spans: [span(0, 3, 'name', 'A·B')] },
      characterOnly: {
        text: 'a.b',
        spans: [
          span(0, 1, 'character', 'a'),
          span(1, 2, 'punctuation', '.'),
          span(2, 3, 'character', 'b'),
        ],
      },
    });
    expect(runs(line, 'characterOnly')).toEqual([
      ['a', [0, 3]],
      ['.', [0, 3]],
      ['b', [0, 3]],
    ]);
  });

  it('refuses an answer with another number of lines, rather than shift every row', () => {
    expect(() => readNativeLines([{ line: 0, text: '说' }], translate('说\n说'))).toThrow(
      'The engine returned 2 lines for 1'
    );
  });
});

describe('nativeRowAt', () => {
  it('has a row only for a translated line, and no Chinese once its page is gone', () => {
    const [line] = read({ line: 0, text: '说' });
    expect(nativeRowAt(undefined, 'translation', '说')).toBeNull();
    expect(nativeRowAt(line, 'original', undefined)).toBeNull();
    expect(nativeRowAt(line, 'translation', undefined)).toMatchObject({ text: 'nói', lang: 'vi' });
  });
});
