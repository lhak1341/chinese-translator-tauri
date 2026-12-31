/** Drops unpaired surrogates, which make the save fail (serde_json refuses their escape), and
 * control characters other than \n, \r and \t, which nobody could see in an entry. */
function sanitizeForJson(text: string): string {
  if (typeof text !== 'string') {
    return '';
  }

  // Unpaired surrogates only: a plain surrogate class would also strip valid pairs, such as an
  // emoji or a Han character outside the BMP.
  return text.replace(
    /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    ''
  );
}

/** Whitespace inside the text is kept; only the ends are trimmed. The source is put in NFC, as the
 * engine puts the text it reads: a key in another form (U+F90A for 金) would never match. */
export function sanitizeDictionaryEntry(
  source: string,
  translation: string
): { source: string; translation: string } {
  return {
    source: sanitizeForJson(source).normalize('NFC').trim(),
    translation: sanitizeForJson(translation).trim(),
  };
}
