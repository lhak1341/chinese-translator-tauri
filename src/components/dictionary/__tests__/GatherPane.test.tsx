/**
 * The Gather pane's layout pins: each section's list scrolls inside its six-row cap rather than
 * drawing over the sections below, and the "Already in target" fold says when it holds nothing.
 * The workspace is a stub: the pane only renders the view it is handed.
 */

import { describe, test, expect, vi, beforeAll } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import React from 'react';
import GatherPane from '../GatherPane';
import { ITEM_HEIGHT } from '../TableBuildingBlocks';
import type { CommitImpact } from '../CommitPoint';
import type {
  BasketEntry,
  CrossDictionaryWorkspace,
  GatherView,
} from '../CrossDictionaryWorkspace';

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
});

const workspace = {
  removeFromBasket: vi.fn(),
  openConflict: vi.fn(),
  acceptConflict: vi.fn(),
  setGatherKeepReading: vi.fn(),
} as unknown as CrossDictionaryWorkspace;

function entry(key: string): BasketEntry {
  return {
    ref: { dictionaryId: 'properNouns-_Theme', key },
    fields: {
      translation: key,
      allowAsPatternVariable: false,
      semanticType: '',
      allowedVariableTypes: {},
    },
  } as unknown as BasketEntry;
}

function view(overrides: Partial<GatherView>): GatherView {
  return {
    targetId: 'properNouns',
    pending: false,
    conflicts: [],
    merged: 0,
    open: 0,
    incoming: [],
    inTarget: [],
    card: null,
    problem: null,
    impact: { line: null } as unknown as CommitImpact,
    canGather: false,
    gathering: false,
    ...overrides,
  };
}

describe('GatherPane', () => {
  test('a section longer than six rows scrolls inside its cap', () => {
    const incoming = Array.from({ length: 9 }, (_, i) => entry('源' + i));
    render(
      <GatherPane
        workspace={workspace}
        gloss={() => ''}
        gather={view({ incoming })}
        onGather={vi.fn()}
      />
    );

    const table = screen.getByRole('table', { name: 'Incoming' });
    expect(table).toHaveStyle({ height: `${6 * ITEM_HEIGHT}px` });
    expect(within(table).getByRole('rowgroup').style.overflowY).toBe('auto');
  });

  test('Already in target shows its count bare, and says so when it holds nothing', () => {
    render(
      <GatherPane workspace={workspace} gloss={() => ''} gather={view({})} onGather={vi.fn()} />
    );

    const fold = screen.getByRole('button', { name: /Already in target/ });
    expect(fold).toHaveTextContent('Already in target 0matching the search');
    expect(fold).not.toHaveTextContent('(');
    expect(screen.queryByText('The target holds none of the sources found.')).toBeNull();

    fireEvent.click(fold);
    expect(screen.getByText('The target holds none of the sources found.')).toBeInTheDocument();
  });
});
