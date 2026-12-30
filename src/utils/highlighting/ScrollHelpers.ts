// Wait for React's state update to draw before scrolling to the highlighted element.
export const HIGHLIGHT_SCROLL_DELAY_MS = 10;

/** Smoothly scrolls an element to the center of its panel. */
export function scrollToCenter(element: Element | null | undefined): void {
  element?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
}
