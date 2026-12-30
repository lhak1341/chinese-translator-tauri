/**
 * Tests for MoveDialog — the unified single-entry/bulk move dialog that replaced
 * MoveEntryDialog.tsx and BulkMoveDialog.tsx (architecture review 2026-08-28, candidate #1
 * grilling). `entries.length === 1` drives the single-entry code paths (named overwrite/
 * target filtering, single-entry preview with metadata tags); `entries.length > 1` drives
 * the bulk paths (aggregate-count warnings, plain multi-item preview).
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import React from 'react';
import MoveDialog from '../MoveDialog';
import type { BookBindingSnapshot } from '../../BookBindingStore';
import { forgetRecentMoveTargets } from '../../../utils/dictionary/RecentMoveTargets';

const mockUseDictionary = vi.fn();
vi.mock('../DictionaryContext', () => ({
  useDictionary: () => mockUseDictionary(),
}));

// The Dictionary Store's list of every dictionary.
const mockDictionaryTypes = {
  characters: { label: 'Characters' },
  phrases: { label: 'Phrases' },
  properNouns: { label: 'General Purpose Dictionary' },
  'properNouns-NovelName': { label: 'Proper Nouns - NovelName' },
  'properNouns-Unloaded': { label: 'Proper Nouns - Unloaded' },
  patterns: { label: 'Patterns' },
  'patterns-f_NovelName': { label: 'Patterns - f_NovelName' },
  conversion: { label: 'Conversion' },
  punctuation: { label: 'Punctuation' },
};

// The destination is the dictionary picker: a combobox field over a listbox of rows, each
// naming its dictionary in `data-dictionary-id`.
const targetTrigger = () => screen.getByRole('combobox', { name: 'To:' });

async function openTargets(): Promise<void> {
  await waitFor(targetTrigger);
}

/** The ids of the offered destinations, in list order, each once. */
function targetIds(): string[] {
  const ids = screen.getAllByRole('option').map((o) => o.getAttribute('data-dictionary-id')!);
  return [...new Set(ids)];
}

function optionFor(id: string): HTMLElement {
  const option = screen
    .getAllByRole('option')
    .find((o) => o.getAttribute('data-dictionary-id') === id);
  if (!option) throw new Error(`no option for ${id}`);
  return option;
}

async function chooseTarget(id: string): Promise<void> {
  await openTargets();
  await userEvent.setup().click(optionFor(id));
  await waitFor(() => expect(optionFor(id)).toHaveAttribute('aria-selected', 'true'));
}

// Only the base proper-nouns dictionary is active, and no book is open. One config object, so
// the picker's memo deps keep their identity.
vi.mock(import('../../../hooks/useAppConfig'), async () => {
  const { DEFAULT_APP_CONFIG } = await vi.importActual<typeof import('../../../utils/appConfig')>(
    '../../../utils/appConfig'
  );
  const config = {
    ...DEFAULT_APP_CONFIG,
    engine: { ...DEFAULT_APP_CONFIG.engine, activeProperNouns: ['properNouns'] },
  };
  return { useAppConfig: () => ({ config, isLoading: false }) };
});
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

describe('MoveDialog', () => {
  const mockMoveEntries = vi.fn();
  const mockOnClose = vi.fn();
  const mockOnSuccess = vi.fn();
  const mockLoadDictionary = vi.fn();

  const mockDictionaries = {
    characters: { 你: 'bạn' },
    phrases: {
      你好: { translation: 'xin chào' },
      再见: { translation: 'tạm biệt' },
    },
    properNouns: { 张三: { translation: 'Truong Tam' }, 你好: { translation: 'chào anh' } },
    'properNouns-NovelName': {},
    'patterns-f_NovelName': {},
    patterns: {
      '在<X>眼中': {
        translation: 'trong mắt <X>',
        allowAsPatternVariable: true,
      },
      '跟<X>说': {
        translation: 'nói với <X>',
        allowAsPatternVariable: true,
      },
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    forgetRecentMoveTargets();
    mockUseDictionary.mockReturnValue({
      dictionaries: mockDictionaries,
      dictionaryTypes: mockDictionaryTypes,
      moveEntries: mockMoveEntries,
      loadDictionary: mockLoadDictionary,
    });
    mockLoadDictionary.mockResolvedValue(undefined);
  });

  describe('single entry (entries.length === 1)', () => {
    test('renders singular title and entry preview', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      expect(screen.getByRole('heading', { name: 'Move Entry' })).toBeInTheDocument();
      expect(screen.getByText('"你好"')).toBeInTheDocument();
      expect(screen.getByText('"xin chào"')).toBeInTheDocument();
    });

    test('excludes the current dictionary from the destination dropdown', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();

      const options = targetIds();
      expect(options).not.toContain('phrases');
      expect(options).toContain('properNouns');
    });

    test('does not warn about an entry the source no longer holds, even if the target has the key', async () => {
      // 张三 is only in properNouns, so moving it out of phrases moves nothing and overwrites
      // nothing — the plan skips it, and the warning is read from the plan.
      mockUseDictionary.mockReturnValue({
        dictionaries: {
          ...mockDictionaries,
          phrases: { 再见: { translation: 'tạm biệt' } },
        },
        dictionaryTypes: mockDictionaryTypes,
        moveEntries: mockMoveEntries,
        loadDictionary: mockLoadDictionary,
      });
      render(
        <MoveDialog
          entries={['张三']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns');

      expect(screen.queryByText(/already exists in target dictionary/)).not.toBeInTheDocument();
    });

    test('does not warn when the target holds the same entry already', async () => {
      const same = { translation: 'Trương Tam', allowAsPatternVariable: false };
      mockUseDictionary.mockReturnValue({
        dictionaries: {
          ...mockDictionaries,
          properNouns: { 张三: same },
          'properNouns-NovelName': { 张三: { ...same } },
        },
        dictionaryTypes: mockDictionaryTypes,
        moveEntries: mockMoveEntries,
        loadDictionary: mockLoadDictionary,
      });
      render(
        <MoveDialog
          entries={['张三']}
          currentDictionary="properNouns-NovelName"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns');

      expect(screen.queryByText(/already exists in target dictionary/)).not.toBeInTheDocument();
    });

    test('shows named overwrite detail with the old translation', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns');

      await waitFor(() =>
        expect(
          screen.getByText(
            /Entry "你好" already exists in target dictionary with translation "chào anh"/
          )
        ).toBeInTheDocument()
      );
    });

    test('offers only same-family targets: patterns move between pattern dictionaries only', async () => {
      render(
        <MoveDialog
          entries={['在<X>眼中']}
          currentDictionary="patterns"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();

      const options = targetIds();
      expect(options).toEqual(['patterns-f_NovelName']);
    });

    test('offers phrases and proper-noun dictionaries, never string-only lookup tables', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();

      const options = targetIds();
      expect(options).toContain('properNouns');
      expect(options).toContain('properNouns-NovelName');
      for (const excluded of ['characters', 'conversion', 'punctuation', 'patterns']) {
        expect(options).not.toContain(excluded);
      }
    });

    test('loads a not-yet-loaded target dictionary when it is selected', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-Unloaded');

      await waitFor(() => expect(mockLoadDictionary).toHaveBeenCalledWith('properNouns-Unloaded'));
    });

    test('does not reload a target that is already in memory', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns');

      expect(mockLoadDictionary).not.toHaveBeenCalled();
    });

    test('calls moveEntries with the one entry and closes itself on success', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));

      await waitFor(() => {
        expect(mockMoveEntries).toHaveBeenCalledWith(
          'phrases',
          'properNouns-NovelName',
          ['你好'],
          'Proper Nouns - NovelName'
        );
        expect(mockOnClose).toHaveBeenCalled();
        expect(mockOnSuccess).toHaveBeenCalled();
      });
    });

    test('shows error and does not close on failure', async () => {
      mockMoveEntries.mockRejectedValue(new Error('disk full'));
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));

      await waitFor(() =>
        expect(screen.getByText(/Failed to move entry: disk full/)).toBeInTheDocument()
      );
      expect(mockOnClose).not.toHaveBeenCalled();
      expect(mockOnSuccess).not.toHaveBeenCalled();
    });
  });

  describe('bulk (entries.length > 1)', () => {
    test('renders pluralized title and plain preview list (no metadata tags)', async () => {
      render(
        <MoveDialog
          entries={['你好', '再见']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      expect(screen.getByRole('heading', { name: 'Move 2 Entries' })).toBeInTheDocument();
      expect(screen.getByText('"你好"')).toBeInTheDocument();
      expect(screen.getByText('"再见"')).toBeInTheDocument();
    });

    test('shows "...and N more" beyond 3 entries', async () => {
      render(
        <MoveDialog
          entries={['你好', '再见', 'a', 'b', 'c']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      expect(screen.getByText(/\.\.\.and 2 more entries/)).toBeInTheDocument();
    });

    test('shows aggregate-count overwrite warning, not per-entry detail', async () => {
      render(
        <MoveDialog
          entries={['你好', '再见']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns');

      await waitFor(() =>
        expect(
          screen.getByText(/1 entry already exist in target and will be overwritten/)
        ).toBeInTheDocument()
      );
    });

    test('calls moveEntries with every entry and closes itself on success', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      render(
        <MoveDialog
          entries={['你好', '再见']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.click(screen.getByRole('button', { name: 'Move 2 Entries' }));

      await waitFor(() => {
        expect(mockMoveEntries).toHaveBeenCalledWith(
          'phrases',
          'properNouns-NovelName',
          expect.arrayContaining(['你好', '再见']),
          'Proper Nouns - NovelName'
        );
        expect(mockOnClose).toHaveBeenCalled();
        expect(mockOnSuccess).toHaveBeenCalled();
      });
    });

    test('shows error and does not close on failure', async () => {
      mockMoveEntries.mockRejectedValue(new Error('disk full'));
      render(
        <MoveDialog
          entries={['你好', '再见']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.click(screen.getByRole('button', { name: 'Move 2 Entries' }));

      await waitFor(() =>
        expect(screen.getByText(/Failed to move entries: disk full/)).toBeInTheDocument()
      );
      expect(mockOnClose).not.toHaveBeenCalled();
      expect(mockOnSuccess).not.toHaveBeenCalled();
    });
  });

  describe('shared interaction behavior (both counts)', () => {
    test('move button disabled until a destination is selected', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      const moveButton = await waitFor(() => screen.getByRole('button', { name: 'Move Entry' }));
      expect(moveButton).toBeDisabled();

      await chooseTarget('properNouns-NovelName');
      expect(moveButton).not.toBeDisabled();
    });

    test('shows loading state and disables controls while moving', async () => {
      let resolveMove: () => void;
      mockMoveEntries.mockReturnValue(
        new Promise<void>((resolve) => {
          resolveMove = resolve;
        })
      );
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));

      await waitFor(() => expect(screen.getByText('Moving...')).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      expect(screen.getByRole('combobox')).toBeDisabled();

      await act(async () => resolveMove!());
    });

    test('Enter key submits when a destination is selected', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');

      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });

      await waitFor(() => expect(mockMoveEntries).toHaveBeenCalled());
    });

    test('Escape key closes when not moving', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(mockOnClose).toHaveBeenCalled();
    });

    test.each(['Close', 'Cancel'])('the %s button calls onClose', async (name) => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      fireEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(mockOnClose).toHaveBeenCalledTimes(1));
      expect(mockOnSuccess).not.toHaveBeenCalled();
    });

    test('opens with focus on the destination field', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await waitFor(() => expect(document.activeElement).toBe(targetTrigger()));
    });

    test('Escape does not close while a move runs', async () => {
      let resolveMove: () => void;
      mockMoveEntries.mockReturnValue(
        new Promise<void>((resolve) => {
          resolveMove = resolve;
        })
      );
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      await chooseTarget('properNouns-NovelName');
      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));
      await waitFor(() => expect(screen.getByText('Moving...')).toBeInTheDocument());

      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(mockOnClose).not.toHaveBeenCalled();

      await act(async () => resolveMove!());
      await waitFor(() => expect(mockOnClose).toHaveBeenCalledTimes(1));
    });

    test('dialog content click does not close', async () => {
      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      fireEvent.click(screen.getByRole('heading', { name: 'Move Entry' }));
      expect(mockOnClose).not.toHaveBeenCalled();
    });

    test('shows empty-state message when no other dictionary is available', async () => {
      mockUseDictionary.mockReturnValue({
        ...mockUseDictionary(),
        dictionaryTypes: { characters: { label: 'Characters' } },
      });

      render(
        <MoveDialog
          entries={['你好']}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

      await waitFor(() =>
        expect(screen.getByText(/No compatible dictionaries/)).toBeInTheDocument()
      );
      expect(screen.getByRole('button', { name: 'Move Entry' })).toBeDisabled();
    });
  });
  describe('the dictionary picker', () => {
    const renderPhrasesMove = (entries = ['你好']) =>
      render(
        <MoveDialog
          entries={entries}
          currentDictionary="phrases"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );

    test('an empty field lists every target in display order under a heading naming the list', async () => {
      renderPhrasesMove();
      await openTargets();
      expect(screen.getByText('3 phrase and proper-noun dictionaries')).toBeInTheDocument();
      expect(targetIds()).toEqual(['properNouns', 'properNouns-NovelName', 'properNouns-Unloaded']);
    });

    test("names a pattern move's list as pattern dictionaries", async () => {
      render(
        <MoveDialog
          entries={['在<X>眼中']}
          currentDictionary="patterns"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      expect(screen.getByText('1 pattern dictionary')).toBeInTheDocument();
    });

    test('typing ranks by name start, then initials, then letters in order', async () => {
      renderPhrasesMove();
      const user = userEvent.setup();
      await user.type(await waitFor(targetTrigger), 'nn');
      // Novel Name by its initials; Proper Nouns has n…n in order; Unloaded has one n.
      expect(targetIds()).toEqual(['properNouns-NovelName', 'properNouns']);

      await user.clear(targetTrigger());
      await user.type(targetTrigger(), 'unl');
      expect(targetIds()).toEqual(['properNouns-Unloaded']);

      await user.clear(targetTrigger());
      await user.type(targetTrigger(), 'zzz');
      expect(screen.queryAllByRole('option')).toHaveLength(0);
      expect(screen.getByText(/No dictionary matches/)).toBeInTheDocument();
      // The Move dialog's picker never offers to create a dictionary (#70).
      expect(screen.queryByText(/Create (generic|custom)/)).toBeNull();
    });

    test('rows show readable names', async () => {
      renderPhrasesMove();
      await openTargets();
      expect(optionFor('properNouns-NovelName')).toHaveTextContent('Novel Name');
      expect(optionFor('properNouns')).toHaveTextContent('Proper Nouns');
    });

    test('↓ moves, the first Enter picks without moving, Enter on the picked row moves', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      renderPhrasesMove();
      const user = userEvent.setup();
      await waitFor(() => expect(document.activeElement).toBe(targetTrigger()));
      expect(screen.getByText(/Enter again moves/)).toBeInTheDocument();

      await user.keyboard('{ArrowDown}');
      await user.keyboard('{Enter}');
      expect(optionFor('properNouns-NovelName')).toHaveAttribute('aria-selected', 'true');
      expect(mockMoveEntries).not.toHaveBeenCalled();

      await user.keyboard('{Enter}');
      await waitFor(() =>
        expect(mockMoveEntries).toHaveBeenCalledWith(
          'phrases',
          'properNouns-NovelName',
          ['你好'],
          'Proper Nouns - NovelName'
        )
      );
    });

    test('Enter on another row re-picks rather than moving to the row picked before', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      renderPhrasesMove();
      const user = userEvent.setup();
      await waitFor(() => expect(document.activeElement).toBe(targetTrigger()));
      await user.keyboard('{Enter}');
      expect(optionFor('properNouns')).toHaveAttribute('aria-selected', 'true');

      await user.keyboard('{ArrowDown}{Enter}');
      expect(optionFor('properNouns-NovelName')).toHaveAttribute('aria-selected', 'true');
      expect(mockMoveEntries).not.toHaveBeenCalled();
    });

    test('Enter on Cancel cancels, with a target picked', async () => {
      renderPhrasesMove();
      const user = userEvent.setup();
      await chooseTarget('properNouns-NovelName');
      screen.getByRole('button', { name: 'Cancel' }).focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(mockOnClose).toHaveBeenCalled());
      expect(mockMoveEntries).not.toHaveBeenCalled();
    });

    test('the Enter that commits input-method text does not move', async () => {
      renderPhrasesMove();
      await chooseTarget('properNouns-NovelName');
      fireEvent.keyDown(targetTrigger(), { key: 'Enter', keyCode: 229 });
      expect(mockMoveEntries).not.toHaveBeenCalled();
    });

    test('Enter with no row showing does not move to the target picked before', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      renderPhrasesMove();
      const user = userEvent.setup();
      await waitFor(() => expect(document.activeElement).toBe(targetTrigger()));
      await user.keyboard('{Enter}');
      expect(optionFor('properNouns')).toHaveAttribute('aria-selected', 'true');

      await user.type(targetTrigger(), 'zzz{Enter}');
      expect(mockMoveEntries).not.toHaveBeenCalled();
    });

    test('↑ stops at the first row', async () => {
      renderPhrasesMove();
      const user = userEvent.setup();
      await waitFor(() => expect(document.activeElement).toBe(targetTrigger()));
      await user.keyboard('{ArrowUp}{ArrowUp}{Enter}');
      expect(optionFor('properNouns')).toHaveAttribute('aria-selected', 'true');
    });

    test('a successful move lists its target first, under Recent, the next time', async () => {
      mockMoveEntries.mockResolvedValue(undefined);
      const first = renderPhrasesMove();
      await chooseTarget('properNouns-Unloaded');
      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));
      await waitFor(() => expect(mockOnClose).toHaveBeenCalled());
      first.unmount();

      renderPhrasesMove();
      await openTargets();
      expect(screen.getByText('Recent')).toBeInTheDocument();
      expect(screen.getAllByRole('option')[0]).toHaveAttribute(
        'data-dictionary-id',
        'properNouns-Unloaded'
      );
      // …and again in the full list.
      expect(screen.getAllByRole('option')).toHaveLength(4);
    });

    test('a failed move is not remembered', async () => {
      mockMoveEntries.mockRejectedValue(new Error('disk full'));
      const first = renderPhrasesMove();
      await chooseTarget('properNouns-Unloaded');
      fireEvent.click(screen.getByRole('button', { name: 'Move Entry' }));
      await waitFor(() => expect(screen.getByText(/disk full/)).toBeInTheDocument());
      first.unmount();

      renderPhrasesMove();
      await openTargets();
      expect(screen.queryByText('Recent')).not.toBeInTheDocument();
    });

    test('each row leads with its kind glyph, named on hover, then tier, count and markers', async () => {
      renderPhrasesMove();
      await openTargets();

      const base = optionFor('properNouns');
      const kind = within(base).getByTitle('Proper nouns');
      expect(kind).toHaveTextContent('名');
      expect(base).toHaveTextContent('Base');
      expect(base).toHaveTextContent('2'); // 张三, 你好
      // 你好 already lives there: moving it collides.
      expect(within(base).getByText('has 1')).toBeInTheDocument();
      expect(within(base).queryByText('inactive')).not.toBeInTheDocument();

      const novel = optionFor('properNouns-NovelName');
      expect(novel).toHaveTextContent('Custom');
      expect(within(novel).getByText('inactive')).toBeInTheDocument();
      expect(within(novel).queryByText(/^has /)).not.toBeInTheDocument();

      expect(optionFor('properNouns-Unloaded')).toHaveTextContent('unread');
    });

    test('a pattern row carries the patterns glyph', async () => {
      render(
        <MoveDialog
          entries={['在<X>眼中']}
          currentDictionary="patterns"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      expect(within(optionFor('patterns-f_NovelName')).getByTitle('Patterns')).toHaveTextContent(
        '式'
      );
    });

    test('a phrases row carries the phrases glyph', async () => {
      render(
        <MoveDialog
          entries={['张三']}
          currentDictionary="properNouns"
          onClose={mockOnClose}
          onSuccess={mockOnSuccess}
        />
      );
      await openTargets();
      expect(within(optionFor('phrases')).getByTitle('Phrases')).toHaveTextContent('词');
    });
  });
});
