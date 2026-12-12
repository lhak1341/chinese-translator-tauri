#!/usr/bin/env python3
"""Bulk-edit one of the app's JSON files (a dictionary, books.json, config.json, ...) safely.

    python3 scripts/edit-app-json.py <file> <transform.py> [--dry-run] [--backup-dir DIR]

<file> is a path, or a path relative to the app-data directory (`books.json`,
`dictionaries/properNouns.json`). <transform.py> defines `transform(data)`, which mutates
the parsed JSON in place and may return a one-line summary.

Every step the root CLAUDE.md asks of a bulk edit, done here rather than remembered:
1. Refuses while the app is running: it holds its own copy of each file and saves over an
   edit made under it (books.json about once a second while reading).
2. Refuses unless re-serializing the untouched parse reproduces the file byte for byte, in
   the indent, escaping and trailing newline it was found in, so the rewrite can change only
   what the transform changed.
3. Backs the file up (timestamped) before writing, then prints the line diff.
Run it unsandboxed: the app-data directory is outside the project.

What the transform must check itself: when it picks entries by a key's suffix or prefix, also
check each match's field shape (allowedVariableTypes / semanticType) is the category you mean
before mutating it; a string match alone catches unrelated entries.
Orphaned *.trie.json files (the persisted trie cache was deleted, ADR-075) need no script:
delete them by hand.
"""
import argparse
import difflib
import json
import os
import runpy
import shutil
import subprocess
import sys
from datetime import datetime

APP_DATA = os.path.expanduser('~/Library/Application Support/com.lhak.chinese-translator')
DEFAULT_BACKUPS = APP_DATA + '.backups'
PROCESS_NAME = 'chinese-translator-tauri'  # the release app and `tauri:dev` alike


def fail(message):
    print(f'edit-app-json: {message}', file=sys.stderr)
    sys.exit(1)


def app_running():
    result = subprocess.run(['pgrep', '-x', PROCESS_NAME], capture_output=True, text=True)
    if result.returncode not in (0, 1):
        fail(f'could not check whether the app is running (pgrep exit {result.returncode})')
    return result.stdout.split()


def find_format(raw, data):
    """The json.dumps arguments that reproduce `raw` exactly, and its trailing newlines."""
    body = raw.rstrip('\n')
    trailing = raw[len(body):]
    for indent in (2, 4):
        for ensure_ascii in (False, True):
            options = {'indent': indent, 'ensure_ascii': ensure_ascii}
            if json.dumps(data, **options) == body:
                return options, trailing
    return None, trailing


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('file')
    parser.add_argument('transform')
    parser.add_argument('--dry-run', action='store_true', help='print the diff, write nothing')
    parser.add_argument('--backup-dir', default=DEFAULT_BACKUPS)
    args = parser.parse_args()

    path = args.file if os.path.isabs(args.file) else os.path.join(APP_DATA, args.file)
    if not os.path.isfile(path):
        fail(f'no such file: {path}')
    pids = app_running()
    if pids:
        fail(f'the app is running (pid {", ".join(pids)}): quit it fully (Cmd+Q) first')

    with open(path, encoding='utf-8', newline='') as handle:
        raw = handle.read()
    data = json.loads(raw)
    options, trailing = find_format(raw, data)
    if options is None:
        fail('re-serializing the file does not reproduce it, so a rewrite would touch lines '
             'the transform did not; edit it another way')

    transform = runpy.run_path(args.transform).get('transform')
    if not callable(transform):
        fail(f'{args.transform} defines no transform(data)')
    summary = transform(data)
    updated = json.dumps(data, **options) + trailing

    diff = list(difflib.unified_diff(raw.splitlines(), updated.splitlines(), lineterm='', n=0))
    removed = sum(1 for line in diff if line.startswith('-') and not line.startswith('---'))
    added = sum(1 for line in diff if line.startswith('+') and not line.startswith('+++'))
    if summary:
        print(summary)
    print(f'{removed} lines removed, {added} added')
    for line in diff[2:42]:
        print(line)
    if len(diff) > 42:
        print(f'... {len(diff) - 42} more diff lines')
    if updated == raw:
        print('nothing changed; nothing written')
        return
    if args.dry_run:
        print('dry run; nothing written')
        return

    os.makedirs(args.backup_dir, exist_ok=True)
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    backup = os.path.join(args.backup_dir, f'{os.path.basename(path)}.{stamp}')
    shutil.copy2(path, backup)
    if app_running():
        fail('the app started meanwhile; nothing written')
    temp = f'{path}.tmp.{os.getpid()}'
    with open(temp, 'w', encoding='utf-8', newline='') as handle:
        handle.write(updated)
    os.replace(temp, path)
    print(f'written {path}\nbackup  {backup}')


if __name__ == '__main__':
    main()
