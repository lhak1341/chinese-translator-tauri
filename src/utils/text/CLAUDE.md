# src/utils/text — Gotchas

What the engine writes (spacing, capitals, quotes) is `finish.rs`; its rules are in [`src-tauri/src/engine/CLAUDE.md`](../../../src-tauri/src/engine/CLAUDE.md). This folder holds searching and how a pattern is shown.

- **A search folds the text and the query with `foldForSearch`**, never `toLowerCase()` alone: a title from a macOS file name is NFD and typed text is NFC, so an accented title is never found. `foldDiacritics` is for a search that ignores accents (the dictionary picker).
