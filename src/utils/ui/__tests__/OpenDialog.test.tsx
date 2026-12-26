import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Dialog, DialogPopup, Drawer, DrawerPopup } from '@lhak/style/react';
import React from 'react';
import ModalErrorBoundary from '../../../components/ModalErrorBoundary';
import BindingDialog from '../../../components/reader/BindingDialog';
import CommandPalette from '../../../components/reader/CommandPalette';
import { isDialogOpen } from '../OpenDialog';

vi.mock(import('../../logger'), () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } as never,
}));

describe('isDialogOpen', () => {
  it('is false on a page with no dialog', () => {
    render(<button>Page</button>);
    expect(isDialogOpen()).toBe(false);
  });

  it('sees a kit dialog, and not once it is closed', () => {
    const at = (open: boolean) => (
      <Dialog open={open}>
        <DialogPopup title="Backups">Body</DialogPopup>
      </Dialog>
    );
    const { unmount } = render(at(true));
    expect(screen.getByText('Body')).toBeTruthy();
    expect(isDialogOpen()).toBe(true);
    unmount();
    render(at(false));
    expect(isDialogOpen()).toBe(false);
  });

  it('does not count a non-modal drawer: the book stays usable beside the chapter list', () => {
    render(
      <Drawer open modal={false}>
        <DrawerPopup title="Chapters">Body</DrawerPopup>
      </Drawer>
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(isDialogOpen()).toBe(false);
  });

  it('does not count a dialog left open on a hidden tab', () => {
    const at = (visibility: 'visible' | 'hidden') => (
      <div style={{ visibility }}>
        <div role="dialog" aria-modal="true" />
      </div>
    );
    const { rerender } = render(at('hidden'));
    expect(isDialogOpen()).toBe(false);
    rerender(at('visible'));
    expect(isDialogOpen()).toBe(true);
  });

  it('sees the binding dialog', () => {
    render(
      <BindingDialog
        bookTitle="Book"
        fileName="book.txt"
        fictionDictionaries={[]}
        suggestion={{ dictionaryId: null, exists: false }}
        currentBinding={null}
        missingDictionary={null}
        isApplying={false}
        error={null}
        chapterOverride={{ candidates: [], activePattern: null, isOverridden: false, set: vi.fn() }}
        onBind={vi.fn()}
        onCreateAndBind={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(isDialogOpen()).toBe(true);
  });

  it('sees the command palette', () => {
    render(<CommandPalette commands={[]} onClose={vi.fn()} />);
    expect(isDialogOpen()).toBe(true);
  });

  it('sees the card shown when a dialog fails to load', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = (): React.ReactNode => {
      throw new Error('boom');
    };
    render(
      <ModalErrorBoundary onClose={vi.fn()}>
        <Broken />
      </ModalErrorBoundary>
    );
    expect(isDialogOpen()).toBe(true);
  });
});
