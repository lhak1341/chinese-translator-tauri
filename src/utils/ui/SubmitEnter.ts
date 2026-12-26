import type React from 'react';

/**
 * Whether a keydown is an Enter the user means as "submit", not the one that commits
 * input-method text. WebKit ends the composition before that keydown, so `isComposing` is
 * already false there and only `keyCode` 229 tells them apart.
 */
export function isSubmitEnter(event: React.KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229;
}
