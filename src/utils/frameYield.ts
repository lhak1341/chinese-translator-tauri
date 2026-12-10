/**
 * Yielding to the browser between pieces of work, so each lands in a frame of its own: the
 * Reader's open and reopen (`BookOpening.ts`, `ReaderWarmUp.ts`) and every engine rebuild
 * (`useTranslatorEngine`, #128).
 */

/** Resolves in a new task: a `MessageChannel` message, which no timer clamp delays. */
export function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** Resolves in the first task after the next frame: the frame paints, and the work after it
 * runs in a frame of its own. */
export async function yieldFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await nextTask();
}
