import { useSyncExternalStore } from 'react';
import {
  getEngineIndexVersion,
  subscribeEngineIndexVersion,
} from '../utils/dictionary/EngineIndexVersion';

/** The version of the engine's newest index; 0 before the first. */
export function useEngineIndexVersion(): number {
  return useSyncExternalStore(subscribeEngineIndexVersion, getEngineIndexVersion);
}
