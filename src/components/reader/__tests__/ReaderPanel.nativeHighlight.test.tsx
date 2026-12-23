/**
 * Clicking with the native engine, over the real panels and highlight: a click in any panel lights
 * the whole entry in all three. Rows come from `readNativeLines`.
 */
import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { VirtualItem } from '@tanstack/react-virtual';
import ReaderPanel from '../ReaderPanel';
import { useReaderHighlight } from '../../../hooks/useReaderHighlight';
import { nativeRowAt, readNativeLines } from '../../../utils/reader/NativeLines';
import type { Panel } from '../../../utils/reader/PanelRows';
import { fakeNativeEngine, WORDS } from '../../../utils/reader/__tests__/fakeNativeEngine';
import styles from '../../../styles/Reader.module.css';

// The same words twice: a highlight is of one place, not of a word.
const LINES = ['张三说。', '张三说。'];
const translated = readNativeLines(
  LINES.map((text, line) => ({ line, text })),
  fakeNativeEngine(WORDS)(LINES.join('\n'))
);
const PANELS: Panel[] = ['translation', 'original', 'characterOnly'];
const rows = LINES.map((_, index) => ({ index, key: index, start: 0 }) as unknown as VirtualItem);

const Panels: React.FC = () => {
  const { highlight, toggleHighlight } = useReaderHighlight(0, true);
  return PANELS.map((panel) => (
    <div key={panel} data-testid={panel}>
      <ReaderPanel
        title={panel}
        variant={panel}
        scrollRef={{ current: null }}
        virtualizer={{ measureElement: () => {} } as never}
        rows={rows}
        totalSize={0}
        contentVersion={0}
        getRow={(index) => nativeRowAt(translated[index], panel, LINES[index])!}
        onScroll={() => {}}
        highlight={highlight}
        onSegmentClick={toggleHighlight}
      />
    </div>
  ));
};

const lit = () =>
  PANELS.map((panel) =>
    [...screen.getByTestId(panel).getElementsByClassName(styles.clickableSegmentHighlighted)].map(
      (run) => run.textContent
    )
  );
const click = (panel: Panel, text: string) =>
  fireEvent.click(within(screen.getByTestId(panel)).getAllByText(text)[0]);

describe('clicking with the native engine', () => {
  it.each([
    ['characterOnly', 'tam'],
    ['translation', 'Trương Tam'],
    ['original', '张三'],
  ] as const)('a click in the %s panel lights the whole entry in all three', (panel, text) => {
    render(<Panels />);
    click(panel, text);
    expect(lit()).toEqual([['Trương Tam'], ['张三'], ['trương', 'tam']]);
  });

  it('a second click on the entry, in another panel too, clears it', () => {
    render(<Panels />);
    click('characterOnly', 'tam');
    click('original', '张三');
    expect(lit()).toEqual([[], [], []]);
  });

  it('punctuation lights nothing', () => {
    render(<Panels />);
    click('original', '。');
    expect(lit()).toEqual([[], [], []]);
  });
});
