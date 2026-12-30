/**
 * Composition coverage for DictionaryManager + EnhancedVirtualizedDictionaryTable
 * (architecture review 2026-07-17, candidate 1). Every hook EVDT composes
 * (useDictionaryEntryFilter, useVirtualScrollRange, useEntrySelection, useEntryEditAndMove,
 * useContextMenu) is individually tested, but the WIRING between them — and the lifted
 * SelectionState handoff to DictionaryManager, which renders the bulk-delete-confirm UI
 * itself — had zero coverage. This file exercises the real hooks together through the
 * rendered interface; only DictionaryContext (already covered by DictionaryContext.test.tsx
 * and useDictionaryCRUD.test.ts) and the 3 modal components (DictionaryEntry, MoveEntryDialog,
 * BulkMoveDialog — each gets its own dedicated test file, matching MoveEntryDialog.test.tsx)
 * are mocked. MoveDialog is the single unified dialog for both single-entry (context menu)
 * and bulk (checkbox multi-select) moves — see MoveDialog.test.tsx for its own dedicated
 * coverage; here only the EVDT-level wiring (which trigger produces which `entries` array) is
 * exercised.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { userEvent } from '@testing-library/user-event';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import React from 'react';
import DictionaryManager from '../DictionaryManager';
import type { BookBindingSnapshot } from '../../BookBindingStore';
import { VisibleTabProvider } from '../../VisibleTabContext';
import { installFakeConfigDisk } from '../../../test/fakeConfigDisk';
import { loadAppConfig, saveAppConfig } from '../../../utils/appConfig';

let configDisk: ReturnType<typeof installFakeConfigDisk>;

// What is active is config as the open book's binding implies it: config comes from a fake
// config.json behind the real `appConfig`, the binding from this mock, which re-renders its
// consumer on `notifyContextChange` like the provider would.
const binding = vi.hoisted(() => ({
  isBookOpen: false,
  boundFictionDictionary: null as string | null,
  // What Cmd-5 and Cmd-6 decide from (`loadQuickAddView`).
  quickAddView: null as {
    activeProperNouns: string[];
    defaultQuickAddDictionary: string | null;
  } | null,
}));
vi.mock('../../BookBindingContext', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    contextVersion.listeners.add(listener);
    return () => contextVersion.listeners.delete(listener);
  };
  return {
    useBookBindingSelector: (select: (snapshot: BookBindingSnapshot) => unknown) => {
      useSyncExternalStore(subscribe, () => contextVersion.value);
      return select({
        openBook: binding.isBookOpen
          ? { fingerprint: 'fp', fileName: 'novel.txt', title: 'Novel' }
          : null,
        binding: { fictionDictionary: binding.boundFictionDictionary },
        missingFictionDictionary: null,
        isApplying: false,
        error: null,
        applyError: null,
        isDictionarySetUnsaved: false,
      });
    },
    useBookBindingActions: () => ({ loadQuickAddView: async () => binding.quickAddView }),
  };
});

const {
  dictionariesRef,
  unreadRef,
  selectedDictionaryRef,
  setSelectedDictionary,
  bulkDeleteEntries,
  updateEntry,
  renameEntry,
  patchEntry,
  undo,
  redo,
  loadDictionary,
  importDictionaries,
  dictionaryTypes,
  commitEdit,
  subscribeRenames,
} = vi.hoisted(() => ({
  // Nothing renames here (`DictionaryManager.rename.test.tsx` does).
  subscribeRenames: () => () => {},
  dictionariesRef: {
    current: {
      'properNouns-Test': {
        你好: { translation: 'Xin chào' },
        再见: { translation: 'Tạm biệt' },
      },
      'properNouns-Other': {
        再见: { translation: 'Bye' },
      },
    } as Record<string, Record<string, { translation: string }>>,
  },
  unreadRef: { current: [] as string[] },
  selectedDictionaryRef: { current: 'properNouns-Test' },
  setSelectedDictionary: vi.fn((id: string) => {
    selectedDictionaryRef.current = id;
  }),
  bulkDeleteEntries: vi.fn().mockResolvedValue({ count: 0, missing: [] }),
  updateEntry: vi.fn().mockResolvedValue(undefined),
  renameEntry: vi.fn().mockResolvedValue(undefined),
  patchEntry: vi.fn().mockResolvedValue(undefined),
  undo: vi.fn().mockResolvedValue(true),
  redo: vi.fn().mockResolvedValue(true),
  loadDictionary: vi.fn().mockResolvedValue(undefined),
  importDictionaries: vi.fn().mockResolvedValue({ status: 'imported', message: 'Imported' }),
  commitEdit: vi.fn(async (plan: (dicts: Record<string, Record<string, unknown>>) => unknown) => ({
    status: 'ok' as const,
    edit: plan(dictionariesRef.current),
  })),
  // The Dictionary Store's list, one identity across renders.
  dictionaryTypes: {
    'properNouns-Test': { label: 'Test' },
    'properNouns-Other': { label: 'Other' },
    'properNouns-Inactive': { label: 'Inactive' },
    'properNouns-f_Novel': { label: 'Novel' },
  },
}));

const turn = vi.hoisted(() => ({ open: false }));

// Undo/redo buttons are disabled until the store says there is history.
const history = vi.hoisted(() => ({ canUndo: false, canRedo: false }));

// A real context re-renders its consumers when its value changes; a ref read by the mock does
// not, and `DictionaryManager` is memoized, so a bare `rerender` with the same props skips it.
// `notifyContextChange` plays the provider publishing a new value.
const contextVersion = vi.hoisted(() => ({ value: 0, listeners: new Set<() => void>() }));
function notifyContextChange(): void {
  contextVersion.value += 1;
  contextVersion.listeners.forEach((listener) => listener());
}

vi.mock('../DictionaryContext', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (listener: () => void) => {
    contextVersion.listeners.add(listener);
    return () => contextVersion.listeners.delete(listener);
  };
  return {
    // One write at a time, as the store's queue: `turn` is what an export must run inside.
    useDictionaryActions: () => ({
      betweenWrites: async (read: () => Promise<unknown>) => {
        turn.open = true;
        try {
          return await read();
        } finally {
          turn.open = false;
        }
      },
    }),
    useDictionary: () => {
      useSyncExternalStore(subscribe, () => contextVersion.value);
      return {
        dictionaries: dictionariesRef.current,
        unreadDictionaryIds: unreadRef.current,
        isLoading: false,
        selectedDictionary: selectedDictionaryRef.current,
        setSelectedDictionary,
        bulkDeleteEntries,
        updateEntry,
        renameEntry,
        patchEntry,
        undo,
        redo,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        loadDictionary,
        importDictionaries,
        dictionaryTypes,
        getDictionaries: () => dictionariesRef.current,
        subscribeDictionaries: subscribe,
        subscribeRenames,
        commitEdit,
      };
    },
  };
});

vi.mock('../../../utils/toast', () => ({
  default: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('../DictionaryEntry', () => ({
  default: ({ onClose, entry, selectedDictionary }: any) => (
    <div data-testid="dictionary-entry-modal">
      <span data-testid="dictionary-entry-mode">{entry ? 'edit' : 'add'}</span>
      <span data-testid="dictionary-entry-dict">{selectedDictionary}</span>
      {entry && <span data-testid="dictionary-entry-source">{entry.source}</span>}
      <button onClick={onClose}>close-entry-modal</button>
    </div>
  ),
}));

vi.mock('../MoveDialog', () => ({
  default: ({ entries, currentDictionary, onClose, onSuccess }: any) => (
    <div data-testid="move-dialog">
      <span data-testid="move-dialog-entries">{entries.join(',')}</span>
      <span data-testid="move-dialog-current-dict">{currentDictionary}</span>
      <button
        onClick={() => {
          onClose();
          onSuccess?.();
        }}
      >
        confirm-move
      </button>
      <button onClick={onClose}>close-move-dialog</button>
    </div>
  ),
}));

class MockResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

function getRowCheckbox(sourceText: string): HTMLInputElement {
  const span = screen.getByText(sourceText);
  const checkboxCell = span.parentElement!.previousElementSibling as HTMLElement;
  return within(checkboxCell).getByRole('checkbox') as HTMLInputElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  bulkDeleteEntries.mockResolvedValue({ count: 0, missing: [] });
  history.canUndo = false;
  history.canRedo = false;
  selectedDictionaryRef.current = 'properNouns-Test';
  unreadRef.current = [];
  dictionariesRef.current = {
    'properNouns-Test': {
      你好: { translation: 'Xin chào' },
      再见: { translation: 'Tạm biệt' },
    },
    'properNouns-Other': {
      再见: { translation: 'Bye' },
    },
  };

  global.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });

  binding.isBookOpen = false;
  binding.boundFictionDictionary = null;
  binding.quickAddView = null;
  configDisk = installFakeConfigDisk({
    activeProperNouns: ['properNouns-Test', 'properNouns-Other'],
  });
});

/** The dictionary selector is the kit Select: its options exist only while it is open. */
async function openSelector(): Promise<HTMLElement> {
  const trigger = await screen.findByRole('combobox', { name: 'Dictionary' });
  await waitFor(() => expect(trigger).not.toHaveAttribute('data-disabled'));
  const user = userEvent.setup();
  act(() => trigger.focus());
  await user.keyboard('{ArrowDown}');
  await screen.findByRole('listbox');
  return trigger;
}

describe('DictionaryManager — which dictionaries the selector lists', () => {
  const option = (name: string) => screen.queryByRole('option', { name });

  test('lists what the open book binds, not what config alone says', async () => {
    // A book is open whose binding adds its fiction dictionary; config never listed it.
    binding.isBookOpen = true;
    binding.boundFictionDictionary = 'properNouns-f_Novel';
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await act(async () => {
      await loadAppConfig();
    });
    await openSelector();

    expect(await screen.findByRole('option', { name: 'Novel' })).toBeInTheDocument();
    expect(option('Inactive')).not.toBeInTheDocument();
  });

  test('always lists the selected dictionary, active or not, so the selector matches the table', async () => {
    selectedDictionaryRef.current = 'properNouns-Inactive';
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });

    const trigger = await screen.findByRole('combobox', { name: 'Dictionary' });
    await waitFor(() => expect(trigger).toHaveTextContent('Inactive'));
    await openSelector();
    await waitFor(() => expect(option('Other')).toBeInTheDocument());
    expect(option('Inactive')).toBeInTheDocument();
    expect(option('Novel')).not.toBeInTheDocument();
  });

  test('lists every dictionary while config is still loading', async () => {
    // Held, then released at the end: a load left in flight would be shared by the next test.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const realLoad = configDisk.loadConfiguration.getMockImplementation()!;
    configDisk.loadConfiguration.mockImplementationOnce(async () => {
      await held;
      return realLoad();
    });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });

    await openSelector();
    expect(await screen.findByRole('option', { name: 'Inactive' })).toBeInTheDocument();
    expect(option('Novel')).toBeInTheDocument();

    await act(async () => {
      release();
      await loadAppConfig();
    });
    await waitFor(() => expect(option('Inactive')).not.toBeInTheDocument());
  });

  test('follows a config save and a bind made elsewhere while it stays mounted and shown', async () => {
    const user = userEvent.setup();
    render(<DictionaryManager isActive />, { wrapper: VisibleTabProvider });
    await act(async () => {
      await loadAppConfig();
    });
    await openSelector();
    await waitFor(() => expect(option('Other')).toBeInTheDocument());
    expect(option('Inactive')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    // The Configuration tab activates a dictionary: no remount, no isActive edge.
    await act(async () => {
      await saveAppConfig({
        engine: {
          activeProperNouns: ['properNouns-Test', 'properNouns-Other', 'properNouns-Inactive'],
        },
      });
    });
    await openSelector();
    expect(await screen.findByRole('option', { name: 'Inactive' })).toBeInTheDocument();
    expect(option('Novel')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');

    // The Reader binds the open book to its fiction dictionary.
    act(() => {
      binding.isBookOpen = true;
      binding.boundFictionDictionary = 'properNouns-f_Novel';
      notifyContextChange();
    });
    await openSelector();
    expect(await screen.findByRole('option', { name: 'Novel' })).toBeInTheDocument();
  });
});

describe('DictionaryManager + EnhancedVirtualizedDictionaryTable — composition', () => {
  test('an unread dictionary is labelled in the selector and says why its table is empty', async () => {
    unreadRef.current = ['properNouns-Test'];
    delete dictionariesRef.current['properNouns-Test'];
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await openSelector();

    expect(await screen.findByRole('option', { name: "Test — couldn't read" })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't read properNouns-Test.json");

    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: /Reload/ }));
    expect(loadDictionary).toHaveBeenCalledWith('properNouns-Test');
  });

  test('an unread dictionary with a refused name says to rename it, and offers no Reload', async () => {
    // Rust lists it, so it is a type like any other; one that is not listed loses the selection.
    const types = dictionaryTypes as Record<string, { label: string }>;
    types['properNouns copy'] = { label: 'properNouns copy' };
    try {
      selectedDictionaryRef.current = 'properNouns copy';
      unreadRef.current = ['properNouns copy'];
      render(<DictionaryManager />, { wrapper: VisibleTabProvider });

      const notice = await screen.findByRole('alert');
      expect(notice).toHaveTextContent('Rename properNouns copy.json in Finder');
      expect(within(notice).queryByRole('button', { name: /Reload/ })).not.toBeInTheDocument();
    } finally {
      delete types['properNouns copy'];
    }
  });

  test('switching dictionaries reads nothing from disk: memory is the source of truth', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    selectedDictionaryRef.current = 'properNouns-Other';
    await act(async () => {
      notifyContextChange();
    });

    await screen.findByText('Bye');
    expect(loadDictionary).not.toHaveBeenCalled();
  });

  test('import goes through the store, which re-reads every dictionary, not only the selected one', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Import/ }));
    });

    expect(importDictionaries).toHaveBeenCalledOnce();
    expect(loadDictionary).not.toHaveBeenCalled();
    expect(screen.queryByText(/Import failed/)).not.toBeInTheDocument();
  });

  test('a failed import shows the error', async () => {
    importDictionaries.mockResolvedValueOnce({ status: 'failed', error: 'No file selected' });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Import/ }));
    });

    expect(await screen.findByText(/Import failed: No file selected/)).toBeInTheDocument();
  });

  test('an import that left files out names them in the banner, with no success toast', async () => {
    const toast = (await import('../../../utils/toast')).default;
    const message = 'Imported 5 dictionaries, 1 errors: a.json: invalid JSON format';
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    importDictionaries.mockResolvedValueOnce({ status: 'imported', message, incomplete: true });
    fireEvent.click(screen.getByRole('button', { name: /Import/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));

    importDictionaries.mockResolvedValueOnce({
      status: 'reload-failed',
      message,
      incomplete: true,
    });
    fireEvent.click(screen.getByRole('button', { name: /Import/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Use Reload'));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(toast.success).not.toHaveBeenCalled();
  });

  test('files imported but not reloaded tell the user to reload', async () => {
    importDictionaries.mockResolvedValueOnce({ status: 'reload-failed', message: 'Imported' });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Import/ }));
    });

    expect(
      await screen.findByText(/Imported, but the dictionaries could not be reloaded/)
    ).toBeInTheDocument();
  });

  test('selecting a row lifts SelectionState to DictionaryManager, which renders bulk buttons', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    expect(screen.queryByRole('button', { name: /Delete \(/ })).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(getRowCheckbox('你好'));
    });

    expect(screen.getByRole('button', { name: 'Delete (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Move \(1\)/ })).toBeInTheDocument();
  });

  test('bulk-delete confirm flow calls bulkDeleteEntries and resets selection', async () => {
    bulkDeleteEntries.mockResolvedValue({ count: 1, missing: [] });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(getRowCheckbox('你好'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delete (1)' }));
    expect(screen.getByRole('button', { name: /Yes, Delete 1/ })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Yes, Delete 1/ }));
    });

    expect(bulkDeleteEntries).toHaveBeenCalledWith([
      { dictionaryId: 'properNouns-Test', key: '你好' },
    ]);
    expect(screen.queryByRole('button', { name: /Delete \(/ })).not.toBeInTheDocument();
  });

  test('bulk-move dialog opens with the lifted selection, and resets selection on success', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(getRowCheckbox('你好'));
    });
    fireEvent.click(screen.getByRole('button', { name: /Move \(1\)/ }));

    expect(screen.getByTestId('move-dialog-entries')).toHaveTextContent('你好');
    expect(screen.getByTestId('move-dialog-current-dict')).toHaveTextContent('properNouns-Test');

    fireEvent.click(screen.getByText('confirm-move'));

    expect(screen.queryByTestId('move-dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete \(/ })).not.toBeInTheDocument();
  });

  test('context menu -> Edit Entry opens the modal with the right entry', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.contextMenu(screen.getByText('你好'));
    fireEvent.click(screen.getByText('Edit Entry'));

    expect(screen.getByTestId('dictionary-entry-mode')).toHaveTextContent('edit');
    expect(screen.getByTestId('dictionary-entry-source')).toHaveTextContent('你好');

    fireEvent.click(screen.getByText('close-entry-modal'));
    expect(screen.queryByTestId('dictionary-entry-modal')).not.toBeInTheDocument();
  });

  test('context menu -> Move to... opens MoveDialog with a single-element entries array', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.contextMenu(screen.getByText('你好'));
    fireEvent.click(screen.getByText('Move to...'));

    expect(screen.getByTestId('move-dialog-entries')).toHaveTextContent('你好');
    expect(screen.getByTestId('move-dialog-current-dict')).toHaveTextContent('properNouns-Test');

    fireEvent.click(screen.getByText('close-move-dialog'));
    expect(screen.queryByTestId('move-dialog')).not.toBeInTheDocument();
  });

  test('context menu -> Delete Entry needs a second click to confirm', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.contextMenu(screen.getByText('你好'));
    await act(async () => {
      fireEvent.click(screen.getByText('Delete Entry'));
    });
    expect(bulkDeleteEntries).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByText('Click again to delete'));
    });
    expect(bulkDeleteEntries).toHaveBeenCalledWith([
      { dictionaryId: 'properNouns-Test', key: '你好' },
    ]);
  });

  test('inline translation edit patches the translation', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByText('Xin chào'));
    const input = screen.getByDisplayValue('Xin chào');
    fireEvent.change(input, { target: { value: 'Xin chào mới' } });

    await act(async () => {
      fireEvent.blur(input);
    });

    expect(patchEntry).toHaveBeenCalledWith('properNouns-Test', '你好', {
      translation: 'Xin chào mới',
    });
  });

  test('add-entry button opens DictionaryEntry in add mode (no entry prop)', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: 'Add Entry' }));

    expect(screen.getByTestId('dictionary-entry-mode')).toHaveTextContent('add');
    expect(screen.queryByTestId('dictionary-entry-source')).not.toBeInTheDocument();
  });

  test('switching dictionaries resets selection and closes the context menu (5-way reset effect)', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    await act(async () => {
      fireEvent.click(getRowCheckbox('你好'));
    });
    fireEvent.contextMenu(screen.getByText('再见'));
    expect(await screen.findByText('Edit Entry')).toBeInTheDocument();
    // The open kit menu hides the page behind it from the accessibility tree.
    expect(screen.getByRole('button', { name: /Delete \(1\)/, hidden: true })).toBeInTheDocument();

    selectedDictionaryRef.current = 'properNouns-Other';
    await act(async () => {
      notifyContextChange();
    });

    await screen.findByText('Bye');
    expect(screen.queryByText('Edit Entry')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete \(/ })).not.toBeInTheDocument();
  });
});

describe('Find Duplicates is gone, and bulk Move', () => {
  // The duplicate view was replaced by the cross-dictionary workspace's Worklist (#66).
  test('the Dictionary tab has no Find Duplicates button', async () => {
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    expect(screen.queryByRole('button', { name: /find duplicates/i })).toBeNull();
  });

  test('a selection in a lookup table offers Delete but not Move', async () => {
    const types = dictionaryTypes as Record<string, { label: string }>;
    types.characters = { label: 'Characters' };
    dictionariesRef.current.characters = { 你: { translation: 'bạn' } };
    selectedDictionaryRef.current = 'characters';
    try {
      render(<DictionaryManager />, { wrapper: VisibleTabProvider });
      await screen.findByText('bạn');
      await act(async () => {
        fireEvent.click(getRowCheckbox('你'));
      });

      expect(screen.getByRole('button', { name: 'Delete (1)' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Move \(/ })).not.toBeInTheDocument();
    } finally {
      delete types.characters;
    }
  });
});

describe('Show in Finder', () => {
  const stubOpenFolder = (openDictionaryFolder: () => Promise<unknown>): void => {
    global.window.electronAPI = {
      openDictionaryFolder,
    } as unknown as typeof window.electronAPI;
  };

  test('a failed open shows the error banner, as export and import do', async () => {
    stubOpenFolder(async () => ({ success: false, error: 'Failed to open dictionary folder' }));
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Show in Finder/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Open folder failed: Failed to open dictionary folder'
    );
  });

  test('a rejected call shows the error banner too', async () => {
    stubOpenFolder(async () => {
      throw new Error('ipc down');
    });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Show in Finder/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Open folder error: ipc down');
  });

  test('a successful open shows nothing — the folder opening is the feedback', async () => {
    const open = vi.fn(async () => ({ success: true }));
    stubOpenFolder(open);
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Show in Finder/ }));

    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Undo, redo and export failures', () => {
  test('a failed undo shows the error banner', async () => {
    history.canUndo = true;
    undo.mockRejectedValueOnce(new Error('history gone'));
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByTitle('Undo last change'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to undo last change. Please try again.'
    );
  });

  test('a failed redo shows the error banner', async () => {
    history.canRedo = true;
    redo.mockRejectedValueOnce(new Error('history gone'));
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByTitle('Redo last change'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to redo change. Please try again.'
    );
  });

  const stubExport = (exportDictionaries: () => Promise<unknown>): void => {
    global.window.electronAPI = {
      exportDictionaries,
    } as unknown as typeof window.electronAPI;
  };

  test('an export that reports failure shows the error banner', async () => {
    stubExport(async () => ({ success: false, error: 'Disk full' }));
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Export All/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed: Disk full');
  });

  test('an export that left files out names them in the banner, with no success toast', async () => {
    const toast = (await import('../../../utils/toast')).default;
    const message = "Exported 139 dictionaries. Left out: phrases.json (it couldn't be read).";
    stubExport(async () => ({ success: true, message, error: 'phrases.json' }));
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Export All/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(toast.success).not.toHaveBeenCalled();
  });

  test('a whole export runs between two saves and shows a toast', async () => {
    const toast = (await import('../../../utils/toast')).default;
    const turns: boolean[] = [];
    stubExport(async () => {
      turns.push(turn.open);
      return { success: true, message: 'Exported 140 dictionaries successfully' };
    });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Export All/ }));

    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Exported 140 dictionaries successfully')
    );
    expect(turns).toEqual([true]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a rejected export shows the error banner too', async () => {
    stubExport(async () => {
      throw new Error('ipc down');
    });
    render(<DictionaryManager />, { wrapper: VisibleTabProvider });
    await screen.findByText('Xin chào');

    fireEvent.click(screen.getByRole('button', { name: /Export All/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Export error: ipc down');
  });
});

/** The Dictionary tab is the one showing, so its hotkeys answer. */
function onDictionaryTab({ children }: { children: React.ReactNode }) {
  return <VisibleTabProvider initialTab="dictionary">{children}</VisibleTabProvider>;
}

async function press(key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(window, { key, ...init });
  });
}

describe('the cross-dictionary workspace', () => {
  const familyButton = (name: string) =>
    within(screen.getByRole('group', { name: 'Move family' })).getByRole('button', { name });

  const card = () => screen.getByRole('article');

  async function openWorkspace(): Promise<void> {
    render(<DictionaryManager />, { wrapper: onDictionaryTab });
    await screen.findByText('Xin chào');
    await press('7', { metaKey: true });
    await screen.findByRole('group', { name: 'Move family' });
  }

  beforeEach(() => {
    dictionariesRef.current = {
      'properNouns-Test': {
        你好: { translation: 'Xin chào' },
        再见: { translation: 'Tạm biệt' },
      },
      'properNouns-Other': {
        你好: { translation: 'Hello' },
        再见: { translation: 'Bye' },
      },
      patterns: { X的Y: { translation: 'Y của X' } },
      'patterns-_Theme': { X的Y: { translation: 'Y cua X' } },
    };
  });

  test('Cmd-7 opens it on the Worklist, Names & phrases first, in place of the table', async () => {
    await openWorkspace();

    expect(familyButton('Names & phrases')).toHaveAttribute('aria-pressed', 'true');
    expect(card()).toHaveAccessibleName('Duplicate group 你好');
    expect(within(card()).getByText('Hello')).toBeInTheDocument();
    expect(within(card()).getByText('Xin chào')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Differs \(2\)/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.queryByRole('checkbox', { name: /Select/ })).not.toBeInTheDocument();
  });

  test('Cmd+] and Cmd+[ switch the move family', async () => {
    await openWorkspace();

    await press(']', { metaKey: true });
    expect(familyButton('Patterns')).toHaveAttribute('aria-pressed', 'true');
    expect(card()).toHaveAccessibleName('Duplicate group X的Y');

    await press('[', { metaKey: true });
    expect(familyButton('Names & phrases')).toHaveAttribute('aria-pressed', 'true');
    expect(card()).toHaveAccessibleName('Duplicate group 你好');
  });

  test('Enter consolidates the card through the store, one commit for every ticked copy', async () => {
    await openWorkspace();
    commitEdit.mockClear();

    await press('Enter');

    await waitFor(() => expect(commitEdit).toHaveBeenCalledTimes(1));
    const edit = (await commitEdit.mock.results[0].value).edit as {
      changes: { dictionaryId: string; key: string; after: unknown }[];
      outcome: { kind: string; count: number };
    };
    expect(edit.outcome).toMatchObject({ kind: 'gathered', count: 2 });
    expect(edit.changes.every((change) => change.key === '你好')).toBe(true);
    expect(edit.changes.filter((change) => change.after === undefined)).toHaveLength(1);
  });

  test('Enter in the survivor translation box consolidates, once', async () => {
    await openWorkspace();
    commitEdit.mockClear();

    await act(async () => {
      fireEvent.keyDown(within(card()).getByLabelText('Survivor translation'), { key: 'Enter' });
    });

    await waitFor(() => expect(commitEdit).toHaveBeenCalledTimes(1));
  });

  test('Enter on a focused button is the button’s, not a consolidation', async () => {
    await openWorkspace();
    commitEdit.mockClear();

    within(card()).getByRole('button', { name: /Skip/ }).focus();
    await press('Enter');

    expect(commitEdit).not.toHaveBeenCalled();
  });

  test('a consolidation whose commit throws says so in one toast', async () => {
    const toast = (await import('../../../utils/toast')).default;
    await openWorkspace();
    vi.mocked(toast.error).mockClear();
    commitEdit.mockRejectedValueOnce(new Error('disk gone'));

    await press('Enter');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Could not consolidate: disk gone')
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  test('J and K move the card through the queue, S skips', async () => {
    await openWorkspace();

    await press('j');
    expect(card()).toHaveAccessibleName('Duplicate group 再见');
    await press('k');
    expect(card()).toHaveAccessibleName('Duplicate group 你好');
    await press('s');
    expect(card()).toHaveAccessibleName('Duplicate group 再见');
    expect(screen.getByRole('option', { name: /你好/ })).toHaveTextContent('skipped');
  });

  test('a Cmd digit leaves it for that dictionary', async () => {
    await openWorkspace();

    await press('2', { metaKey: true });

    expect(setSelectedDictionary).toHaveBeenCalledWith('phrases');
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Move family' })).not.toBeInTheDocument()
    );
  });

  test('a Cmd digit naming the dictionary already selected leaves it too', async () => {
    binding.quickAddView = {
      activeProperNouns: ['properNouns-Test'],
      defaultQuickAddDictionary: 'properNouns-Test',
    };
    await openWorkspace();

    await press('5', { metaKey: true });

    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Move family' })).not.toBeInTheDocument()
    );
    expect(setSelectedDictionary).toHaveBeenCalledWith('properNouns-Test');
    expect(await screen.findByText('Xin chào')).toBeInTheDocument();
  });

  test('a type stored but not read in its dictionary still shows on the card, muted', async () => {
    dictionariesRef.current = {
      'properNouns-Test': { 你好: { translation: 'Xin chào' } },
      phrases: {
        你好: { translation: 'Xin chào', allowAsPatternVariable: false, semanticType: 'location' },
      } as unknown as Record<string, { translation: string }>,
    };
    await openWorkspace();

    expect(card()).toHaveAccessibleName('Duplicate group 你好');
    expect(within(card()).getByText('LOC')).toHaveAttribute(
      'title',
      'Saved, but not read in this dictionary'
    );
  });

  test('choosing a dictionary in the selector leaves it too', async () => {
    await openWorkspace();

    const user = userEvent.setup();
    const trigger = screen.getByRole('combobox', { name: 'Dictionary' });
    // Not `openSelector()`: the Worklist has a listbox of its own, so its `findByRole('listbox')`
    // finds two. Not a click: after a Select earlier in this file opened by keyboard, a click no
    // longer opens one here.
    act(() => trigger.focus());
    await user.keyboard(' ');
    await user.click(await screen.findByRole('option', { name: 'Other' }));

    expect(setSelectedDictionary).toHaveBeenCalledWith('properNouns-Other');
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Move family' })).not.toBeInTheDocument()
    );
  });

  // Only a choice leaves: the selection also changes when an import or a reload drops the
  // selected dictionary, and the workspace stays open through that.
  test('the selected dictionary vanishing keeps it open, and selects the first that exists', async () => {
    await openWorkspace();

    selectedDictionaryRef.current = 'properNouns-Gone';
    await act(async () => {
      notifyContextChange();
    });

    await waitFor(() => expect(setSelectedDictionary).toHaveBeenCalledWith('properNouns-Test'));
    expect(screen.getByRole('group', { name: 'Move family' })).toBeInTheDocument();
  });

  describe('the Basket', () => {
    const modeButton = (name: string) =>
      within(screen.getByRole('group', { name: 'Workspace mode' })).getByRole('button', { name });
    const basketPane = () => screen.getByRole('complementary', { name: 'Basket' });

    async function openBasket(): Promise<void> {
      await openWorkspace();
      await press('Tab');
      await screen.findByRole('searchbox', { name: 'Search every dictionary' });
    }

    const resultGroups = () =>
      screen
        .queryAllByRole('button', { name: /^Add every copy of / })
        .map((button) => button.getAttribute('aria-label')?.replace('Add every copy of ', ''));

    /** Types `text` and waits out the 150 ms debounce until the results are `expected`. */
    async function search(text: string, expected: string[]): Promise<void> {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search every dictionary' }), {
        target: { value: text },
      });
      await waitFor(() => expect(resultGroups()).toEqual(expected));
    }

    test('Tab switches the Worklist and the Basket', async () => {
      await openWorkspace();
      expect(modeButton('Worklist')).toHaveAttribute('aria-pressed', 'true');

      await press('Tab');
      expect(modeButton('Basket')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('article')).not.toBeInTheDocument();

      await press('Tab');
      expect(modeButton('Worklist')).toHaveAttribute('aria-pressed', 'true');
      expect(card()).toHaveAccessibleName('Duplicate group 你好');
    });

    test('Tab on a focused button is the button’s', async () => {
      await openWorkspace();
      const button = modeButton('Worklist');
      button.focus();
      await act(async () => {
        fireEvent.keyDown(button, { key: 'Tab' });
      });
      expect(modeButton('Worklist')).toHaveAttribute('aria-pressed', 'true');
    });

    test('searches every dictionary live; A adds the group, Shift+A the first copy', async () => {
      await openBasket();
      // An empty query lists everything.
      expect(resultGroups()).toEqual(['你好', '再见']);
      await search('tạm', ['再见']);
      expect(screen.getByText('×2 dictionaries')).toBeInTheDocument();

      await press('a');
      expect(within(basketPane()).getAllByText('再见')).toHaveLength(2);
      expect(familyButton('Names & phrases · 2')).toBeInTheDocument();

      await search('xin', ['你好']);
      await press('A', { shiftKey: true });
      expect(within(basketPane()).getAllByText('你好')).toHaveLength(1);
      expect(familyButton('Names & phrases · 3')).toBeInTheDocument();
    });

    test('a copy is added and removed by click', async () => {
      await openBasket();
      await search('hello', ['你好']);
      const add = screen.getByRole('button', { name: 'Add 你好 from Other' });
      fireEvent.click(add);
      expect(within(basketPane()).getByText('Hello')).toBeInTheDocument();

      fireEvent.click(within(basketPane()).getByRole('button', { name: /^Remove 你好/ }));
      expect(within(basketPane()).queryByText('Hello')).not.toBeInTheDocument();
    });

    test('the Enter that commits input-method text leaves the target picker open', async () => {
      await openBasket();
      await press('t');
      const field = within(basketPane()).getByRole('combobox');
      fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
      expect(within(basketPane()).getByRole('listbox')).toBeInTheDocument();
    });

    test('the tab’s search ref (Cmd+L) is the Basket’s search box', async () => {
      // Cast to the prop's type, as `TabbedInterface` casts its own `dictionarySearchRef`.
      const searchRef = React.createRef<HTMLInputElement>() as React.RefObject<HTMLInputElement>;
      render(<DictionaryManager searchRef={searchRef} />, { wrapper: onDictionaryTab });
      await screen.findByText('Xin chào');
      await press('7', { metaKey: true });
      await press('Tab');
      expect(searchRef.current).toBe(
        await screen.findByRole('searchbox', { name: 'Search every dictionary' })
      );
    });

    test('↓ in the search moves into the results at once, where J/K and A work', async () => {
      await openBasket();
      const box = screen.getByRole('searchbox', { name: 'Search every dictionary' });
      box.focus();

      fireEvent.change(box, { target: { value: 'b' } });
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      expect(box).not.toHaveFocus();
      // The query applied with no wait for the debounce: only 再见 (Bye) holds a "b".
      expect(resultGroups()).toEqual(['再见']);
      await press('a');
      expect(within(basketPane()).getAllByText('再见')).toHaveLength(2);
    });

    test('adding a copy leaves the results where they were scrolled', async () => {
      dictionariesRef.current['properNouns-Test']['谢谢'] = { translation: 'Cảm ơn' };
      await openBasket();
      await press('t');
      fireEvent.click(
        within(within(basketPane()).getByRole('listbox'))
          .getAllByRole('option')
          .find((row) => row.getAttribute('data-dictionary-id') === 'properNouns-Other')!
      );
      // Not in target is on: the results are filtered on every publish.
      expect(resultGroups()).toEqual(['谢谢']);
      const scroller = within(screen.getByRole('table', { name: 'Search results' })).getByRole(
        'rowgroup'
      );
      scroller.scrollTop = 200;

      fireEvent.click(screen.getByRole('button', { name: 'Add 谢谢 from Test' }));

      expect(within(basketPane()).getByText('谢谢')).toBeInTheDocument();
      expect(scroller.scrollTop).toBe(200);
    });

    test('J brings the cursor group back into view when it sits above the scroll', async () => {
      await openBasket();
      expect(resultGroups()).toEqual(['你好', '再见']);
      const scroller = within(screen.getByRole('table', { name: 'Search results' })).getByRole(
        'rowgroup'
      );
      scroller.scrollTop = 200;

      await press('j');

      // 再见's head is row 3 (你好's head and its two copies come first).
      expect(scroller.scrollTop).toBe(3 * 40);
    });

    test('T opens the target picker, Enter accepts the open conflict, Cmd+Enter gathers', async () => {
      const toast = (await import('../../../utils/toast')).default;
      await openBasket();
      await search('xin', ['你好']);
      fireEvent.click(screen.getByRole('button', { name: 'Add 你好 from Test' }));

      await press('t');
      const picker = within(basketPane()).getByRole('listbox');
      // Picking closes the list, so the key hint promises no second Enter.
      expect(within(basketPane()).getByText(/Enter picks$/)).toBeInTheDocument();
      fireEvent.click(
        within(picker)
          .getAllByRole('option')
          .find((row) => row.getAttribute('data-dictionary-id') === 'properNouns-Other')!
      );
      expect(within(basketPane()).queryByRole('listbox')).not.toBeInTheDocument();

      // Other holds 你好 already: a conflict, open, and Gather unavailable until it is decided.
      expect(screen.getByRole('article', { name: 'Conflict 你好' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Gather/ })).toBeDisabled();
      // Picking the target turned Not in target on: the results hide what Other holds.
      expect(screen.queryByRole('button', { name: 'Add every copy of 你好' })).toBeNull();

      (document.activeElement as HTMLElement | null)?.blur();
      await press('Enter');
      expect(screen.queryByRole('article', { name: 'Conflict 你好' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^Gather/ })).toBeEnabled();

      commitEdit.mockClear();
      await press('Enter', { metaKey: true });
      expect(commitEdit).toHaveBeenCalledTimes(1);
      // The target's own entry was kept: the incoming copy is deleted, nothing is written.
      const edit = await commitEdit.mock.results[0].value;
      expect(edit.edit.changes).toEqual([
        {
          dictionaryId: 'properNouns-Test',
          key: '你好',
          before: { translation: 'Xin chào' },
          after: undefined,
        },
      ]);
      expect(toast.success).toHaveBeenCalledWith('Gathered 1 copy into Other');
    });

    describe('Cmd+Enter in a field', () => {
      const searchBox = () => screen.getByRole('searchbox', { name: 'Search every dictionary' });

      async function pickOther(): Promise<void> {
        await press('t');
        fireEvent.click(
          within(within(basketPane()).getByRole('listbox'))
            .getAllByRole('option')
            .find((row) => row.getAttribute('data-dictionary-id') === 'properNouns-Other')!
        );
        commitEdit.mockClear();
      }

      async function enterIn(field: HTMLElement, init: KeyboardEventInit = {}): Promise<void> {
        await act(async () => {
          fireEvent.keyDown(field, { key: 'Enter', ...init });
        });
      }

      test('gathers from the search box, where Enter alone and input-method text do not', async () => {
        dictionariesRef.current['properNouns-Test']['谢谢'] = { translation: 'Cảm ơn' };
        await openBasket();
        fireEvent.click(screen.getByRole('button', { name: 'Add 谢谢 from Test' }));
        await pickOther();

        await enterIn(searchBox());
        await enterIn(searchBox(), { metaKey: true, keyCode: 229 });
        expect(commitEdit).not.toHaveBeenCalled();

        await enterIn(searchBox(), { metaKey: true });
        expect(commitEdit).toHaveBeenCalledTimes(1);
      });

      test('waits for an open conflict, and gathers once from its card', async () => {
        await openBasket();
        fireEvent.click(screen.getByRole('button', { name: 'Add 你好 from Test' }));
        await pickOther();
        const translation = () => screen.getByRole('textbox', { name: 'Survivor translation' });

        await enterIn(searchBox(), { metaKey: true });
        expect(commitEdit).not.toHaveBeenCalled();

        await enterIn(translation());
        fireEvent.click(within(basketPane()).getByRole('button', { name: /^你好/ }));
        await enterIn(translation(), { metaKey: true });
        expect(commitEdit).toHaveBeenCalledTimes(1);
      });

      test('in the target picker picks, and does not gather', async () => {
        dictionariesRef.current['properNouns-Test']['谢谢'] = { translation: 'Cảm ơn' };
        await openBasket();
        fireEvent.click(screen.getByRole('button', { name: 'Add 谢谢 from Test' }));
        await pickOther();
        await press('t');

        await enterIn(within(basketPane()).getByRole('combobox'), { metaKey: true });
        expect(commitEdit).not.toHaveBeenCalled();
      });
    });
  });

  test('Exit Workspace returns to the table, and Add Entry with it', async () => {
    await openWorkspace();
    expect(screen.getByRole('button', { name: 'Add Entry' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Exit Workspace/ }));

    expect(await screen.findByText('Xin chào')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Entry' })).toBeEnabled();
  });
});

// Which dictionary each digit means is `DictionaryTabNavigation.test.ts`'s. These two check
// that the Dictionary tab applies an answer: a selection, and a refusal as a toast.
describe('Cmd-5 and Cmd-6 on the Dictionary tab', () => {
  test('Cmd-6 toasts and does not switch when its patterns dictionary is not loaded', async () => {
    const toast = (await import('../../../utils/toast')).default;
    binding.quickAddView = {
      activeProperNouns: ['properNouns-f_Novel'],
      defaultQuickAddDictionary: 'properNouns-f_Novel',
    };
    render(<DictionaryManager />, { wrapper: onDictionaryTab });
    await screen.findByText('Xin chào');

    await press('6', { metaKey: true });

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The structural pattern dictionary patterns-f_Novel is missing'
      )
    );
    expect(setSelectedDictionary).not.toHaveBeenCalled();
  });

  test('Cmd-5 switches to the default when it is active', async () => {
    binding.quickAddView = {
      activeProperNouns: ['properNouns', 'properNouns-_Theme'],
      defaultQuickAddDictionary: 'properNouns-_Theme',
    };
    render(<DictionaryManager />, { wrapper: onDictionaryTab });
    await screen.findByText('Xin chào');

    await press('5', { metaKey: true });

    await waitFor(() => expect(setSelectedDictionary).toHaveBeenCalledWith('properNouns-_Theme'));
  });
});
