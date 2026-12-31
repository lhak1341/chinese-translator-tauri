import { expect, test, vi } from 'vitest';
import {
  getEngineIndexVersion,
  publishEngineIndexVersion,
  subscribeEngineIndexVersion,
} from '../EngineIndexVersion';

test('only a higher version counts', () => {
  const listener = vi.fn();
  subscribeEngineIndexVersion(listener);
  expect(getEngineIndexVersion()).toBe(0);
  publishEngineIndexVersion(2);
  publishEngineIndexVersion(1);
  expect(getEngineIndexVersion()).toBe(2);
  expect(listener).toHaveBeenCalledTimes(1);
});
