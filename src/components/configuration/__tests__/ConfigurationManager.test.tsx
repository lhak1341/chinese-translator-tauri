/**
 * Tests for ConfigurationManager's create, rename and mount-time migration, over the real
 * Dictionary Store and binding provider (`realStores.tsx`).
 *
 * Fiction IDs are created as a pair (ADR-027), custom IDs as one file, and both go through the
 * binding context. A failed create surfaces as an error without adding a row. Every successful
 * create, rename and migration reaches the Dictionary Store, so what the tab lists never lags
 * behind what it just wrote to disk (the Cmd-6 staleness gap, architecture review 2026-07-17).
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import React from 'react';
import ConfigurationManager from '../ConfigurationManager';
import { isDialogOpen } from '../../../utils/ui/OpenDialog';
import { installRealStores, withPatterns, type StoresHarness } from './realStores';

// The engine module is 300+ KB and only its debug-level enum is needed here.
vi.mock('../../../utils/reader/records/BookRecordsBackend', () => ({
  setBookDictionarySet: vi.fn().mockResolvedValue(undefined),
  dropFromDictionarySets: vi.fn().mockResolvedValue(undefined),
  addToDictionarySets: vi.fn().mockResolvedValue(undefined),
  setBookBinding: vi.fn().mockResolvedValue(undefined),
  renameBoundDictionary: vi.fn().mockResolvedValue(undefined),
  unbindDictionary: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../EngineContext', () => ({
  useEngine: () => ({ reinitializeEngine: vi.fn().mockResolvedValue({ ok: true }) }),
}));

const holder = vi.hoisted(() => ({ useDictionary: (() => ({})) as () => unknown }));
vi.mock('../../dictionary/DictionaryContext', () => ({
  useDictionary: () => holder.useDictionary(),
}));

let h: StoresHarness;

/** No book is open: these tests are about creating and renaming dictionaries, not about the
 * Reader's authority over the fiction slice (see useDictionaryConfigManagement.binding.test). */
async function mount(ids: string[], config: Record<string, unknown> = { activeProperNouns: [] }) {
  vi.clearAllMocks();
  h = installRealStores({ ids, config });
  holder.useDictionary = h.useDictionary;
  await h.load();
  render(
    <h.Wrapper>
      <ConfigurationManager isActive />
    </h.Wrapper>
  );
}

async function openModalAndCreate(name: string) {
  await waitFor(() => expect(screen.getByText('New')).toBeInTheDocument());
  fireEvent.click(screen.getByText('New'));

  const input = screen.getByPlaceholderText('e.g., HarryPotter, JourneyToTheWest');
  fireEvent.change(input, { target: { value: name } });
  fireEvent.click(screen.getByText('Create'));
}

describe('ConfigurationManager — each tab’s engine', () => {
  test.each([
    ['the Reader', /Read books with the new engine/, 'nativeEngine', 'translatorNativeEngine'],
    ['the Translator', /Translator tab with the new/, 'translatorNativeEngine', 'nativeEngine'],
  ])('%s: on until unticked, and a click saves it alone', async (_tab, name, field, other) => {
    await mount(['properNouns']);
    const box = await screen.findByRole('checkbox', { name });
    expect(box.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(box);
    await waitFor(() => expect(h.disk.disk.raw[field]).toBe(false));
    expect(box.getAttribute('aria-checked')).toBe('false');
    // The other tab keeps its own default.
    expect(h.disk.disk.raw[other]).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(h.disk.disk.raw[field]).toBe(true));
  });
});

describe('ConfigurationManager handleCreateDictionary', () => {
  beforeEach(() => mount(['properNouns']));

  test('fiction ID is created as a pair, and both halves reach the Dictionary Store', async () => {
    await openModalAndCreate('f_Test');

    await waitFor(() => expect(screen.getByText('f_Test')).toBeInTheDocument());
    expect(h.api.createFictionDictionaryPair).toHaveBeenCalledWith('properNouns-f_Test');
    expect(h.api.createProperNounsDictionary).not.toHaveBeenCalled();
    expect(Object.keys(h.store.getSnapshot().dictionaries)).toEqual(
      expect.arrayContaining(['properNouns-f_Test', 'patterns-f_Test'])
    );
  });

  test('non-fiction ID is one file, with no patterns half', async () => {
    await openModalAndCreate('Test');

    await waitFor(() => expect(screen.getByText('Test')).toBeInTheDocument());
    expect(h.api.createProperNounsDictionary).toHaveBeenCalledWith('properNouns-Test');
    expect(h.api.createFictionDictionaryPair).not.toHaveBeenCalled();
    expect(h.api.createStructuralPatternsDictionary).not.toHaveBeenCalled();
    expect(h.store.getSnapshot().dictionaries['properNouns-Test']).toBeDefined();
    expect(Object.keys(h.store.getSnapshot().dictionaries)).not.toContain('patterns-Test');
  });

  test('create shows the new dictionary checked: Rust activated it, and the tab re-reads config', async () => {
    await openModalAndCreate('Test');

    // Regression: creation also activates on disk (Rust-side); the checkbox must reflect that
    // without a second click.
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /Test/ })).toBeChecked());
    expect(h.disk.disk.raw.activeProperNouns).toEqual(['properNouns-Test']);
  });

  test('fiction pair failure surfaces an error and does not add the dictionary', async () => {
    h.api.createFictionDictionaryPair.mockResolvedValueOnce({
      success: false,
      error: 'Failed to create paired patterns dictionary: disk full. Rolled back.',
    });

    await openModalAndCreate('f_Broken');

    await waitFor(() =>
      expect(
        screen.getByText(/^Failed to create paired patterns dictionary/).closest('[role="dialog"]')
      ).not.toBeNull()
    );
    expect(screen.queryByText('f_Broken')).not.toBeInTheDocument();
    expect(h.store.getSnapshot().dictionaries['properNouns-f_Broken']).toBeUndefined();
  });
});

describe('ConfigurationManager — create-modal draft name (architecture review 2026-08-12, candidate #3)', () => {
  beforeEach(() => mount(['properNouns']));

  // Regression: closeCreateModal() now clears newDictionaryName on every close, not just on
  // a successful create — Cancel used to leave a stale draft behind for the next time the
  // modal opened (the two close paths had silently drifted from each other).
  test('Cancel clears the draft name — reopening shows an empty input, not the stale value', async () => {
    await waitFor(() => expect(screen.getByText('New')).toBeInTheDocument());
    fireEvent.click(screen.getByText('New'));
    fireEvent.change(screen.getByPlaceholderText('e.g., HarryPotter, JourneyToTheWest'), {
      target: { value: 'Abandoned' },
    });
    fireEvent.click(screen.getByText('Cancel'));

    fireEvent.click(screen.getByText('New'));
    expect(screen.getByPlaceholderText('e.g., HarryPotter, JourneyToTheWest')).toHaveValue('');
  });
});

describe('ConfigurationManager — the New dialog', () => {
  beforeEach(() => mount(['properNouns']));

  test('a refused name shows inside the dialog, goes on typing, and creates nothing', async () => {
    await openModalAndCreate('Tạp đồ');

    const refusal = await screen.findByText(/^Use only letters A-Z/);
    expect(refusal.closest('[role="dialog"]')).not.toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(h.api.createProperNounsDictionary).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Dictionary Name'), { target: { value: 'Tap' } });
    expect(screen.queryByText(/^Use only letters A-Z/)).toBeNull();
  });

  test('the page behind it stands its plain hotkeys down', async () => {
    fireEvent.click(await screen.findByText('New'));
    await screen.findByLabelText('Dictionary Name');
    expect(isDialogOpen()).toBe(true);
  });
});

describe('ConfigurationManager — structural-pattern migration on mount', () => {
  test('creates and loads the missing patterns-f_* dict for a pre-existing fiction proper-noun dict', async () => {
    await mount(['properNouns', 'properNouns-f_Existing']);

    await waitFor(() =>
      expect(h.api.createStructuralPatternsDictionary).toHaveBeenCalledWith('patterns-f_Existing')
    );
    await waitFor(() =>
      expect(h.store.getSnapshot().dictionaries['patterns-f_Existing']).toBeDefined()
    );
  });

  test('does not re-create or reload a patterns dict that already exists', async () => {
    await mount(withPatterns(['properNouns', 'properNouns-f_Existing']));

    await waitFor(() => expect(screen.getByText('f_Existing')).toBeInTheDocument());
    expect(h.api.createStructuralPatternsDictionary).not.toHaveBeenCalled();
  });
});

describe('ConfigurationManager handleConfirmRename', () => {
  async function openRenameAndConfirm(existingLabel: string, newName: string) {
    await waitFor(() => expect(screen.getByText(existingLabel)).toBeInTheDocument());
    const row = screen.getByText(existingLabel).closest('div');
    const renameButton = row!.querySelector('[title="Rename dictionary"]') as HTMLElement;
    fireEvent.click(renameButton);

    const input = screen.getByDisplayValue(existingLabel);
    fireEvent.change(input, { target: { value: newName } });
    fireEvent.click(screen.getByTitle('Confirm rename'));
  }

  test('the Enter that commits input-method text does not rename', async () => {
    await mount(['properNouns', 'properNouns-Old']);
    await waitFor(() => expect(screen.getByText('Old')).toBeInTheDocument());
    const row = screen.getByText('Old').closest('div');
    fireEvent.click(row!.querySelector('[title="Rename dictionary"]') as HTMLElement);
    const input = screen.getByDisplayValue('Old');
    // The rename waits its turn, so a call by the first Enter is seen by the name it carries.
    fireEvent.change(input, { target: { value: 'Half' } });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.change(input, { target: { value: 'New' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(h.api.renameProperNounsDictionary).toHaveBeenCalledOnce());
    expect(h.api.renameProperNounsDictionary).toHaveBeenCalledWith(
      'properNouns-Old',
      'properNouns-New'
    );
  });

  test('non-fiction rename swaps the ids in memory as one store operation', async () => {
    await mount(['properNouns', 'properNouns-Old']);

    await openRenameAndConfirm('Old', 'New');

    await waitFor(() => expect(screen.getByText('New')).toBeInTheDocument());
    expect(h.api.renameProperNounsDictionary).toHaveBeenCalledWith(
      'properNouns-Old',
      'properNouns-New'
    );
    const inMemory = Object.keys(h.store.getSnapshot().dictionaries);
    expect(inMemory).toContain('properNouns-New');
    expect(inMemory).not.toContain('properNouns-Old');
    expect(screen.queryByText('Old')).not.toBeInTheDocument();
  });

  test('fiction rename moves both halves, and the row follows', async () => {
    await mount(withPatterns(['properNouns', 'properNouns-f_Old']));

    await openRenameAndConfirm('f_Old', 'f_New');

    await waitFor(() => expect(screen.getByText('f_New')).toBeInTheDocument());
    expect(Object.keys(h.store.getSnapshot().dictionaries)).toEqual(
      expect.arrayContaining(['properNouns-f_New', 'patterns-f_New'])
    );
  });

  test('a rename typed into another tier is refused, and nothing moves', async () => {
    await mount(withPatterns(['properNouns', 'properNouns-f_Old']));

    await openRenameAndConfirm('f_Old', '_Old');

    await waitFor(() => expect(screen.getByText(/^A rename keeps/)).toBeInTheDocument());
    expect(h.api.renameProperNounsDictionary).not.toHaveBeenCalled();
    expect(Object.keys(h.store.getSnapshot().dictionaries)).toContain('properNouns-f_Old');
  });

  test('rename failure leaves the dictionaries in memory untouched', async () => {
    await mount(['properNouns', 'properNouns-Old']);
    h.api.renameProperNounsDictionary.mockResolvedValueOnce({
      success: false,
      error: 'Dictionary already exists',
    });

    await openRenameAndConfirm('Old', 'New');

    await waitFor(() => expect(screen.getByText('Dictionary already exists')).toBeInTheDocument());
    expect(Object.keys(h.store.getSnapshot().dictionaries)).toContain('properNouns-Old');
    expect(Object.keys(h.store.getSnapshot().dictionaries)).not.toContain('properNouns-New');
    // A refused rename wrote nothing, so the cached config was never dropped.
    expect(h.disk.loadConfiguration).toHaveBeenCalledTimes(1);
  });
});

describe('ConfigurationManager — tier context menu (kit ContextMenu, style-kit issue 12)', () => {
  test('right-click on a fiction row offers Promote to Generic; Escape closes it', async () => {
    await mount(['properNouns', 'properNouns-f_Test', 'patterns-f_Test']);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByText('f_Test')).toBeInTheDocument());
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('f_Test') });
    await screen.findByRole('menu', { name: 'Dictionary actions' });
    const item = screen.getByRole('menuitem', { name: 'Promote to Generic' });
    expect(item.getAttribute('aria-disabled')).not.toBe('true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  test('choosing Promote to Generic moves the row to the generic tier', async () => {
    await mount(['properNouns', 'properNouns-f_Test', 'patterns-f_Test']);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByText('f_Test')).toBeInTheDocument());
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('f_Test') });
    await user.click(await screen.findByRole('menuitem', { name: 'Promote to Generic' }));
    await waitFor(() =>
      expect(Object.keys(h.store.getSnapshot().dictionaries)).toEqual(
        expect.arrayContaining(['properNouns-_Test', 'patterns-_Test'])
      )
    );
    expect(Object.keys(h.store.getSnapshot().dictionaries)).not.toContain('properNouns-f_Test');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  test('the move is disabled when the other tier already holds the name', async () => {
    await mount([
      'properNouns',
      'properNouns-f_Test',
      'patterns-f_Test',
      'properNouns-_Test',
      'patterns-_Test',
    ]);
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByText('f_Test')).toBeInTheDocument());
    await user.pointer({ keys: '[MouseRight]', target: screen.getByText('f_Test') });
    await screen.findByRole('menu', { name: 'Dictionary actions' });
    expect(
      screen.getByRole('menuitem', { name: 'Promote to Generic' }).getAttribute('aria-disabled')
    ).toBe('true');
  });

  // A disabled kit context menu leaves the right click alone, so the row keeps the
  // WebView's own behaviour instead of a cancelled click that opens nothing.
  test('a row with no other tier opens no menu and leaves the right click alone', async () => {
    await mount(['properNouns', 'properNouns-Test']);
    const row = await screen.findByText('Test');
    expect(fireEvent.contextMenu(row)).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
