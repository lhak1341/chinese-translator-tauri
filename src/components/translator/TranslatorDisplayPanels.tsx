import React from 'react';
import { Panel, Group, Separator } from 'react-resizable-panels';
import NativeTextPanel from './NativeTextPanel';
import type { NativeTextView } from '../../hooks/useNativeTranslation';
import styles from '../../styles/TranslatorDisplayPanels.module.css';

/**
 * Props for TranslatorDisplayPanels component
 */
interface TranslatorDisplayPanelsProps {
  /** What the panels draw. */
  view: NativeTextView;
  inputTextStyle: React.CSSProperties;
  outputTextStyle: React.CSSProperties;
  characterOnlyTextStyle: React.CSSProperties;
  originalTextRef: React.RefObject<HTMLDivElement>;
  translationTextRef: React.RefObject<HTMLDivElement>;
  characterOnlyTextRef: React.RefObject<HTMLDivElement>;
}

/**
 * TranslatorDisplayPanels Component
 *
 * Three-panel translation display:
 * - Left: Original Chinese (top) and character-only translation (bottom)
 * - Right: Main translation
 */
export default function TranslatorDisplayPanels({
  view,
  inputTextStyle,
  outputTextStyle,
  characterOnlyTextStyle,
  originalTextRef,
  translationTextRef,
  characterOnlyTextRef,
}: TranslatorDisplayPanelsProps): React.ReactElement {
  const hasText = view.lines.length > 0;
  const scrollable = `${styles.scrollableContent} ${hasText ? '' : styles.emptyContent}`;

  return (
    <div className={styles.container}>
      <Group orientation="horizontal" id="main-layout">
        {/* Left Column - Original + Character-only */}
        <Panel id="left-column" defaultSize={33} minSize={15} className={styles.panelWrapper}>
          <Group orientation="vertical" id="left-column-vertical">
            {/* Original Chinese Panel */}
            <Panel
              id="original-chinese"
              defaultSize={50}
              minSize={15}
              className={styles.panelWrapper}
            >
              <div className={styles.panel} style={inputTextStyle}>
                <div className={scrollable} ref={originalTextRef}>
                  {hasText ? (
                    <NativeTextPanel panel="original" view={view} />
                  ) : (
                    <div className={styles.placeholder}>
                      <div className={styles.placeholderText}>
                        Paste Chinese text or click <strong>Translate</strong>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Panel>

            {/* Horizontal Resize Handle */}
            <Separator className={styles.resizeHandleHorizontal} />

            {/* Character-only Panel */}
            <Panel
              id="character-only"
              defaultSize={50}
              minSize={15}
              className={styles.panelWrapper}
            >
              <div className={styles.panel} style={characterOnlyTextStyle}>
                <div className={scrollable} ref={characterOnlyTextRef}>
                  {hasText ? (
                    <NativeTextPanel panel="characterOnly" view={view} />
                  ) : (
                    <div className={styles.placeholder}>
                      <div className={styles.placeholderText}>
                        Character-by-character translation
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Panel>
          </Group>
        </Panel>

        {/* Vertical Resize Handle */}
        <Separator className={styles.resizeHandleVertical} />

        {/* Right Column - Main Translation */}
        <Panel id="main-translation" defaultSize={67} className={styles.panelWrapper}>
          <div className={styles.panel} style={outputTextStyle}>
            <div className={scrollable} ref={translationTextRef}>
              {hasText ? (
                <NativeTextPanel panel="translation" view={view} />
              ) : (
                <div className={styles.placeholder}>
                  <div className={styles.placeholderText}>Translation will appear here</div>
                </div>
              )}
            </div>
          </div>
        </Panel>
      </Group>
    </div>
  );
}
