import React from 'react';
import type { NativeTextView } from '../../hooks/useNativeTranslation';
import type { NativeEntry, NativeLine } from '../../utils/reader/NativeLines';
import type { Panel } from '../../utils/reader/PanelRows';
import { entryKey, isSameHighlight } from '../../utils/reader/ReaderHighlight';
import { segmentTitle } from '../../utils/reader/RunTitle';
import styles from '../../styles/NativeTextPanel.module.css';

interface LineProps {
  panel: Panel;
  index: number;
  /** The Chinese. */
  text: string;
  translated: NativeLine | undefined;
  /** Only when it is in this line, so that a click draws two lines and not the whole text. */
  highlight: NativeEntry | null;
  onEntryClick: NativeTextView['onEntryClick'];
}

/** One line of the text. Until it is translated the Vietnamese panels show its Chinese, dimmed. */
const Line: React.FC<LineProps> = React.memo(
  ({ panel, index, text, translated, highlight, onEntryClick }) => {
    if (!translated) {
      return (
        <div data-index={index} lang="zh" className={panel === 'original' ? '' : styles.pending}>
          {text}
        </div>
      );
    }
    return (
      <div data-index={index} lang={panel === 'original' ? 'zh' : 'vi'}>
        {translated.rows[panel].runs.map((run) => {
          const { entry, lineStart } = run;
          if (entry === null) return <span key={lineStart}>{run.text}</span>;
          return (
            <span
              key={lineStart}
              data-entry={entryKey(entry)}
              className={`${styles.entry} ${isSameHighlight(entry, highlight) ? styles.lit : ''}`}
              title={segmentTitle(run)}
              onClick={() => onEntryClick(entry, panel)}
            >
              {run.text}
            </span>
          );
        })}
      </div>
    );
  }
);

Line.displayName = 'Line';

/** One of the Translator's three panels on the native engine (`useNativeTranslation`). */
const NativeTextPanel: React.FC<{ panel: Panel; view: NativeTextView }> = ({ panel, view }) => {
  const { lines, translated, highlight, onEntryClick } = view;
  return (
    <div className={`${styles.text} ${styles[panel]}`}>
      {lines.map((text, index) => (
        <Line
          key={index}
          panel={panel}
          index={index}
          text={text}
          translated={translated[index]}
          highlight={highlight?.line === index ? highlight : null}
          onEntryClick={onEntryClick}
        />
      ))}
    </div>
  );
};

export default React.memo(NativeTextPanel);
