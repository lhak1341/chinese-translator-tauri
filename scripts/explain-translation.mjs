#!/usr/bin/env bun
/**
 * Why did this text translate this way? Runs the engine (src-tauri/src/engine, ADR-121) with the
 * production dictionaries and word counts on one text and prints the entries chosen, the splits and
 * entries that lost, and the step that decided.
 *
 *   bun run explain "我们的珍珠港"
 *   bun run explain "我们的珍珠港" --book 最佳导演     # that book's dictionary set + fiction dictionary
 *   bun run explain "..." --app <dir>                 # a snapshot of app data instead of the live one
 *
 * Without --book it uses config.json's activeProperNouns. Reads app data only, never writes it.
 * The engine's part is src-tauri/examples/explain_engine.rs. Run by bun, since a book's names are
 * worked out by the app's own TypeScript.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { activeProperNounsOfBook } from '../src/utils/reader/records/BindingActivation';
import { validateBookRecord } from '../src/utils/reader/records/BookRecordValidation';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  args.splice(i, 2);
  return value;
};
const book = flag('--book');
const app = path.resolve(
  flag('--app') ?? path.join(homedir(), 'Library/Application Support/com.lhak.chinese-translator')
);
const text = args.join(' ').trim();
if (!text) {
  console.error('usage: bun run explain "<text>" [--book <title part>] [--app <dir>]');
  process.exit(2);
}

const readJson = (name) => JSON.parse(readFileSync(path.join(app, name), 'utf8'));

/** The active name dictionaries the app would use: config's, or a book's own set and fiction one. */
function resolveActive() {
  if (!book) {
    return {
      active: readJson('config.json').activeProperNouns ?? ['properNouns'],
      from: 'config.json activeProperNouns (the Translator tab, or the book open last)',
    };
  }
  const books = Object.entries(readJson('books.json')).map(([id, raw]) =>
    validateBookRecord(id, raw)
  );
  const hits = books.filter((record) => record?.title.includes(book));
  if (hits.length !== 1) {
    const names = hits.map((record) => record.title).join(' | ');
    console.error(`--book "${book}" matched ${hits.length} books${names ? ': ' + names : ''}`);
    process.exit(1);
  }
  return {
    active: activeProperNounsOfBook(hits[0]),
    from: `book "${hits[0].title}" (its dictionary set + fiction dictionary)`,
  };
}

const { active, from } = resolveActive();
console.log(`Text:  ${text}`);
console.log(`Active proper nouns (${from}):\n  ${active.join(', ')}\n`);

const engine = spawnSync(
  'cargo',
  [
    ...['run', '--quiet', '--manifest-path', 'src-tauri/Cargo.toml'],
    ...['--example', 'explain_engine', '--', app, text, ...active],
  ],
  { cwd: root, stdio: 'inherit' }
);
if (engine.status !== 0) {
  console.error('explain: the engine did not run (output above)');
  process.exit(1);
}
