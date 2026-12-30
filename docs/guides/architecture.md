# System Architecture

What the source can't tell you quickly: what a text goes through, and which side of the IPC line each part is on.

---

## One text, two tabs

One engine, in Rust (`src-tauri/src/engine/`, ADR-121), translates everything. It is pure and holds no state between calls: dictionaries and a text in, finished Vietnamese and a list of spans out. Each request returns the readings asked for, the full translation and the character-only one.

1. `pieces.rs` cuts the text into pieces that no entry can split.
2. `split.rs` covers the pieces with entries, by the scoring rule: fewer entries, then the word counts, then the longer first entry.
3. `finish.rs` writes the text in one walk and records where each span landed.

The screens call it through `nativeCalls` (`src/utils/reader/ReaderEngine.ts`), which calls `translateWithIndex`:

| Tab            | Owner of the text                                                 | Panels                |
| -------------- | ----------------------------------------------------------------- | --------------------- |
| **Reader**     | `NativeWindowFiller`: the lines around the reader, as they scroll | `ReaderPanel.tsx`     |
| **Translator** | `NativeDocument`: the whole pasted text, a request at a time      | `NativeTextPanel.tsx` |

Both read an answer with `readNativeLines` (`NativeLines.ts`), so a fix to rows, entries or highlighting reaches both.

## The index

Rust keeps the dictionaries indexed. `useEngineIndex` (called once, in `App.jsx`) asks for a rebuild after every save of a dictionary and every change of the active list, and the answer carries a version number. A screen holds the version a line was made with, and translates it again when the number goes up. A rebuild that fails shows in `EngineIndexBanner`, in both tabs.

## Highlighting

An entry is named by its line and the UTF-16 range of Chinese it covers in the full reading, in every panel. Every place comes from the engine's spans; nothing is searched for in the output. So a click in one panel lights the same entry in the others, the character-only panel included. A wrong highlight is therefore either a wrong span (`bun run explain` shows them) or a fault in `NativeLines.ts`.

## Across the IPC line

**Rust `Option` serializes to `null`** over Tauri's IPC. The types in `src/types/NativeEngineTypes.ts` are written by hand from the Rust structs: change both.

---

## Related Guides

- [Development Guide](./development.md) - Development guidelines, logging, testing
- [Performance Guide](./performance.md) - Performance monitoring and optimization
- [Troubleshooting Guide](./troubleshooting.md) - Common issues and solutions
