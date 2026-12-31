# src/utils/dictionary — Lookups and saved data

Rules for editing, the store, dictionary kinds and moves are in [`src/components/dictionary/CLAUDE.md`](../../components/dictionary/CLAUDE.md).

- **Check an assumption about saved data against the real app-data files, not fixtures** (the production `characters` holds over 13,000 entries). That covers an entry's shape, a rule keyed to a dictionary value (`TAEL_ENTRY` in `split.rs` needs 两 to be `lưỡng`), and what a tightened parser will now reject: a value `fromRaw` rejects becomes its default at the next launch, silently. The default sandbox can read them; use `dangerouslyDisableSandbox` only after an EPERM.
- **An entry is a bare string (legacy) or an object** (`{translation, allowAsPatternVariable, semanticType?, …}`). A `typeof v === 'string'` filter drops nearly every proper noun without a word.
- **A listed id may be one the app refuses.** Rust's `validate_dictionary_id` is looser than `isValidDictionaryId` on purpose and must not tighten (ADR-060), so a listing can hold `properNouns copy`, a file duplicated in Finder. Refuse that id alone, never the batch it came in, or one such file leaves every dictionary unread. A loop that creates or loads something per listed id skips it first (`createMissingPatternHalves`).
- **`*.trie.json` files are orphans** (ADR-075): Rust leaves the name out of listing and ZIP import.

## What a key can match

The engine's pieces decide, not the entry form, which accepts any key.

- ASCII digits and Latin letters are pieces like a Han character, so a key may hold or start with them in any dictionary (`绝对战警2`, `X战警`, `T恤`). A run is held whole or not at all (`绝对战警2` is not in `绝对战警23`). Only Han numerals convert to a number, so an ASCII digit is never taken from a key.
- The engine puts the text it reads in NFC but not the keys, so `sanitizeDictionaryEntry` saves a source in NFC. So a saved key can differ from the text typed or selected: before comparing the two, put that text through the same function (`findExistingEntry`) or in NFC, its offsets included (`isOfThisPlace`). An imported key in another form (U+F90A for 金) never matches.
- A mark, full-width `２` and `Ⅱ` included, cuts the text for a phrase. A name can hold one (`乔斯-韦登`, `甲+乙`; ADR-112).
