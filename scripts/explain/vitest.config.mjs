// vitest config for `bun run explain` only: collects the explain harness and nothing else, so
// the main suite (vitest.config.ts, src/**) never runs it.
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../vitest.config';

export default mergeConfig(
  base,
  defineConfig({
    test: { include: ['scripts/explain/*.harness.js'], setupFiles: './src/test/setup.ts' },
  })
);
