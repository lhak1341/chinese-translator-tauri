/**
 * Lets the Reader trigger the one dictionary reload, which `Translator.jsx` builds
 * (`useForceReload`): Cmd/Ctrl+R means the same thing on both tabs.
 *
 * A registry rather than a context because nothing re-renders on this: the Reader calls it
 * imperatively, and the Translator is always mounted (every tab is), so the slot stays filled.
 */
let reload: (() => Promise<void>) | null = null;

export function registerDictionaryReload(fn: (() => Promise<void>) | null): void {
  reload = fn;
}

/** An empty slot is not worth reporting: it only happens before the Translator has mounted, which
 * is before the Reader can have a book open to press the key in. */
export function requestDictionaryReload(): Promise<void> {
  return reload ? reload() : Promise.resolve();
}
