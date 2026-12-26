import React, { useRef } from 'react';
import type { RefObject } from 'react';
import styles from '../../styles/DictionaryEntry.module.css';
import { highlightPatternVariables } from '../../utils/text';

interface VariableHighlightInputProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'style'
> {
  value: string;
  /** Colour the pattern variables (X, Y, #). Off: a plain input. */
  highlight: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  /** Sizes the field — applied to the wrapper, which the input fills. */
  style?: React.CSSProperties;
}

/**
 * A text input whose pattern variables are coloured. An input can't colour part of its own
 * text, so a copy of the value is drawn over it with the variables in their colours, and the
 * input's own text is made transparent — the caret, selection and editing stay the input's.
 * The copy shares the input's class, so font, padding and border line up character for
 * character; it only overrides what makes it an overlay.
 *
 * A variable is what the pattern validator says it is (`PatternTemplateEngine.isVariableChar`),
 * so a capital fused to a word — the Y in "Yến" — is never coloured, and the colours always
 * agree with a "missing Y" error.
 */
export function VariableHighlightInput({
  value,
  highlight,
  inputRef,
  className = '',
  style,
  onScroll,
  ...inputProps
}: VariableHighlightInputProps): React.ReactElement {
  const mirrorRef = useRef<HTMLDivElement>(null);

  return (
    <div className={styles.highlightField} style={style}>
      <input
        {...inputProps}
        ref={inputRef}
        value={value}
        className={`${className} ${highlight ? styles.highlightedInput : ''}`}
        onScroll={(e) => {
          // A long value scrolls inside the input; the copy has to follow.
          if (mirrorRef.current) mirrorRef.current.scrollLeft = e.currentTarget.scrollLeft;
          onScroll?.(e);
        }}
      />
      {highlight && (
        <div
          ref={mirrorRef}
          className={`${className} ${styles.highlightMirror}`}
          aria-hidden="true"
        >
          {highlightPatternVariables(value)}
        </div>
      )}
    </div>
  );
}
