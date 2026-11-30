import React from 'react';
import { describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ImpactLine from '../ImpactLine';
import type { CommitImpact } from '../CrossDictionaryWorkspace';

const book = (title: string, entries: number) => ({ fingerprint: title, title, entries });
const impact = (patch: Partial<CommitImpact>): CommitImpact => ({
  losing: [],
  gaining: [],
  lostEntries: 0,
  gainedEntries: 0,
  line: null,
  fictionTarget: false,
  keep: null,
  ...patch,
});

describe('ImpactLine', () => {
  test('renders nothing when no book changes', () => {
    const { container } = render(
      <ImpactLine impact={impact({})} targetId="properNouns-_Topic" onKeepChange={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  test('a loss stands out, lists each book, and offers the tick that keeps them', () => {
    const onKeepChange = vi.fn();
    render(
      <ImpactLine
        impact={impact({
          losing: [book('Open', 2), book('Fresh', 1)],
          gaining: [book('Other', 2)],
          lostEntries: 2,
          gainedEntries: 2,
          line: '2 books lose 2 entries · 1 gains 2',
          // Fresh read the entries only in a root dictionary, so the tick does not cover it.
          keep: {
            dictionaryId: 'properNouns-_Topic',
            on: true,
            fingerprints: ['open'],
            otherEntries: 230,
          },
        })}
        targetId="properNouns-_Topic"
        onKeepChange={onKeepChange}
      />
    );
    const summary = screen.getByText('2 books lose 2 entries · 1 gains 2');
    expect(summary.className).toMatch(/impactLoses/);
    expect(screen.getByText('loses 2 entries')).toBeInTheDocument();
    expect(screen.getByText('gains 2 entries')).toBeInTheDocument();
    expect(screen.getByText(/\+ 230 other entries/)).toBeInTheDocument();
    expect(screen.getByText(/Keep them: 1 book read/)).toBeInTheDocument();

    const tick = screen.getByRole('checkbox');
    expect(tick).toBeChecked();
    fireEvent.click(tick);
    expect(onKeepChange).toHaveBeenCalledWith(false);
  });

  test('a gain alone does not stand out; a fiction target says its books lose the entries', () => {
    const { rerender } = render(
      <ImpactLine
        impact={impact({ gaining: [book('A', 1)], gainedEntries: 1, line: '1 book gains 1 entry' })}
        targetId="properNouns-_Topic"
        onKeepChange={vi.fn()}
      />
    );
    expect(screen.getByText('1 book gains 1 entry').className).not.toMatch(/impactLoses/);

    rerender(
      <ImpactLine
        impact={impact({
          losing: [book('A', 1)],
          lostEntries: 1,
          line: '1 book loses 1 entry',
          fictionTarget: true,
        })}
        targetId="properNouns-f_A"
        onKeepChange={vi.fn()}
      />
    );
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(
      screen.getByText(/one novel's dictionary: those books lose the entries/)
    ).toBeInTheDocument();
  });
});
