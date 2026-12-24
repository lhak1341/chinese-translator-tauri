/** A Reader panel's text column, as `useColumnMetrics` measures it. */
export interface ColumnMetrics {
  /**
   * The text column's width in `em` of its own font size.
   *
   * `em` rather than pixels because that is the unit an unmeasured row's height is
   * estimated in: a Chinese character is one em wide by definition, so "characters that
   * fit on a line" is `columnEm / emPerChar` and needs no font metrics beyond the two
   * numbers here. Padding is subtracted because it is not available to text.
   */
  columnEm: number;
  /** The paragraph spacing below each row, in pixels — added to every row's height. */
  rowPaddingPx: number;
  /** One line of a row, in pixels — the panel's Appearance line height at its font size. */
  lineHeightPx: number;
}

/** Whether two measurements describe the same column: every field equal. */
export function sameColumnMetrics(a: ColumnMetrics, b: ColumnMetrics): boolean {
  return (
    a.columnEm === b.columnEm &&
    a.lineHeightPx === b.lineHeightPx &&
    a.rowPaddingPx === b.rowPaddingPx
  );
}
