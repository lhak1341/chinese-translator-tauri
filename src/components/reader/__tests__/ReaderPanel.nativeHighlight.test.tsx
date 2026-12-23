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
const read = (words: typeof WORDS) =>
  readNativeLines(
    LINES.map((text, line) => ({ line, text })),
    fakeNativeEngine(words)(LINES.join('\n'))
  );
const translated = read(WORDS);
const PANELS: Panel[] = ['translation', 'original', 'characterOnly'];
const rows = LINES.map((_, index) => ({ index, key: index, start: 0 }) as unknown as VirtualItem);

const Panels: React.FC<{ lines?: typeof translated }> = ({ lines = translated }) => {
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
        getRow={(index) => nativeRowAt(lines[index], panel, LINES[index])!}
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

  it('an edit keeps the characters lit, and lights the whole entry that now holds them', () => {
    const view = render(<Panels />);
    click('original', '张三');
    const longer = read({ ...WORDS, 张三说: { kind: 'phrase', translation: 'Trương Tam nói' } });
    view.rerender(<Panels lines={longer} />);
    expect(lit()).toEqual([['Trương Tam nói'], ['张三说'], ['trương', 'tam', 'nói']]);
    // Deleted again: what was lit first is lit, and no more.
    view.rerender(<Panels lines={read(WORDS)} />);
    expect(lit()).toEqual([['Trương Tam'], ['张三'], ['trương', 'tam']]);
  });

  it('punctuation lights nothing', () => {
    render(<Panels />);
    click('original', '。');
    expect(lit()).toEqual([[], [], []]);
  });
});
