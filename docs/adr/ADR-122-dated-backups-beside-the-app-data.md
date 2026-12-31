# ADR-122: Dated Backups Beside the App Data

**Status:** Accepted
**Date:** 2026-12-24

## Context

The dictionaries are hand-made and had no automatic copy (#150): undo history ends with the session, Export is by hand, and `scripts/edit-app-json.py` copies only the file it edits. Import cannot take a mistake back: it leaves dictionaries created since, and can stop halfway.

## Decision

`src-tauri/src/backups.rs` makes dated ZIPs of every dictionary and the five app files. `word-counts.json` and the book index are rebuilt, so they stay out.

1. **Where.** `com.lhak.chinese-translator.backups`, beside the app's data folder, so deleting that folder leaves the copies. Each copy is also written to a second folder if the user chose one (`backupFolder` in `config.json`). A missing second folder is reported, never created: it may be an unmounted disk.
2. **When.** Shortly after launch and then daily while the app is open, only if a dictionary or the rules changed. `books.json` changes whenever the user reads, so it does not count. Also before every import and restore; without that copy, neither starts.
3. **How long.** The newest copy of each of the last 14 days, 8 weeks and 12 months that have one, and the 5 newest made before an import or a restore (changed on 2026-12-26, see the addendum). Periods without a copy do not count, so a long break deletes nothing.
4. **Damage.** A file that is not valid JSON is copied as it is and the copy's name says so. While one is damaged, no old copy is deleted: one of them may hold the only good version.
5. **Restore.** One dictionary or all of them, after a preview of the entries added, removed and changed. Everything is checked before a file is touched, and a failed write puts the earlier ones back. Restoring all removes the dictionaries created since. A dictionary the copy has damaged stays as it is today.
6. **Order.** A copy is made between the Dictionary Store's writes (`betweenWrites`) and a restore is a store operation (`restoreFiles`), so neither meets half an edit. Rust holds its own lock as well, since a page reload leaves the old command running.

Only a file whose name is exactly one the app gives is listed or deleted. The folder also holds the script's copies.

## Alternatives Considered

- **A copy after every edit.** Undo covers the last edits, and the folder would fill with near-identical copies.
- **The last 30 copies.** Simpler, but a mistake noticed months later would be gone from all of them.
- **Restoring through Import.** It keeps dictionaries created since, and is not all or nothing.
- **Restoring single entries.** Useful, but it needs a comparison screen; left for its own ticket.

## Consequences

- On a copy of the real data (140 dictionaries, release build), a backup took 0.13 s and 1 MB, a launch with nothing changed 0.05 s, and a preview 0.18 s. That is at most about 40 copies, or 40 MB.
- The settings files are in the ZIP but the app does not restore them; that is done by hand with the app closed.
- After restoring all, settings and books may name a dictionary that is gone. They are left alone, as for any missing file, and work again if it comes back.
- Import can still stop halfway, but now there is a copy from just before it.

## Addendum (2026-12-26): what the clean-up must not delete

Each rule of point 3 could delete a good copy just when it was needed. Three changes:

- **The copy a restore reads is never deleted by that restore**, in either folder. Every restore first makes a safety copy, so restoring one dictionary after another from a before-import copy deleted it at the fifth, and the sixth could not be restored.
- **The 5 newest made before an import and the 5 newest made before a restore are counted apart.** Sharing 5 places, a series of restores from a daily copy pushed out the before-import copy, the only one with what was added since that day.
- **Every daily or manual copy of the newest day stays until a later day has one.** Pressing "Back up now" right after a mistake deleted that morning's copy and kept the mistake.

That is up to 5 more files, and a few on the current day.

## Addendum (2026-12-31): a failed clean-up, and what starts a daily copy

- **A clean-up that fails never fails the copy.** It runs after the copy is written, but a folder that could not be listed then still returned an error, so an import or a restore was refused although its safety copy was there. Reproduced with a second folder that can be written to but not listed. The problem is now only logged, as for a single old copy that cannot be deleted, and the next clean-up tries again. A main folder that cannot be listed is still an error, since it is read before anything is copied.
- **The intentional marks, the appearance and the settings still start no daily copy.** Point 2 gave a reason for `books.json` only. `config.json` also records the last book opened, so it changes with reading too; the marks and the appearance change rarely. All of them are in every copy that is made, so a change to them is saved with the next change to a dictionary or a rule, or at once by "Back up now".
