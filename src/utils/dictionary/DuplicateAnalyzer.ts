/**
 * DuplicateAnalyzer - which dictionary keys are not entries.
 *
 * `shouldSkipKey` is read by every scan that walks dictionary keys across dictionaries (the
 * Worklist's duplicate groups, the dictionary picker, the Transform Rule matcher).
 */

/** Internal dictionary metadata keys, not translation entries. */
const METADATA_KEYS = new Set([
  'checksum',
  'sourceFile',
  'metadata',
  'version',
  '__metadata__',
  '_metadata',
]);

/**
 * Checks if a key should be skipped (metadata or invalid entry)
 */
export function shouldSkipKey(key: string): boolean {
  // Skip metadata keys
  if (METADATA_KEYS.has(key)) {
    return true;
  }
  // Skip keys starting with underscore or dollar sign
  if (key.startsWith('_') || key.startsWith('$')) {
    return true;
  }
  // Skip keys ending with .trie (internal file references)
  if (key.endsWith('.trie')) {
    return true;
  }
  // Skip empty keys
  if (!key || key.trim() === '') {
    return true;
  }
  return false;
}
