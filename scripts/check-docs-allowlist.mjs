#!/usr/bin/env node
/**
 * Fails when a markdown file outside the allowlist is in the git index, or a scoped CLAUDE.md is
 * longer than its budget.
 *
 * Docs here describe the code as it is. History (what was tried, removed, reviewed or
 * planned) belongs in commit messages, and retired documents are read from git
 * (docs/README.md "Archive"). A new .md has to be added to this list on purpose.
 *
 * Reads the index, not the working tree: an unstaged draft does not fail, a staged one does.
 * Index entries already deleted on disk are skipped, so a removal passes before it is staged.
 *
 * A scoped CLAUDE.md loads whole whenever a file in its folder is read, so it is held to
 * SCOPED_BUDGET characters (`wc -m`), measured on the working tree. The root one is not: it is
 * judged line by line.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const ALLOWED_PATTERNS = [
  /^(.+\/)?CLAUDE\.md$/,
  /^docs\/adr\/ADR-\d{3}-[A-Za-z0-9-]+\.md$/,
  /^docs\/guides\/[a-z0-9-]+\.md$/,
];

const ALLOWED_FILES = new Set([
  'GLOSSARY.md',
  'README.md',
  'docs/README.md',
  'docs/CSP_SECURITY.md',
  'docs/HOTKEYS.md',
  'docs/adr/README.md',
  'docs/agents/issue-tracker.md',
  'docs/prototypes/README.md',
  'vendor/lhak-style/fonts/README.md',
]);

/** Characters in a CLAUDE.md below the root. */
const SCOPED_BUDGET = 12_000;

const indexed = execFileSync('git', ['ls-files', '--cached', '-z', '--', '*.md'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean);

if (indexed.length === 0) {
  console.error('check-docs-allowlist: git ls-files returned no markdown; refusing to pass.');
  process.exit(1);
}

const present = indexed.filter((file) => existsSync(path.join(root, file)));
const offenders = present.filter(
  (file) => !ALLOWED_FILES.has(file) && !ALLOWED_PATTERNS.some((pattern) => pattern.test(file))
);

if (offenders.length > 0) {
  console.error('Markdown outside the docs allowlist:');
  for (const file of offenders) console.error(`  ${file}`);
  console.error(
    '\nPut the content in an existing guide, a scoped CLAUDE.md, an ADR or a commit message.' +
      '\nIf none fits, add the path to scripts/check-docs-allowlist.mjs.'
  );
  process.exit(1);
}

const overBudget = present
  .filter((file) => file.endsWith('/CLAUDE.md'))
  .map((file) => ({ file, size: [...readFileSync(path.join(root, file), 'utf8')].length }))
  .filter(({ size }) => size > SCOPED_BUDGET);

if (overBudget.length > 0) {
  console.error(`Scoped CLAUDE.md over ${SCOPED_BUDGET} characters:`);
  for (const { file, size } of overBudget) console.error(`  ${file}  ${size}`);
  console.error(
    '\nMerge entries that share a rule, cut what a module header already says, or move a subject' +
      '\nto a CLAUDE.md in the folder it is about. Do not raise the budget.'
  );
  process.exit(1);
}

console.log(`check-docs-allowlist: ${present.length} markdown files, all allowed.`);
