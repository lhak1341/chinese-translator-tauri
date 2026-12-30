import { useEffect, useState } from 'react';
import { logger } from '../utils/logger';

export type TranslatePreview = (text: string) => Promise<string>;

/**
 * The Add form's "Full" line: `null` until the first answer, and after a call that failed, which
 * is logged and not toasted: the line is a reference, not something the user asked for. Asked
 * again when `source` or `translate` changes, with the last answer kept until the next one.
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
