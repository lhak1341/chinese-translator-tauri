import { useEffect, useState } from 'react';
import { logger } from '../utils/logger';

/** Full Translation of one string (`NativeCalls.previewAt`). */
export type TranslatePreview = (text: string) => Promise<string>;

/**
 * The Full Translation of `source`, for the Add form's "Full" line under the gloss: `null`
 * while it is asked, when there is nothing to ask (`translate` or `source` absent), and when
 * the call fails (there is no index yet; logged, never
 * toasted — the line is a reference, not something the user asked for). Asked again when
 * `source` or `translate` changes; an answer for an earlier `source` never lands.
 */
export function useFullTranslationPreview(
  translate: TranslatePreview | undefined,
  source: string | null
): string | null {
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!translate || !source) return undefined;
    let current = true;
    translate(source).then(
      (text) => {
        if (current) setPreview(text.trim() || null);
      },
      (error: unknown) => {
        logger.log('Add form: no Full Translation preview:', error);
        if (current) setPreview(null);
      }
    );
    return () => {
      current = false;
    };
  }, [translate, source]);

  return preview;
}
