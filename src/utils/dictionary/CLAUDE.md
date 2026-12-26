# src/utils/dictionary — Lookups and saved data

Rules for editing, the store, dictionary kinds and moves are in [`src/components/dictionary/CLAUDE.md`](../../components/dictionary/CLAUDE.md).

- **Check an assumption about saved data against the real app-data files, not fixtures or the bundled samples** (`src/dictionaries/characters.json` has 340 entries, production over 13,000). That covers an entry's shape, a rule keyed to a dictionary value (`NumberLiangFix` needs 两 to be `lưỡng`), and what a tightened parser will now reject: a value `fromRaw` rejects becomes its default at the next launch, silently. The default sandbox can read them; use `dangerouslyDisableSandbox` only after an EPERM.
- **An entry is a bare string (legacy) or an object** (`{translation, allowAsPatternVariable, semanticType?, …}`). A `typeof v === 'string'` filter drops nearly every proper noun without a word.
- **A listed id may be one the app refuses.** Rust's `validate_dictionary_id` is looser than `isValidDictionaryId` on purpose and must not tighten (ADR-060), so a listing can hold `properNouns copy`, a file duplicated in Finder. Refuse that id alone, never the batch it came in, or one such file leaves every dictionary unread. A loop that creates or loads something per listed id skips it first (`createMissingPatternHalves`).
- **There is no saved trie cache** (ADR-075): every trie is built from the JSON at load. `*.trie.json` files are orphans, but Rust still leaves the name out of listing and ZIP import.
- **Trie nodes carry only `allowAsPatternVariable` and `semanticType`.** Do not add `priority` or `allowedVariableTypes` back: a dictionary's priority is in `DictionaryManager.metadata`, and a pattern's is computed in Rust.

## What a key can match

The tokenizer and the phase order decide, not the entry form, which accepts any key.

- ASCII digits and Latin letters are semantic tokens (`isSemanticTokenType`), so a key may hold or start with them in any dictionary (`绝对战警2`, `X战警`, `T恤`). Phase 3 converts only Han numerals, so it never takes an ASCII digit from a key.
- Every other mark, full-width `２` and `Ⅱ` included, is punctuation and ends the lookup, unless a searched key itself holds punctuation (`乔斯-韦登`, `甲+乙`; ADR-112). Then the lookup reads through marks up to that key's length and the claim spans the mark. The chunker keeps an active proper noun's occurrence in one chunk, but not a `phrases` key's. The variable cache also stores such a name without its marks, as WASM reads it.
