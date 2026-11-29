/**
 * The dictionary picker's Create rows (GLOSSARY.md "Dictionary picker"): a name nothing
 * matches offers to create a dictionary, for a caller that passes `onCreate` (the Basket).
 * The Move dialog passes none, and its picker shows no such rows (`MoveDialog.test.tsx`).
 */
import { describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import React from 'react';
import DictionaryPicker from '../DictionaryPicker';
import type { MoveFamily } from '../../../utils/dictionary/DictionaryIdClassifier';

const dictionaries = {
  phrases: {},
  properNouns: { 张三: { translation: 'Trương Tam', allowAsPatternVariable: false } },
  'properNouns-_Theme': {},
  patterns: {},
};
const dictionaryTypes = Object.fromEntries(
  Object.keys(dictionaries).map((id) => [id, { label: id }])
);
vi.mock(import('../DictionaryContext'), () => ({
  useDictionary: () =>
    ({ dictionaries, dictionaryTypes }) as unknown as ReturnType<
      typeof import('../DictionaryContext').useDictionary
    >,
}));
vi.mock(import('../../BookBindingContext'), () => ({
  useBookBinding: () =>
    ({ boundFictionDictionary: null }) as unknown as ReturnType<
      typeof import('../../BookBindingContext').useBookBinding
    >,
}));
vi.mock(import('../../../hooks/useActiveView'), () => ({ useActiveView: () => null }));

function renderPicker(family: MoveFamily, onCreate?: (properNounsId: string) => void) {
  const targets =
    family === 'patterns' ? ['patterns'] : ['phrases', 'properNouns', 'properNouns-_Theme'];
  render(
    <DictionaryPicker
      targets={targets}
      family={family}
      selection={[]}
      value=""
      onChange={vi.fn()}
      onCreate={onCreate}
    />
  );
  return screen.getByRole('combobox');
}

const createRows = () =>
  screen.queryAllByRole('option').filter((o) => o.hasAttribute('data-create'));

describe('Create rows', () => {
  test('a name nothing matches offers a generic and a custom dictionary; Enter picks the first', async () => {
    const onCreate = vi.fn();
    const field = renderPicker('lexical', onCreate);
    const user = userEvent.setup();
    await user.type(field, 'Tu Tiên');

    expect(createRows().map((o) => o.textContent)).toEqual([
      expect.stringContaining('Create generic _TuTien'),
      expect.stringContaining('Create custom TuTien'),
    ]);
    await user.keyboard('{Enter}');
    expect(onCreate).toHaveBeenCalledWith('properNouns-_TuTien');

    await user.click(createRows()[1]);
    expect(onCreate).toHaveBeenLastCalledWith('properNouns-TuTien');
  });

  test('the pattern family offers only the generic pair', async () => {
    const field = renderPicker('patterns', vi.fn());
    await userEvent.setup().type(field, 'Topic');
    expect(createRows().map((o) => o.textContent)).toEqual([
      expect.stringContaining('Create generic _Topic'),
    ]);
  });

  test('a name some dictionary matches offers no Create row', async () => {
    const field = renderPicker('lexical', vi.fn());
    await userEvent.setup().type(field, 'theme');
    expect(createRows()).toEqual([]);
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  test('a name no dictionary id can hold says why', async () => {
    const field = renderPicker('lexical', vi.fn());
    await userEvent.setup().type(field, 'zq/x');
    expect(createRows()).toEqual([]);
    expect(screen.getByText(/letters A-Z/)).toBeInTheDocument();
  });

  test('without onCreate, nothing is offered', async () => {
    const field = renderPicker('lexical');
    await userEvent.setup().type(field, 'Topic');
    expect(createRows()).toEqual([]);
    expect(screen.queryByText(/Create/)).toBeNull();
  });
});
