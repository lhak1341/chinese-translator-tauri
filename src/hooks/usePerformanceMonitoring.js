import { useState, useCallback } from 'react';
import { globalPerformanceMonitor } from '../utils/performance/PerformanceMonitor';

/**
 * The mean since launch, with no regression detector behind it (ADR-069).
 *
 * @returns {{
 *   avgTime: number,
 *   recordTranslation: (operationTimeMs: number) => void
 * }}
 */
export function usePerformanceMonitoring() {
  const [avgTime, setAvgTime] = useState(() => globalPerformanceMonitor.getMetrics().avgTime ?? 0);

  const recordTranslation = useCallback((operationTimeMs) => {
    globalPerformanceMonitor.record(operationTimeMs);
    setAvgTime(globalPerformanceMonitor.getMetrics().avgTime ?? 0);
  }, []);

  return { avgTime, recordTranslation };
}
