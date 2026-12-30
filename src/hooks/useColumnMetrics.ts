import { useEffect, useState } from 'react';
import { TYPE } from '@lhak/style';
import type React from 'react';
import { useAppearanceVersion } from './useAppearanceVersion';
import { cssLengthToPx, lineHeightToPx } from '../utils/ui/CssLength';
import type { ColumnMetrics } from '../utils/reader/panels/ColumnMetrics';

/** Assumed until the element is measured: roughly a comfortable prose column. */
const DEFAULT_COLUMN_EM = 40;

/** The browser's default. */
const DEFAULT_FONT_SIZE_PX = 16;

/** `Reader.module.css`'s own default spacing. */
const DEFAULT_ROW_PADDING_PX = 16;

/** A multiple of the font size: the reading token `Reader.module.css` falls back to. */
const DEFAULT_LINE_HEIGHT_RATIO = TYPE.reading.lineHeight;

/** `Reader.module.css` sets these two on each panel, from the Appearance section it follows, so
 * they are read from the panel and not from `:root`. */
const ROW_SPACING_PROPERTY = '--reader-paragraph-spacing';
const ROW_LINE_HEIGHT_PROPERTY = '--reader-line-height';

export type { ColumnMetrics };

/**
 * The text column's measurements, tracked across resizes and Appearance changes. The appearance
 * version catches a font that changed without the box changing size, which a `ResizeObserver`
 * never reports.
 */
export function useColumnMetrics(
  ref: React.RefObject<HTMLElement | null>,
  /** Metrics to start from until the first measurement: a Reader panel's seed. */
  initial?: ColumnMetrics
): ColumnMetrics {
  const [metrics, setMetrics] = useState<ColumnMetrics>(
    () =>
      initial ?? {
        columnEm: DEFAULT_COLUMN_EM,
        rowPaddingPx: DEFAULT_ROW_PADDING_PX,
        lineHeightPx: DEFAULT_FONT_SIZE_PX * DEFAULT_LINE_HEIGHT_RATIO,
      }
  );
  const appearanceVersion = useAppearanceVersion();

  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;

    const measure = (): void => {
      const style = getComputedStyle(element);
      const fontSize = Number.parseFloat(style.fontSize);
      if (!(fontSize > 0)) return;
      const padding =
        Number.parseFloat(style.paddingLeft || '0') + Number.parseFloat(style.paddingRight || '0');
      const usable = element.clientWidth - padding;
      if (!(usable > 0)) return;
      const rootFontSizePx =
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
        DEFAULT_FONT_SIZE_PX;
      const context = { rootFontSizePx, fontSizePx: fontSize };
      const spacing = cssLengthToPx(style.getPropertyValue(ROW_SPACING_PROPERTY), context);
      const lineHeight = lineHeightToPx(style.getPropertyValue(ROW_LINE_HEIGHT_PROPERTY), context);
      setMetrics({
        columnEm: usable / fontSize,
        rowPaddingPx: spacing ?? DEFAULT_ROW_PADDING_PX,
        lineHeightPx: lineHeight ?? fontSize * DEFAULT_LINE_HEIGHT_RATIO,
      });
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, appearanceVersion]);

  return metrics;
}
