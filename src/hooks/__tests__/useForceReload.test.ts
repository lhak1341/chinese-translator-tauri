import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useForceReload } from '../useForceReload';
import { loadAppConfig } from '../../utils/appConfig';
import { installFakeConfigDisk } from '../../test/fakeConfigDisk';
import type { LoadOutcome } from '../../utils/dictionary/DictionaryLoadClassifier';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock(import('../../utils/toast'), () => ({ default: toast as never }));

const outcome = (severity: LoadOutcome['severity']) => ({ outcome: { severity } as LoadOutcome });
let config: ReturnType<typeof installFakeConfigDisk>;
const reloadAll = vi.fn();

beforeEach(async () => {
  vi.clearAllMocks();
  reloadAll.mockReset().mockResolvedValue(outcome('ok' as LoadOutcome['severity']));
  config = installFakeConfigDisk({ activeProperNouns: ['properNouns'] });
  await loadAppConfig();
});

/** What the app now holds of config.json. */
const active = async () => (await loadAppConfig()).engine.activeProperNouns;

describe('useForceReload', () => {
  test('reads the dictionaries again, then config.json as it is on disk', async () => {
    config.disk.raw.activeProperNouns = ['properNouns', 'properNouns-_New'];
    const seen: string[][] = [];
    reloadAll.mockImplementation(async () => {
      seen.push(await active());
      return outcome('ok' as LoadOutcome['severity']);
    });
    const { result } = renderHook(() => useForceReload(reloadAll));

    await act(() => result.current.reload());

    // During the dictionaries' read the app still ran on the old list.
    expect(seen).toEqual([['properNouns']]);
    expect(await active()).toEqual(['properNouns', 'properNouns-_New']);
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  test('a second call while one runs is refused, before React has drawn the first', async () => {
    let finish!: () => void;
    reloadAll.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve(outcome('ok' as LoadOutcome['severity']));
      })
    );
    const { result } = renderHook(() => useForceReload(reloadAll));
    const { reload } = result.current;

    let first!: Promise<void>;
    await act(async () => {
      first = reload();
      await reload();
    });
    expect(result.current.isReloading).toBe(true);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(reloadAll).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish();
      await first;
    });
    expect(result.current.isReloading).toBe(false);
  });

  test('when no dictionary could be read, config is left alone and nothing says it worked', async () => {
    reloadAll.mockResolvedValue(outcome('critical'));
    config.disk.raw.activeProperNouns = ['properNouns', 'properNouns-_New'];
    const { result } = renderHook(() => useForceReload(reloadAll));

    await act(() => result.current.reload());

    expect(await active()).toEqual(['properNouns']);
    expect(toast.success).not.toHaveBeenCalled();
    expect(result.current.isReloading).toBe(false);
  });

  test('a failure is toasted, never thrown, and the next reload runs', async () => {
    reloadAll.mockRejectedValueOnce(new Error('disk gone'));
    const { result } = renderHook(() => useForceReload(reloadAll));

    await act(() => result.current.reload());
    expect(toast.error).toHaveBeenCalledWith('Dictionary reload failed: disk gone');
    expect(result.current.isReloading).toBe(false);

    await act(() => result.current.reload());
    expect(toast.success).toHaveBeenCalledTimes(1);
  });
});
