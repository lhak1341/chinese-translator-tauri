import React from 'react';
import { PatternTemplateEngine } from '../pattern/PatternTemplateEngine.js';

/** Each variable's @lhak/style hue (user decision, adoption ticket 19). */
export const PATTERN_VARIABLE_COLORS: Record<string, string> = {
  X: 'var(--lk-red)',
  Y: 'var(--lk-blue)',
  Z: 'var(--lk-cyan)',
  '#': 'var(--lk-yellow)',
};

/**
 * Colours the variables of a pattern's source or translation, and nothing else: the capitals of
 * `VIP的X` and a letter inside a word are plain text.
 *
 * `bold` is for text that stands alone. `VariableHighlightInput` draws this over a real input,
 * where a bold letter's width would push the copy out of line with the text under it.
 */
export const highlightPatternVariables = (
  text: string,
  { bold = false }: { bold?: boolean } = {}
): React.ReactNode => {
  const parts: React.ReactNode[] = [];
  let literalStart = 0;
  for (let i = 0; i < text.length; i++) {
    if (!PatternTemplateEngine.isVariableChar(text, i)) continue;
    if (i > literalStart) parts.push(text.slice(literalStart, i));
    parts.push(
      <span
        key={i}
        style={{ color: PATTERN_VARIABLE_COLORS[text[i]], fontWeight: bold ? 700 : undefined }}
        data-variable={text[i]}
      >
        {text[i]}
      </span>
    );
    literalStart = i + 1;
  }
  if (literalStart < text.length) parts.push(text.slice(literalStart));
  return parts;
};
