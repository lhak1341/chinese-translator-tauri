import { useSyncExternalStore } from 'react';
import {
  getEngineIndexVersion,
  subscribeEngineIndexVersion,
} from '../utils/dictionary/EngineIndexVersion';

/** 0 before the first index. */
export function useEngineIndexVersion(): number {
  return useSyncExternalStore(subscribeEngineIndexVersion, getEngineIndexVersion);
}
