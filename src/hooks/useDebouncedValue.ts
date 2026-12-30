import { useState, useEffect } from 'react';

export const SEARCH_DEBOUNCE_MS = 150;

/** `value` once it has stayed unchanged for `ms` milliseconds; the last settled one until then. */
export function useDebouncedValue<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);

  return debounced;
}
