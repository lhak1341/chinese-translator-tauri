import { describe, test, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { VariableHighlightInput } from '../VariableHighlightInput';

describe('VariableHighlightInput', () => {
  test('draws a coloured copy over the input when highlighting', () => {
    const { container } = render(
      <VariableHighlightInput aria-label="Source" value="可X一把Y" highlight onChange={vi.fn()} />
    );
    const mirror = container.querySelector('[aria-hidden="true"]');
    expect(mirror?.textContent).toBe('可X一把Y');
    expect(screen.getByLabelText('Source')).toHaveValue('可X一把Y');
  });

  test('the copy marks its variables at the input weight, or it drifts off the text under it', () => {
    const { container } = render(
      <VariableHighlightInput aria-label="Source" value="可X一把Y" highlight onChange={vi.fn()} />
    );
    const marks = Array.from(container.querySelectorAll<HTMLElement>('[data-variable]'));
    expect(marks.map((m) => m.textContent)).toEqual(['X', 'Y']);
    expect(marks.map((m) => m.style.fontWeight)).toEqual(['', '']);
  });

  test('is a plain input when not highlighting', () => {
    const { container } = render(
      <VariableHighlightInput
        aria-label="Source"
        value="李世民"
        highlight={false}
        onChange={vi.fn()}
      />
    );
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });
});
