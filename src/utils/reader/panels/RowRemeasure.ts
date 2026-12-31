import type { Virtualizer } from '@tanstack/react-virtual';

/**
 * Throw away a virtualizer's row heights and read the mounted rows' heights again.
 *
 * `virtualizer.measure()` alone leaves every mounted row at its estimate, so the rows overlap: a
 * mounted row is measured again only when its `ResizeObserver` fires, which needs its size to
 * change *after* the clear. An Appearance change resizes the rows before that, in a hidden tab
 * too (`visibility: hidden` keeps their layout).
 */
export function remeasureRows<TItem extends Element>(
  virtualizer: Virtualizer<HTMLDivElement, TItem>
): void {
  virtualizer.measure();
  for (const element of virtualizer.elementsCache.values()) {
    if (!element.isConnected) continue;
    const index = virtualizer.indexFromElement(element);
    virtualizer.resizeItem(
      index,
      virtualizer.options.measureElement(element, undefined, virtualizer)
    );
  }
}
