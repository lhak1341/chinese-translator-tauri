// vitest config for `bun run finishing-check` only: collects its harness and nothing else, so the
// main suite (vitest.config.ts, src/**) never runs it. `mergeConfig` joins lists, so `include` is
// set after it.
import { mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

const config = mergeConfig(base, { test: { setupFiles: './src/test/setup.ts' } });
config.test.include = ['scripts/finishing-check/*.harness.js'];

export default config;
