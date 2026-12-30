import { useEffect, useState } from 'react';

/**
 * A counter that increments whenever the Appearance settings are applied, for measurements taken
 * in JavaScript. The settings reach the app only as CSS variables on `document.documentElement`,
 * with no shared React state (ADR-024), so nothing else tells a measurement that the font under
 * it changed.
 *
 * One bump per applied settings object, not per property: `MutationObserver` delivers a
 * whole synchronous batch of attribute writes to one callback.
 */
export function useAppearanceVersion(): number {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(() => setVersion((previous) => previous + 1));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  }, []);

  return version;
}
