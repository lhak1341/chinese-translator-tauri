// A capital touching a lowercase letter (Vietnamese ones included) is part of a real word: the "Y"
// in "Yến" is no variable.
const LOWERCASE_LETTER = /\p{Ll}/u;

/** `#` is the number variable. Every other letter is literal text, so "VIP的X" has one variable. */
export const PATTERN_VARIABLE_LETTERS: readonly string[] = ['X', 'Y', 'Z', '#'];

/** Rust's twin is `is_variable` (src-tauri/src/engine/patterns.rs);
 * test-fixtures/pattern-variable-parity.json pins both. */
export function isVariableChar(text: string, index: number): boolean {
  const char = text[index];
  if (char === '#') return true;
  if (!PATTERN_VARIABLE_LETTERS.includes(char)) return false;
  return (
    !LOWERCASE_LETTER.test(text[index - 1] ?? '') && !LOWERCASE_LETTER.test(text[index + 1] ?? '')
  );
}
