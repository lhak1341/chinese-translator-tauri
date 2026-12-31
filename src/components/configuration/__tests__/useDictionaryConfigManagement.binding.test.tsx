/**
 * The authority rule has two halves and both are here, because getting only the first would be
 * worse than getting neither — fiction rows reflect the binding and cannot be toggled, while
 * generic and theme rows stay fully editable. It is rendered through `ConfigurationManager`
 * rather than the hook alone so it asserts what a reader can actually click.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest';
import { act, render, renderHook, screen, fireEvent, waitFor } from '@testing-library/react';
import React, { Profiler, useEffect } from 'react';
import ConfigurationManager from '../ConfigurationManager';
import { useDictionaryConfigManagement } from '../useDictionaryConfigManagement';
import {
  useBookBindingActions,
  useBookBindingSelector,
  useBookBindingUi,
  type BookBindingActions,
} from '../../BookBindingContext';
import { invalidateAppConfig, loadAppConfig, saveAppConfig } from '../../../utils/appConfig';
import { installRealStores, withPatterns, type StoresHarness } from './realStores';

const { setBookDictionarySet } = vi.hoisted(() => ({
  setBookDictionarySet: vi.fn().mockResolvedValue(undefined),
}));
const { renameInBookRecords } = vi.hoisted(() => ({
  renameInBookRecords: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../utils/reader/records/BookRecordsBackend', () => ({
  setBookDictionarySet,
  addToDictionarySets: vi.fn().mockResolvedValue(undefined),
  setBookBinding: vi.fn().mockResolvedValue(undefined),
  renameInBookRecords,
}));

const holder = vi.hoisted(() => ({ useDictionary: (() => ({})) as () => unknown }));
vi.mock('../../dictionary/DictionaryContext', () => ({
  useDictionary: () => holder.useDictionary(),
}));

const BOOK = { fingerprint: 'fp1', fileName: 'Tạp đồ 卡徒.txt', title: 'Tạp đồ 卡徒' };
const BOUND = { fictionDictionary: 'properNouns-f_TapDo' };

let h: StoresHarness;

beforeEach(async () => {
  vi.clearAllMocks();
  renameInBookRecords.mockResolvedValue(undefined);
  // Deliberately stale and wrong for an open book: the previous book's fiction dictionary is
  // still in the saved list. What the reader sees must come from the binding, not from this.
  h = installRealStores({
    ids: withPatterns([
      'properNouns',
      'properNouns-_AiCap',
      'properNouns-f_TapDo',
      'properNouns-f_TruTien',
    ]),
    config: {
      activeProperNouns: ['properNouns', 'properNouns-f_TruTien'],
      defaultQuickAddDictionary: null,
    },
  });
  holder.useDictionary = h.useDictionary;
  await h.load();
});

function OpenBook(): null {
  const { announceOpenBook } = useBookBindingActions();
  useEffect(() => {
    void announceOpenBook(BOOK, BOUND, null);
  }, [announceOpenBook]);
  return null;
}

/** The apply an announced book triggers has finished: config written. */
async function applied(): Promise<void> {
  await waitFor(() => expect(h.disk.saveConfiguration).toHaveBeenCalled());
}

/** One dictionary row's label. The header can name a dictionary too (the quick-add default). */
const rowLabel = (label: string) => screen.getByText(label, { selector: 'label' });

function checkboxFor(label: string): HTMLInputElement {
  return rowLabel(label).querySelector('input')!;
}

/** The hook beside the binding, with the book already open when `book` is set. */
async function renderTab(book = false) {
  const view = renderHook(
    () => ({
      tab: useDictionaryConfigManagement(true),
      binding: { ...useBookBindingActions(), ...useBookBindingUi() },
    }),
    { wrapper: h.Wrapper }
  );
  await waitFor(() => expect(view.result.current.tab.isLoading).toBe(false));
  if (book) {
    act(() => {
      void view.result.current.binding.announceOpenBook(BOOK, BOUND, null);
    });
    await applied();
  }
  return view;
}

describe('Configuration while a book is open', () => {
  const renderOpen = () =>
    render(
      <h.Wrapper>
        <OpenBook />
        <ConfigurationManager isActive />
      </h.Wrapper>
    );

  test('fiction rows reflect the binding, not the last-saved config', async () => {
    renderOpen();
    await waitFor(() => expect(rowLabel('f_TapDo')).toBeInTheDocument());

    expect(checkboxFor('f_TapDo').checked).toBe(true);
    expect(checkboxFor('f_TruTien').checked).toBe(false);
  });

  test('fiction rows cannot be toggled here', async () => {
    renderOpen();
    await waitFor(() => expect(rowLabel('f_TapDo')).toBeInTheDocument());
    await applied();
    h.disk.saveConfiguration.mockClear();

    expect(checkboxFor('f_TapDo').disabled).toBe(true);
    expect(checkboxFor('f_TruTien').disabled).toBe(true);

    fireEvent.click(checkboxFor('f_TruTien'));
    expect(h.disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('generic and theme rows stay fully editable', async () => {
    renderOpen();
    await waitFor(() => expect(rowLabel('_AiCap')).toBeInTheDocument());
    await applied();

    expect(checkboxFor('_AiCap').disabled).toBe(false);
    expect(checkboxFor('General Purpose Dictionary').disabled).toBe(false);

    fireEvent.click(checkboxFor('_AiCap'));
    await waitFor(() =>
      expect(h.disk.disk.raw.activeProperNouns).toEqual([
        // The open book's dictionary, not the stale one the saved config listed: a generic
        // toggle must not resurrect the previous book's fiction entry.
        'properNouns',
        'properNouns-f_TapDo',
        'properNouns-_AiCap',
      ])
    );
  });

  test('names the book the fiction list is coming from', async () => {
    renderOpen();
    await waitFor(() => expect(screen.getByText(/set by Tạp đồ/)).toBeInTheDocument());
  });
});

describe('toggles made before the first save resolves', () => {
  // A toggle is computed from the config as it is when its write's turn comes. Computed from
  // React state instead, the second click starts from the list the first one has not yet
  // changed, and its save overwrites the first.
  test('both land when two checkboxes are clicked back to back', async () => {
    const { result } = await renderTab();

    await act(async () => {
      const first = result.current.tab.handleToggleDictionary('properNouns-_AiCap');
      const second = result.current.tab.handleToggleDictionary('properNouns');
      await Promise.all([first, second]);
    });

    expect(h.disk.disk.raw.activeProperNouns).toEqual([
      'properNouns-f_TruTien',
      'properNouns-_AiCap',
    ]);
    await waitFor(() =>
      expect(result.current.tab.activeDictionaries).toEqual([
        'properNouns-f_TruTien',
        'properNouns-_AiCap',
      ])
    );
  });
});

describe('Configuration with no book open', () => {
  test('fiction rows go back to being editable', async () => {
    render(
      <h.Wrapper>
        <ConfigurationManager isActive />
      </h.Wrapper>
    );
    await waitFor(() => expect(rowLabel('f_TruTien')).toBeInTheDocument());

    expect(checkboxFor('f_TruTien').checked).toBe(true);
    expect(checkboxFor('f_TruTien').disabled).toBe(false);
  });
});

describe('the Configuration tab after the open book rewrote config', () => {
  test('shows the default quick-add target the book set, and a click then clears it', async () => {
    const { result } = await renderTab();
    expect(result.current.tab.defaultQuickAddDictionary).toBeNull();

    await act(async () => {
      await saveAppConfig({ ui: { defaultQuickAddDictionary: 'properNouns-f_TapDo' } });
    });
    await waitFor(() =>
      expect(result.current.tab.defaultQuickAddDictionary).toBe('properNouns-f_TapDo')
    );

    await act(async () => {
      await result.current.tab.handleSetDefaultQuickAdd('properNouns-f_TapDo');
    });
    expect(h.disk.disk.raw.defaultQuickAddDictionary).toBeNull();
    await waitFor(() => expect(result.current.tab.defaultQuickAddDictionary).toBeNull());
  });
});

describe('the default Cmd-5 dictionary while a book bound to fiction is open', () => {
  // `quickAddViewForBinding` points every Add at the open book's dictionary, so a default written
  // here would change nothing now and be overwritten by the next book's bind. The tab shows what
  // Cmd-5 does, and does not offer the write.
  const BOUND_ID = 'properNouns-f_TapDo';

  test('shows the bound dictionary as the default, whatever config says', async () => {
    const { result } = await renderTab(true);
    await act(async () => {
      await saveAppConfig({ ui: { defaultQuickAddDictionary: 'properNouns-_AiCap' } });
    });

    await waitFor(() => expect(result.current.tab.defaultQuickAddDictionary).toBe(BOUND_ID));
    expect(result.current.tab.isDefaultLockedByBook).toBe(true);
  });

  test('refuses to write a default', async () => {
    const { result } = await renderTab(true);
    h.disk.saveConfiguration.mockClear();

    await act(async () => {
      await result.current.tab.handleSetDefaultQuickAdd('properNouns-_AiCap');
    });

    expect(h.disk.saveConfiguration).not.toHaveBeenCalled();
  });

  test('disables every bookmark button and says why', async () => {
    render(
      <h.Wrapper>
        <OpenBook />
        <ConfigurationManager isActive />
      </h.Wrapper>
    );
    await waitFor(() => expect(rowLabel('f_TapDo')).toBeInTheDocument());
    await applied();

    const bookmarks = await screen.findAllByTitle(/Cmd-5 follows the open book/);
    expect(bookmarks.length).toBeGreaterThan(0);
    for (const button of bookmarks) expect(button).toBeDisabled();
  });

  test('leaves the default editable once the book is closed', async () => {
    const { result } = await renderTab(true);
    act(() => result.current.binding.announceClosedBook());
    await waitFor(() => expect(result.current.tab.isDefaultLockedByBook).toBe(false));

    await act(async () => {
      await result.current.tab.handleSetDefaultQuickAdd('properNouns-_AiCap');
    });

    expect(h.disk.disk.raw.defaultQuickAddDictionary).toBe('properNouns-_AiCap');
  });
});

describe('a tier move from the Configuration tab', () => {
  // Rust renames the files and rewrites config, then the binding context may save again. The
  // tab ends up showing the Dictionary Store's list and what the config file now says.
  test('renames the row and shows the active list and quick-add default the move left', async () => {
    h.disk.disk.raw.activeProperNouns = ['properNouns', 'properNouns-_AiCap'];
    h.disk.disk.raw.defaultQuickAddDictionary = 'properNouns-_AiCap';
    const { result } = await renderTab();
    expect(result.current.tab.defaultQuickAddDictionary).toBe('properNouns-_AiCap');

    await act(async () => {
      await result.current.tab.handleMoveTier('properNouns-_AiCap');
    });

    await waitFor(() => {
      expect(result.current.tab.availableDictionaries).toContain('properNouns-f_AiCap');
      expect(result.current.tab.activeDictionaries).toEqual(['properNouns', 'properNouns-f_AiCap']);
      expect(result.current.tab.defaultQuickAddDictionary).toBe('properNouns-f_AiCap');
    });
    expect(result.current.tab.availableDictionaries).not.toContain('properNouns-_AiCap');
    expect(h.files['patterns-f_AiCap']).toBeDefined();
  });

  test('a refused move changes nothing on screen', async () => {
    const { result } = await renderTab();
    h.api.renameProperNounsDictionary.mockResolvedValueOnce({
      success: false,
      error: 'already exists',
    });

    await act(async () => {
      await result.current.tab.handleMoveTier('properNouns-_AiCap');
    });

    expect(result.current.tab.error).toContain('already exists');
    expect(result.current.tab.availableDictionaries).toContain('properNouns-_AiCap');
    expect(result.current.tab.availableDictionaries).not.toContain('properNouns-f_AiCap');
  });
});

describe('creating and renaming go through the binding context', () => {
  // The rows come from the Dictionary Store, which re-lists as each operation finishes. Books
  // bound to a fiction dictionary name it in their records, which this tab cannot see; only the
  // binding context carries a rename into them.
  async function renameRow(
    tab: Awaited<ReturnType<typeof renderTab>>['result'],
    from: string,
    to: string
  ) {
    act(() => tab.current.tab.handleStartRename(from));
    act(() => tab.current.tab.updateRenameValue(to));
    await act(async () => {
      await tab.current.tab.handleConfirmRename();
    });
  }

  test('a fiction rename updates the book records, and the row and active list follow', async () => {
    h.disk.disk.raw.activeProperNouns = ['properNouns', 'properNouns-f_TapDo'];
    const { result } = await renderTab();

    await renameRow(result, 'properNouns-f_TapDo', 'f_TapDoMoi');

    expect(renameInBookRecords).toHaveBeenCalledWith(
      'properNouns-f_TapDo',
      'properNouns-f_TapDoMoi'
    );
    await waitFor(() => {
      expect(result.current.tab.availableDictionaries).toContain('properNouns-f_TapDoMoi');
      expect(result.current.tab.activeDictionaries).toEqual([
        'properNouns',
        'properNouns-f_TapDoMoi',
      ]);
    });
    expect(result.current.tab.availableDictionaries).not.toContain('properNouns-f_TapDo');
  });

  test('a theme dictionary renames through the same call, carried into the books that use it', async () => {
    const { result } = await renderTab();

    await renameRow(result, 'properNouns-_AiCap', '_AiCapMoi');

    expect(h.api.renameProperNounsDictionary).toHaveBeenCalledWith(
      'properNouns-_AiCap',
      'properNouns-_AiCapMoi'
    );
    expect(renameInBookRecords).toHaveBeenCalledWith('properNouns-_AiCap', 'properNouns-_AiCapMoi');
    await waitFor(() =>
      expect(result.current.tab.availableDictionaries).toContain('properNouns-_AiCapMoi')
    );
  });

  test('a rename whose book records failed surfaces its error, and the row follows the files', async () => {
    renameInBookRecords.mockRejectedValueOnce(new Error('locked'));
    const { result } = await renderTab();

    await renameRow(result, 'properNouns-f_TapDo', 'f_TapDoMoi');

    expect(result.current.tab.error).toContain('books that use it still name the old dictionary');
    expect(result.current.tab.renamingDictionaryId).toBeNull();
    await waitFor(() =>
      expect(result.current.tab.availableDictionaries).toContain('properNouns-f_TapDoMoi')
    );
  });

  test('a refused rename shows its error and leaves the row', async () => {
    const { result } = await renderTab();
    h.api.renameProperNounsDictionary.mockResolvedValueOnce({
      success: false,
      error: 'Dictionary already exists',
    });

    await renameRow(result, 'properNouns-_AiCap', '_Other');

    expect(result.current.tab.renameError).toBe('Dictionary already exists');
    expect(result.current.tab.renamingDictionaryId).toBe('properNouns-_AiCap');
    expect(result.current.tab.error).toBeNull();
    expect(result.current.tab.availableDictionaries).toContain('properNouns-_AiCap');
  });

  test('a created fiction pair gets its row and is active, with no list kept by the tab', async () => {
    const { result } = await renderTab();

    act(() => result.current.tab.updateDraftName('f_DaiBatHau'));
    await act(async () => {
      await result.current.tab.handleCreateDictionary();
    });

    expect(h.api.createFictionDictionaryPair).toHaveBeenCalledWith('properNouns-f_DaiBatHau');
    await waitFor(() => {
      expect(result.current.tab.availableDictionaries).toContain('properNouns-f_DaiBatHau');
      expect(result.current.tab.activeDictionaries).toContain('properNouns-f_DaiBatHau');
    });
    // The Reader's binding dialog reads the same list.
    expect(result.current.binding.fictionDictionaries).toContain('properNouns-f_DaiBatHau');
  });

  test('a dictionary created but not activated keeps its row and shows why', async () => {
    const { result } = await renderTab();
    h.disk.saveConfiguration.mockResolvedValueOnce({ success: false, error: 'disk full' });

    act(() => result.current.tab.updateDraftName('Custom'));
    await act(async () => {
      await result.current.tab.handleCreateDictionary();
    });

    await waitFor(() => {
      expect(result.current.tab.availableDictionaries).toContain('properNouns-Custom');
    });
    expect(result.current.tab.activeDictionaries).not.toContain('properNouns-Custom');
    expect(result.current.tab.error).toContain('not activated');
  });
});

describe('where an error shows, and when it goes', () => {
  type Tab = ReturnType<typeof useDictionaryConfigManagement>;

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  const failNextSave = () =>
    h.disk.saveConfiguration.mockResolvedValueOnce({
      success: false,
      error: 'disk full',
    } as never);

  test.each<[string, (tab: Tab) => unknown]>([
    ['a toggle', (tab) => tab.handleToggleDictionary('properNouns-_AiCap')],
    ['a new default', (tab) => tab.handleSetDefaultQuickAdd('properNouns-_AiCap')],
    ['a tier move', (tab) => tab.handleMoveTier('properNouns-_AiCap')],
    ['applying a preset', (tab) => tab.handleApplyPreset('Hiện đại')],
    ['deleting a preset', (tab) => tab.handleDeletePreset('Hiện đại')],
    ['opening the New dialog', (tab) => tab.openCreateModal()],
    ['opening a rename', (tab) => tab.handleStartRename('properNouns-_AiCap')],
    ['opening the save-preset dialog', (tab) => tab.openSavePreset()],
    ['opening the rename-preset dialog', (tab) => tab.openRenamePreset('Hiện đại')],
  ])('%s clears the last banner', async (_name, act_) => {
    const { result } = await renderTab();
    failNextSave();
    await act(async () => {
      await result.current.tab.handleToggleDictionary('properNouns-_AiCap');
    });
    expect(result.current.tab.error).toContain('disk full');

    await act(async () => {
      await act_(result.current.tab);
    });
    expect(result.current.tab.error).toBeNull();
  });

  test('a success that lands after a failure does not hide it', async () => {
    const { result } = await renderTab();
    failNextSave();
    await act(async () => {
      await Promise.all([
        result.current.tab.handleToggleDictionary('properNouns-_AiCap'),
        result.current.tab.handleSetDefaultQuickAdd('properNouns-_AiCap'),
      ]);
    });
    expect(result.current.tab.defaultQuickAddDictionary).toBe('properNouns-_AiCap');
    expect(result.current.tab.error).toContain('disk full');
  });

  test("a preset's save holds its form: no second submit, no close, and its failure lands there", async () => {
    const { result } = await renderTab();
    const answer = deferred<{ success: boolean; error?: string }>();
    act(() => result.current.tab.openSavePreset());
    act(() => result.current.tab.updatePresetName('Hiện đại'));
    h.disk.saveConfiguration.mockClear();
    h.disk.saveConfiguration.mockReturnValueOnce(answer.promise as never);

    let first!: Promise<void>;
    let second!: Promise<void>;
    await act(async () => {
      first = result.current.tab.handleSubmitPreset();
      second = result.current.tab.handleSubmitPreset();
    });
    expect(result.current.tab.isNaming).toBe(true);
    act(() => result.current.tab.closePresetDialog());
    expect(result.current.tab.presetDialog).not.toBeNull();

    await act(async () => {
      answer.resolve({ success: false, error: 'disk full' });
      await Promise.all([first, second]);
    });
    expect(h.disk.saveConfiguration).toHaveBeenCalledTimes(1);
    expect(result.current.tab.presetError).toMatch(/disk full/);
    expect(result.current.tab.isNaming).toBe(false);

    act(() => result.current.tab.closePresetDialog());
    expect(result.current.tab.presetDialog).toBeNull();
  });

  test('a create holds its form: no second submit, no close, and its refusal lands there', async () => {
    const { result } = await renderTab();
    const answer = deferred<{ success: boolean; error?: string }>();
    h.api.createProperNounsDictionary.mockReturnValueOnce(answer.promise as never);
    act(() => result.current.tab.openCreateModal());
    act(() => result.current.tab.updateDraftName('Custom'));

    let first!: Promise<void>;
    await act(async () => {
      first = result.current.tab.handleCreateDictionary();
      void result.current.tab.handleCreateDictionary();
    });
    expect(result.current.tab.isNaming).toBe(true);
    act(() => result.current.tab.closeCreateModal());
    expect(result.current.tab.showNewDictionaryModal).toBe(true);

    await act(async () => {
      answer.resolve({ success: false, error: 'disk full' });
      await first;
    });
    expect(h.api.createProperNounsDictionary).toHaveBeenCalledTimes(1);
    expect(result.current.tab.createError).toBe('disk full');
    expect(result.current.tab.error).toBeNull();
    expect(result.current.tab.isNaming).toBe(false);

    act(() => result.current.tab.closeCreateModal());
    expect(result.current.tab.showNewDictionaryModal).toBe(false);
    expect(result.current.tab.createError).toBeNull();
  });

  test('a rename holds its row: no second submit, no cancel, no rename of another', async () => {
    const { result } = await renderTab();
    const answer = deferred<{ success: boolean; error?: string }>();
    h.api.renameProperNounsDictionary.mockReturnValueOnce(answer.promise as never);
    act(() => result.current.tab.handleStartRename('properNouns-_AiCap'));
    act(() => result.current.tab.updateRenameValue('_Other'));

    let first!: Promise<void>;
    await act(async () => {
      first = result.current.tab.handleConfirmRename();
      void result.current.tab.handleConfirmRename();
    });
    act(() => result.current.tab.handleCancelRename());
    act(() => result.current.tab.handleStartRename('properNouns-f_TapDo'));
    expect(result.current.tab.renamingDictionaryId).toBe('properNouns-_AiCap');

    await act(async () => {
      answer.resolve({ success: false, error: 'disk full' });
      await first;
    });
    expect(h.api.renameProperNounsDictionary).toHaveBeenCalledTimes(1);
    expect(result.current.tab.renameError).toBe('disk full');

    act(() => result.current.tab.updateRenameValue('_Another'));
    expect(result.current.tab.renameError).toBeNull();
  });
});

describe('the saved config the tab mirrors', () => {
  test('fills the rows when the config was already cached before the tab mounted', async () => {
    await loadAppConfig();

    const { result } = await renderTab();

    expect(result.current.tab.activeDictionaries).toEqual(['properNouns', 'properNouns-f_TruTien']);
  });

  test('follows a write made after it mounted', async () => {
    const { result } = await renderTab();

    await act(async () => {
      await saveAppConfig({ ui: { defaultQuickAddDictionary: 'properNouns-_AiCap' } });
    });

    await waitFor(() =>
      expect(result.current.tab.defaultQuickAddDictionary).toBe('properNouns-_AiCap')
    );
  });
});

describe('presets and the open book', () => {
  const renderScreen = (withBook: boolean) =>
    render(
      <h.Wrapper>
        {withBook && <OpenBook />}
        <ConfigurationManager isActive />
      </h.Wrapper>
    );

  test('says the rows are saved for the open book, and only then', async () => {
    const { unmount } = renderScreen(false);
    await waitFor(() => expect(rowLabel('_AiCap')).toBeInTheDocument());
    expect(screen.queryByText(/Saved for/)).toBeNull();
    unmount();

    renderScreen(true);
    await applied();
    expect(await screen.findByText(/Saved for/)).toHaveTextContent(`Saved for ${BOOK.title}`);
  });

  test('does not promise to save for a book whose dictionaries could not be applied', async () => {
    h.disk.saveConfiguration.mockRejectedValueOnce(new Error('disk full'));
    renderScreen(true);

    expect(await screen.findByText(/changes here are not saved for this book/)).toHaveTextContent(
      BOOK.title
    );
    expect(screen.queryByText(/Saved for/)).toBeNull();
  });

  test('saving a preset keeps the active non-fiction dictionaries under its name', async () => {
    renderScreen(true);
    await applied();
    fireEvent.click(checkboxFor('_AiCap'));
    await waitFor(() => expect(checkboxFor('_AiCap').checked).toBe(true));

    fireEvent.click(screen.getByText('Save active as preset…'));
    fireEvent.change(await screen.findByLabelText('Preset Name'), {
      target: { value: 'Hiện đại' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The book's fiction dictionary is not part of it: fiction stays with each book.
    await waitFor(async () =>
      expect((await loadAppConfig()).ui.dictionaryPresets).toEqual([
        { name: 'Hiện đại', dictionaries: ['properNouns', 'properNouns-_AiCap'] },
      ])
    );
  });

  test('the preset dialog is read-only, with no Save or Cancel, while it saves', async () => {
    renderScreen(false);
    await waitFor(() => expect(rowLabel('_AiCap')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Save active as preset…'));
    const name = await screen.findByLabelText('Preset Name');
    fireEvent.change(name, { target: { value: 'Hiện đại' } });
    let finish!: (result: { success: boolean }) => void;
    h.disk.saveConfiguration.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)) as never
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(name).toHaveAttribute('readonly'));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();

    await act(async () => finish({ success: true }));
    await waitFor(() => expect(screen.queryByLabelText('Preset Name')).not.toBeInTheDocument());
  });

  test('a name already taken is refused in the dialog', async () => {
    await saveAppConfig({ ui: { dictionaryPresets: [{ name: 'Hiện đại', dictionaries: [] }] } });
    renderScreen(false);
    await waitFor(() => expect(rowLabel('_AiCap')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Save active as preset…'));
    fireEvent.change(await screen.findByLabelText('Preset Name'), {
      target: { value: 'Hiện đại' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/already exists/)).toBeInTheDocument();
  });

  test('applying a preset turns its dictionaries on, and the open book saves them', async () => {
    await saveAppConfig({
      ui: {
        dictionaryPresets: [
          { name: 'Hiện đại', dictionaries: ['properNouns-_AiCap', 'properNouns-_Gone'] },
        ],
      },
    });
    renderScreen(true);
    await applied();
    await waitFor(() => expect(checkboxFor('_AiCap').checked).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: /Hiện đại/ }));

    await waitFor(() => expect(checkboxFor('_AiCap').checked).toBe(true));
    // The missing one is skipped; the binding keeps the fiction slice.
    expect((await loadAppConfig()).engine.activeProperNouns).toEqual([
      'properNouns',
      'properNouns-f_TapDo',
      'properNouns-_AiCap',
    ]);
    await waitFor(() =>
      expect(setBookDictionarySet).toHaveBeenLastCalledWith('fp1', {
        activeProperNouns: ['properNouns', 'properNouns-_AiCap'],
        defaultQuickAddDictionary: null,
      })
    );
  });
});

describe('Configuration while its tab is hidden', () => {
  // Every tab is mounted at once; a binding publish must not re-render this one out of sight
  // (#111). It keeps the binding it last showed, and reads the live one when it shows again.
  let actions: BookBindingActions;
  let isApplying = false;
  function Binding(): null {
    actions = useBookBindingActions();
    isApplying = useBookBindingSelector((snapshot) => snapshot.isApplying);
    return null;
  }

  test('a binding change made while hidden shows on its first render after the tab shows, and none before', async () => {
    // Bound to the dictionary config already lists and files into, so the open writes no
    // config: what reaches the tab is the binding alone.
    h.disk.disk.raw.defaultQuickAddDictionary = 'properNouns-f_TruTien';
    invalidateAppConfig();
    let renders = 0;
    const screenWith = (isActive: boolean) => (
      <h.Wrapper>
        <Binding />
        <Profiler id="configuration" onRender={() => (renders += 1)}>
          <ConfigurationManager isActive={isActive} />
        </Profiler>
      </h.Wrapper>
    );
    const { rerender } = render(screenWith(false));
    await waitFor(() => expect(rowLabel('f_TruTien')).toBeInTheDocument());
    h.disk.saveConfiguration.mockClear();
    renders = 0;

    act(() => {
      void actions.announceOpenBook(
        BOOK,
        { fictionDictionary: 'properNouns-f_TruTien' },
        { activeProperNouns: ['properNouns'], defaultQuickAddDictionary: null }
      );
    });
    await waitFor(() => expect(isApplying).toBe(false));
    expect(h.disk.saveConfiguration).not.toHaveBeenCalled();

    expect(renders).toBe(0);
    expect(screen.queryByText(/set by Tạp đồ/)).toBeNull();

    rerender(screenWith(true));
    expect(screen.getByText(/set by Tạp đồ/)).toBeInTheDocument();
    expect(renders).toBe(1);
  });
});
