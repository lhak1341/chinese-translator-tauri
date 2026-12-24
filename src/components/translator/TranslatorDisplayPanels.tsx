import React from 'react';
import { Panel, Group, Separator } from 'react-resizable-panels';
import ClickableOriginalSemantic from '../char-only/ClickableOriginalSemantic';
import ClickableTranslationSemantic from '../char-only/ClickableTranslationSemantic';
import ClickableTranslationOptimized from '../full-translation/ClickableTranslationOptimized';
import StreamingTranslationDisplay from '../StreamingTranslationDisplay';
import NativeTextPanel from './NativeTextPanel';
import type { NativeTextView } from '../../hooks/useNativeTranslation';
import type { SemanticArrays } from '../../types/SemanticTypes';
import type { ThrottledStreamingState } from '../../types/UITypes';
import type { SegmentClickHandler } from '../../types/ClickableTypes';
import type { WordSegment } from '../../utils/highlighting';
import { logger } from '../../utils/logger';
import styles from '../../styles/TranslatorDisplayPanels.module.css';

/**
 * Props for TranslatorDisplayPanels component
 */
interface TranslatorDisplayPanelsProps {
  inputText: string;
  translatedText: string;
  characterOnlyText: string;
  semanticArrays: SemanticArrays;
  characterOnlySemanticArrays: SemanticArrays;
  prebuiltSegments: WordSegment[];
  highlightedUnitIndex: number | null;
  highlightedCharacterOnlyUnitIndex: number | null;
  throttledStreamingState: ThrottledStreamingState;
  handleSemanticSegmentClick: SegmentClickHandler;
  inputTextStyle: React.CSSProperties;
  outputTextStyle: React.CSSProperties;
  characterOnlyTextStyle: React.CSSProperties;
  originalTextRef: React.RefObject<HTMLDivElement>;
  translationTextRef: React.RefObject<HTMLDivElement>;
  characterOnlyTextRef: React.RefObject<HTMLDivElement>;
  /** What the native engine made of the text, drawn instead of today's; `null` on today's engine. */
  native?: NativeTextView | null;
}

/**
 * TranslatorDisplayPanels Component
 *
 * Three-panel translation display:
 * - Left: Original Chinese (top) and character-only translation (bottom)
 * - Right: Main translation with streaming support
 */
export default function TranslatorDisplayPanels({
  inputText,
  translatedText,
  characterOnlyText,
  semanticArrays,
  characterOnlySemanticArrays,
  prebuiltSegments,
  highlightedUnitIndex,
  highlightedCharacterOnlyUnitIndex,
  throttledStreamingState,
  handleSemanticSegmentClick,
  inputTextStyle,
  outputTextStyle,
  characterOnlyTextStyle,
  originalTextRef,
  translationTextRef,
  characterOnlyTextRef,
  native = null,
}: TranslatorDisplayPanelsProps): React.ReactElement {
  // Debug: Log when component mounts
  React.useEffect(() => {
    logger.log('TranslatorDisplayPanels mounted');
  }, []);

  // Both engines fill the same scrollers.
  const isNativeShown = native !== null && native.lines.length > 0;
  const hasOriginal = native ? isNativeShown : inputText !== '';
  const hasCharacterOnly = native ? isNativeShown : characterOnlyText !== '';
  const hasTranslation = native ? isNativeShown : translatedText !== '';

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
                <div
                  className={`${styles.scrollableContent} ${hasOriginal ? '' : styles.emptyContent}`}
                  ref={originalTextRef}
                >
                  {native && hasOriginal ? (
                    <NativeTextPanel panel="original" view={native} />
                  ) : hasOriginal ? (
                    <ClickableOriginalSemantic
                      originalText={inputText}
                      semanticArrays={semanticArrays}
                      highlightedUnitIndex={highlightedUnitIndex ?? undefined}
                      onSegmentClick={handleSemanticSegmentClick}
                    />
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
                <div
                  className={`${styles.scrollableContent} ${hasCharacterOnly ? '' : styles.emptyContent}`}
                  ref={characterOnlyTextRef}
                >
                  {native && hasCharacterOnly ? (
                    <NativeTextPanel panel="characterOnly" view={native} />
                  ) : hasCharacterOnly ? (
                    <ClickableTranslationSemantic
                      translatedText={characterOnlyText}
                      semanticArrays={characterOnlySemanticArrays}
                      onSegmentClick={handleSemanticSegmentClick}
                      highlightedTranslationUnitIndex={
                        highlightedCharacterOnlyUnitIndex ?? undefined
                      }
                    />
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
            {/* Streaming Overlay — always mounted so CSS opacity transition can fire */}
            <div
              className={`${styles.streamingOverlay} ${throttledStreamingState.isStreaming ? styles.streamingOverlayVisible : styles.streamingOverlayHidden}`}
            >
              {throttledStreamingState.isStreaming && (
                <StreamingTranslationDisplay
                  streamingState={throttledStreamingState}
                  finalText={translatedText}
                  isComplete={false}
                  style={{ height: '100%', padding: '1rem' }}
                />
              )}
            </div>

            {/* Translation Content */}
            <div
              className={`${styles.scrollableContent} ${hasTranslation ? '' : styles.emptyContent}`}
              ref={translationTextRef}
            >
              {native && hasTranslation ? (
                <NativeTextPanel panel="translation" view={native} />
              ) : hasTranslation ? (
                <div
                  className={`${styles.translationContent} ${throttledStreamingState.isStreaming ? styles.translationContentHidden : styles.translationContentVisible}`}
                >
                  <ClickableTranslationOptimized
                    translatedText={translatedText}
                    semanticArrays={semanticArrays}
                    prebuiltSegments={prebuiltSegments}
                    onSegmentClick={handleSemanticSegmentClick}
                    highlightedTranslationUnitIndex={highlightedUnitIndex ?? undefined}
                  />
                </div>
              ) : (
                <div
                  className={`${styles.placeholder} ${styles.translationContent} ${throttledStreamingState.isStreaming ? styles.translationContentHidden : styles.translationContentVisible}`}
                >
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
