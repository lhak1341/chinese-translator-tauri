/**
 * A one-slot registry for "the app's dictionary reload".
 *
 * Reload is one action with one owner: `Translator.jsx` builds it (`useForceReload`), and its
 * button shows that one is running. The Reader needs to *trigger* that same action, not a
 * second implementation of it: Cmd/Ctrl+R means the same thing on both tabs.
 *
 * A registry rather than a context because nothing re-renders on this: the Reader calls
 * it imperatively from a keydown, and the Translator is always mounted (every tab is), so
 * the slot is filled for the whole session after first paint.
 */
let reload: (() => Promise<void>) | null = null;

export function registerDictionaryReload(fn: (() => Promise<void>) | null): void {
  reload = fn;
}

/**
 * Runs the registered reload, or resolves immediately if nothing has registered one.
 *
 * The empty slot is not an error case worth reporting: it only happens before the
 * Translator's first render, which is before the Reader can have a book open to press
 * the key in.
 */
export function requestDictionaryReload(): Promise<void> {
  return reload ? reload() : Promise.resolve();
}
