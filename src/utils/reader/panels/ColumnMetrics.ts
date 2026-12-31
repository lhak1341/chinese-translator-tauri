/** A Reader panel's text column, as `useColumnMetrics` measures it. */
export interface ColumnMetrics {
  /**
   * In `em` of the panel's own font size, side padding excluded. `em` because a Chinese character
   * is one em wide, so an unmeasured row can be estimated (`estimateRowSize`) without font metrics.
   */
  columnEm: number;
  /** The paragraph spacing below each row that is not blank. */
  rowPaddingPx: number;
  /** One wrapped line's height, not the row's. */
  lineHeightPx: number;
}

export function sameColumnMetrics(a: ColumnMetrics, b: ColumnMetrics): boolean {
  return (
    a.columnEm === b.columnEm &&
    a.lineHeightPx === b.lineHeightPx &&
    a.rowPaddingPx === b.rowPaddingPx
  );
}
