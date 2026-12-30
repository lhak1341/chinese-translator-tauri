/**
 * The app's error boundary sits above every tab, so its fallback means "a tab failed to display
 * and took every tab with it", never "the engine failed": that is `EngineIndexBanner`'s to say.
 */
import type React from 'react';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

vi.mock(import('../components/TabbedInterface'), () => ({
  default: (() => {
    throw new Error('tab render failed');
  }) as never,
}));
const { passThrough } = vi.hoisted(() => ({
  passThrough: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock(import('../components/dictionary/DictionaryContext'), () => ({
  DictionaryProvider: passThrough as never,
}));
vi.mock(import('../components/BookBindingContext'), () => ({
  BookBindingProvider: passThrough as never,
}));
vi.mock(import('../hooks/useEngineIndex'), () => ({ useEngineIndex: () => {} }));
vi.mock(import('../hooks/useBackupSchedule'), () => ({ useBackupSchedule: () => {} }));
vi.mock(import('../utils/appearanceConfig'), () => ({
  loadAppearanceConfig: vi.fn(() => new Promise(() => {})) as never,
}));

import App from '../App';

afterEach(() => vi.restoreAllMocks());

test('a tab that fails to render reads as every tab down, not as an engine failure', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});

  render(<App />);

  expect(screen.getByText(/A tab failed to display/)).toBeInTheDocument();
  expect(screen.getByText(/whole application is down until it reloads/)).toBeInTheDocument();
  expect(screen.queryByText(/engine/i)).not.toBeInTheDocument();
});
