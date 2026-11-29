import { describe, expect, test } from 'vitest';
import {
  intentionalMark,
  intentionalMarksAfterRename,
  parseIntentionalMarks,
} from '../IntentionalMarks';

describe('intentionalMarksAfterRename', () => {
  test("a paired proper-noun rename carries its patterns half's marks too", () => {
    const marks = {
      marks: [
        intentionalMark('lexical', '张三', ['properNouns', 'properNouns-f_A']),
        intentionalMark('patterns', 'X的Y', ['patterns', 'patterns-f_A']),
        intentionalMark('patterns', 'X之Y', ['patterns', 'patterns-_Other']),
      ],
    };
    const renamed = intentionalMarksAfterRename(marks, 'properNouns-f_A', 'properNouns-_A');
    expect(renamed.marks).toEqual([
      { family: 'lexical', source: '张三', dictionaryIds: ['properNouns', 'properNouns-_A'] },
      { family: 'patterns', source: 'X的Y', dictionaryIds: ['patterns', 'patterns-_A'] },
      marks.marks[2],
    ]);
  });

  test('a rename no mark names leaves the marks as they were', () => {
    const marks = { marks: [intentionalMark('lexical', '张三', ['properNouns', 'phrases'])] };
    expect(intentionalMarksAfterRename(marks, 'properNouns-_X', 'properNouns-_Y')).toBe(marks);
  });
});

describe('parseIntentionalMarks', () => {
  test('drops a mark of fewer than two dictionaries, or naming another family', () => {
    expect(
      parseIntentionalMarks({
        marks: [
          { family: 'lexical', source: '张三', dictionaryIds: ['properNouns-_B', 'properNouns'] },
          { family: 'lexical', source: '李四', dictionaryIds: ['properNouns'] },
          { family: 'lexical', source: '王五', dictionaryIds: ['properNouns', 'patterns'] },
          'junk',
        ],
      })
    ).toEqual({
      value: {
        marks: [
          { family: 'lexical', source: '张三', dictionaryIds: ['properNouns', 'properNouns-_B'] },
        ],
      },
      dropped: 3,
    });
  });
});
