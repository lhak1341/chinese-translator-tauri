import { describe, expect, it } from 'vitest';
import type { NativeRun } from '../NativeLines';
import { segmentTitle } from '../RunTitle';

const run = (originalText: string, translatedText: string) =>
  ({
    text: translatedText,
    originalText,
    translatedText,
    source: 'phrases',
  }) as unknown as NativeRun;

describe('segmentTitle', () => {
  it('names the Chinese, the translation and where it comes from', () => {
    expect(segmentTitle(run('你好', 'xin chào'))).toBe('"你好" → "xin chào" (phrases)');
  });

  it('drops control characters and caps each side at 100 characters', () => {
    const title = segmentTitle(run('你' + String.fromCharCode(7) + '好', 'a'.repeat(150)));
    expect(title).toContain('"你好"');
    expect(title).toContain('a'.repeat(100));
    expect(title).not.toContain('a'.repeat(101));
  });
});
