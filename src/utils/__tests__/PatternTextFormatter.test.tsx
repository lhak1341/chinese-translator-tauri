import { describe, test, expect } from 'vitest';
import { render } from '@testing-library/react';
import { highlightPatternVariables } from '../text/PatternTextFormatter';

// The colours are @lhak/style hue roles, which jsdom keeps as written.
const RGB = { X: 'var(--lk-red)', Y: 'var(--lk-blue)' };

describe('highlightPatternVariables', () => {
  test('wraps each pattern variable letter in a colored span', () => {
    const { container } = render(<>{highlightPatternVariables('X的Y上')}</>);
    const spans = container.querySelectorAll('span');

    expect(spans).toHaveLength(2);
    expect(spans[0].textContent).toBe('X');
    expect(spans[0].style.color).toBe(RGB.X);
    expect(spans[1].textContent).toBe('Y');
    expect(spans[1].style.color).toBe(RGB.Y);
    expect(container.textContent).toBe('X的Y上');
  });

  test('leaves a capital that is no variable as plain text', () => {
    const { container } = render(<>{highlightPatternVariables('VIP的X和Xích')}</>);
    expect(Array.from(container.querySelectorAll('span')).map((s) => s.textContent)).toEqual(['X']);
    expect(container.textContent).toBe('VIP的X和Xích');
  });

  test('wraps the # number variable', () => {
    const { container } = render(<>{highlightPatternVariables('#大X之一')}</>);
    const spans = container.querySelectorAll('span');
    expect(Array.from(spans).map((s) => s.textContent)).toEqual(['#', 'X']);
    expect(container.textContent).toBe('#大X之一');
  });

  test('leaves text with no uppercase letters unwrapped', () => {
    const { container } = render(<>{highlightPatternVariables('没有变量')}</>);
    expect(container.querySelectorAll('span')).toHaveLength(0);
    expect(container.textContent).toBe('没有变量');
  });

  test('reads a Vietnamese translation too: standalone variables, not capitals of words', () => {
    const variablesIn = (text: string) => {
      const { container } = render(<>{highlightPatternVariables(text)}</>);
      return Array.from(container.querySelectorAll('[data-variable]')).map((s) => s.textContent);
    };
    expect(variablesIn('khả dĩ X bả Y')).toEqual(['X', 'Y']);
    expect(variablesIn('Yến gặp X')).toEqual(['X']);
    expect(variablesIn('Lý Thế Dân')).toEqual([]);
  });
});
