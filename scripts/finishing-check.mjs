#!/usr/bin/env node
/**
 * Does the native engine finish a text as today's engine does? Takes passages from every book,
 * lets today's engine choose the words with each book's own dictionaries, has the native engine
 * finish those choices, and compares the two texts, for both readings. Every difference must come
 * from a change in spec #153, section 4 (scripts/finishing-check/changes.mjs); any other is a bug.
 * It also checks every output range. Run by hand: it needs the user's novels.
 *
 *   bun run finishing-check
 *   bun run finishing-check --passages 20      # a book, 6 when left out
 *   bun run finishing-check --again            # the last run's passages, after a change to the walk
 *   bun run finishing-check --app <dir>        # a snapshot of app data instead of the live one
 *
 * Prints totals only. The differences, with text around them, go to temp/finishing-check/
 * (gitignored). Reads app data and novels, never writes them. Exits 1 when a difference has no
 * change or a range is wrong.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGES, changeOf, missedChanges, otherPlace } from './finishing-check/changes.mjs';
import { differences } from './finishing-check/compare.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const app = path.resolve(
  flag('--app') ?? path.join(homedir(), 'Library/Application Support/com.lhak.chinese-translator')
);
const perBook = Number(flag('--passages') ?? 6);
if (!(perBook > 0)) {
  console.error('usage: bun run finishing-check [--passages <a book>] [--again] [--app <dir>]');
  process.exit(2);
}

const out = path.join(root, 'temp/finishing-check');
const passagesFile = path.join(out, 'passages.json');
const finishedFile = path.join(out, 'finished.jsonl');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

/** One value a line. The whole file can be longer than a string may be. */
function* readLines(file) {
  const bytes = readFileSync(file);
  for (let at = 0; at < bytes.length;) {
    const end = bytes.indexOf('\n', at);
    yield JSON.parse(bytes.toString('utf8', at, end));
    at = end + 1;
  }
}

/** Runs today's engine on the passages. A run that fails leaves no passages from an earlier one. */
function runToday() {
  writeFileSync(passagesFile, '');
  const run = spawnSync(
    path.join(root, 'node_modules/.bin/vitest'),
    ['--run', '--config', 'scripts/finishing-check/vitest.config.mjs'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      env: {
        ...process.env,
        CHECK_APP: app,
        CHECK_PASSAGES: String(perBook),
        CHECK_OUT: passagesFile,
      },
    }
  );
  if (run.status !== 0) {
    process.stderr.write(run.stdout + run.stderr);
    process.exit(1);
  }
}

function runNative() {
  const finished = openSync(finishedFile, 'w');
  const run = spawnSync(
    'cargo',
    [
      ...['run', '--quiet', '--release', '--manifest-path', 'src-tauri/Cargo.toml'],
      ...['--example', 'finishing_check', '--', app, passagesFile],
    ],
    { cwd: root, stdio: ['ignore', finished, 'inherit'] }
  );
  closeSync(finished);
  if (run.status !== 0) process.exit(1);
}

/**
 * For each reading, the text of today's other way to finish, and which of the native readings has its
 * words: where that text has no difference, the native engine keeps a rule of today's.
 */
const READINGS = {
  full: { today: 'characterOnly', native: 'characterOnly' },
  characterOnly: { today: 'charactersAsFull', native: 'characterOnly' },
};

/**
 * Every difference in one passage, with the change that makes it (null when none does), and every
 * place that misses a change (`missed` says which).
 */
function check(passage, finished) {
  const explained = [];
  for (const [reading, other] of Object.entries(READINGS)) {
    const { spans } = finished[reading];
    const same = finished[other.native];
    const key = (place) => place && `${place.type} ${place.start}`;
    const differs = new Set(
      differences(passage.today[other.today], same).map((d) =>
        key(otherPlace(passage.text, same.spans, d))
      )
    );
    const places = new Set(same.spans.map((span) => span.source.start));
    const report = (change, difference) => {
      const from = Math.max(0, (spans[difference.before]?.source.start ?? 0) - 10);
      const to = (spans[difference.after]?.source.end ?? passage.text.length) + 10;
      explained.push({ reading, change, ...difference, source: passage.text.slice(from, to) });
    };
    for (const missed of missedChanges(passage.text, finished[reading])) report('missed', missed);
    for (const difference of differences(passage.today[reading], finished[reading])) {
      const place = otherPlace(passage.text, spans, difference, reading);
      const isInOther = place !== null && places.has(place.start);
      const change =
        changeOf(passage.text, finished[reading], difference, reading) ??
        (isInOther && !differs.has(key(place)) ? 'one' : null);
      report(change, difference);
    }
  }
  return explained;
}

mkdirSync(out, { recursive: true });
execFileSync('node', [path.join(root, 'scripts/ensure-wasm-fresh.mjs')], { stdio: 'inherit' });
if (!args.includes('--again')) runToday();
runNative();

const { books, unread } = readJson(passagesFile);
const passages = books.flatMap(({ title, passages }) => passages.map((p) => ({ title, ...p })));
const all = [];
const rangeErrors = [];
let compared = 0;
for (const finished of readLines(finishedFile)) {
  const { title, ...passage } = passages[compared++];
  for (const difference of check(passage, finished)) all.push({ title, ...difference });
  for (const error of finished.rangeErrors) rangeErrors.push({ title, error });
}
if (compared === 0 || compared !== passages.length) {
  console.error(`${passages.length} passages, only ${compared} finished.`);
  process.exit(1);
}
const wrong = all.filter((d) => d.change === null || d.change === 'missed');
writeFileSync(path.join(out, 'differences.json'), JSON.stringify(all, null, 1));
writeFileSync(path.join(out, 'range-errors.json'), JSON.stringify(rangeErrors, null, 1));

const characters = passages.reduce((sum, p) => sum + p.text.length, 0);
const choices = passages.reduce((sum, p) => sum + p.choices.length, 0);
const empty = books.filter((book) => book.passages.length === 0).length;
console.log(
  `${books.length - empty} books, ${passages.length} passages, ${characters} characters, ` +
    `${choices} word choices`
);
if (unread + empty > 0) console.log(`left out: ${unread} unread, ${empty} with no passage`);
console.log('\nDifferences            full  character-only');
const count = (change, reading) =>
  String(all.filter((d) => d.change === change && d.reading === reading).length);
const row = (change, label) =>
  console.log(
    `  ${String(change ?? '-').padEnd(7)}${count(change, 'full').padStart(18)}` +
      `${count(change, 'characterOnly').padStart(16)}  ${label}`
  );
for (const [change, label] of Object.entries(CHANGES)) row(change, label);
row(null, 'NO CHANGE MAKES IT');
row('missed', 'A CHANGE IS MISSED HERE');
console.log(`\nWrong output ranges: ${rangeErrors.length}`);
console.log(`Details: ${path.relative(root, out)}/differences.json`);
const missing = books.length - empty === 0 || unread + empty > 0;
if (wrong.length + rangeErrors.length > 0 || missing) process.exit(1);
