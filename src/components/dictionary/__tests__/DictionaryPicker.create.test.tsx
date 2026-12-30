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
import type { BookBindingSnapshot } from '../../BookBindingStore';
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
  // No book open.
  useBookBindingSelector: ((select: (snapshot: BookBindingSnapshot) => unknown) =>
    select({
      openBook: null,
      binding: null,
      missingFictionDictionary: null,
      isApplying: false,
      error: null,
      applyError: null,
      isDictionarySetUnsaved: false,
    })) as never,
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

describe('a query with no letter or digit (the Move dialog and the Worklist card)', () => {
  test('matches no row, and says names use Latin letters', async () => {
    const field = renderPicker('lexical');
    await userEvent.setup().type(field, '修仙');
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(
      screen.getByText(
        'No dictionary matches: dictionary names use Latin letters; type a name or its initials (pntt).'
      )
    ).toBeInTheDocument();
  });

  test('a query with letters that matches nothing keeps the plain message', async () => {
    const field = renderPicker('lexical');
    await userEvent.setup().type(field, 'zzz');
    expect(
      screen.getByText('No dictionary matches. Clear the field to see all.')
    ).toBeInTheDocument();
  });
});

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

  test('a Chinese name says why none can be created', async () => {
    const field = renderPicker('lexical', vi.fn());
    await userEvent.setup().type(field, '修仙');
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(screen.getByText(/none can be created: Use only letters A-Z/)).toBeInTheDocument();
  });

  test('a name of punctuation alone offers nothing and asks for Latin letters', async () => {
    const field = renderPicker('lexical', vi.fn());
    await userEvent.setup().type(field, '-');
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(screen.getByText(/dictionary names use Latin letters/)).toBeInTheDocument();
  });

  test('without onCreate, nothing is offered', async () => {
    const field = renderPicker('lexical');
    await userEvent.setup().type(field, 'Topic');
    expect(createRows()).toEqual([]);
    expect(screen.queryByText(/Create/)).toBeNull();
  });
});
