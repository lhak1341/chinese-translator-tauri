import { useSyncExternalStore } from 'react';
import {
  getEngineIndexVersion,
  subscribeEngineIndexVersion,
} from '../utils/dictionary/EngineIndexVersion';

const none = (): number => 0;

/** The version of the native engine's newest index; 0 before the first. With `isWanted` false it
 * stays 0, so a screen on today's engine does not render again on every dictionary edit. */
export function useEngineIndexVersion(isWanted: boolean): number {
  return useSyncExternalStore(subscribeEngineIndexVersion, isWanted ? getEngineIndexVersion : none);
}
