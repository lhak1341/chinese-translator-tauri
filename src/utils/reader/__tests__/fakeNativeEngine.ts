import type {
  NativeReading,
  NativeSpan,
  NativeTranslation,
} from '../../../types/NativeEngineTypes';

type Words = Record<string, { kind: NativeSpan['kind']; translation: string }>;

/** Enough of the native engine for the Reader's tests: the longest word of `entries` at each place,
 * a space between two of them, and spans as `src-tauri/src/engine/mod.rs` describes them. Han text
 * in no word is `untranslated`; a space of the book is dropped. */
export function fakeNativeEngine(entries: Words, indexVersion = 1) {
  const words = new Map(Object.entries(entries));
  const read = (text: string, longest: number): NativeReading => {
    const spans: NativeSpan[] = [];
    let output = '';
    let isAfterWord = false;
    for (let start = 0; start < text.length;) {
      const length =
        Array.from({ length: longest }, (_, i) => longest - i).find((n) =>
          words.has(text.slice(start, start + n))
        ) ?? 1;
      const key = text.slice(start, start + length);
      const word = words.get(key);
      const isHan = /\p{Script=Han}/u.test(key);
      const kind = word?.kind ?? (isHan ? 'untranslated' : 'plain');
      const isWord = kind !== 'plain' && kind !== 'punctuation';
      const span: NativeSpan = {
        source: { start, end: start + length },
        output: null,
        kind,
        translation: word?.translation ?? null,
        origin: word ? { dictionary: `${kind}s`, key } : null,
        variables: [],
      };
      if (key !== '　') {
        if (isWord && isAfterWord) output += ' ';
        const from = output.length;
        output += word?.translation ?? key;
        span.output = { start: from, end: output.length };
        isAfterWord = isWord;
      }
      spans.push(span);
      start += length;
    }
    return { text: output, spans };
  };
  return (text: string): NativeTranslation => ({
    indexVersion,
    full: read(text, 4),
    characterOnly: read(text, 1),
  });
}

/** 张三说。: a name of two characters, a character, a mark; and each character by itself. */
export const WORDS: Words = {
  张三: { kind: 'name', translation: 'Trương Tam' },
  张: { kind: 'character', translation: 'trương' },
  三: { kind: 'character', translation: 'tam' },
  说: { kind: 'character', translation: 'nói' },
  '。': { kind: 'punctuation', translation: '.' },
};
