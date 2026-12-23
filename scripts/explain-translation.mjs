#!/usr/bin/env node
/**
 * Why did this text translate this way? Runs the real engine, the real WASM binary and the
 * production dictionaries on one text and prints who claimed each span and how Phase 1 bound each
 * pattern variable, including longer candidates a variable's allowed types refused. Below that it
 * prints what the native engine (src-tauri/src/engine, ADR-121) makes of the same text, with the same
 * active name dictionaries: the entries chosen, the splits and entries that lost, and the step that
 * decided.
 *
 *   bun run explain "我们的珍珠港"
 *   bun run explain "我们的珍珠港" --book 最佳导演     # that book's dictionary set + fiction dictionary
 *   bun run explain "..." --app <dir>                 # a snapshot of app data instead of the live one
 *
 * Without --book it uses config.json's activeProperNouns. Reads app data only, never writes it.
 * The harness is scripts/explain/explain.harness.js, run by vitest with its own config; the native
 * part is src-tauri/examples/explain_engine.rs.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const book = flag('--book');
const app =
  flag('--app') ?? path.join(homedir(), 'Library/Application Support/com.lhak.chinese-translator');
const text = args.join(' ').trim();
if (!text) {
  console.error('usage: bun run explain "<text>" [--book <title part>] [--app <dir>]');
  process.exit(2);
}

execFileSync('node', [path.join(root, 'scripts/ensure-wasm-fresh.mjs')], { stdio: 'inherit' });

const dir = mkdtempSync(path.join(tmpdir(), 'explain-'));
const out = path.join(dir, 'report.txt');
const activeFile = path.join(dir, 'active.json');
try {
  const run = spawnSync(
    path.join(root, 'node_modules/.bin/vitest'),
    ['--run', '--config', 'scripts/explain/vitest.config.mjs'],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        EXPLAIN_TEXT: text,
        EXPLAIN_BOOK: book ?? '',
        EXPLAIN_APP: app,
        EXPLAIN_OUT: out,
        EXPLAIN_ACTIVE: activeFile,
      },
    }
  );
  let report;
  try {
    report = readFileSync(out, 'utf8');
  } catch {
    process.stderr.write(run.stdout + run.stderr);
    console.error('explain: the harness wrote no report (vitest output above)');
    process.exit(1);
  }
  process.stdout.write(report);

  console.log('\nThe native engine:');
  const native = spawnSync(
    'cargo',
    [
      ...['run', '--quiet', '--manifest-path', 'src-tauri/Cargo.toml'],
      ...['--example', 'explain_engine', '--', path.resolve(app), text],
      ...JSON.parse(readFileSync(activeFile, 'utf8')),
    ],
    { cwd: root, stdio: 'inherit' }
  );
  if (native.status !== 0) {
    console.error('explain: the native engine did not run (output above)');
    process.exitCode = 1;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
