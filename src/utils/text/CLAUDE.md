# src/utils/text — Gotchas

Formatting, punctuation, quotes and chunking. Engine-side rules (phase order, token positions, the character-only pass) are in [`../CLAUDE.md`](../CLAUDE.md).

## Where the passes live

- **The formatting passes live in `src/utils/text/FormattingPasses.ts`, not on `TranslationEngine`**: `cleanupFormatting`, `applySmartCapitalization`, `capitalizeFirstLetter`, `applyCharOnlySupplements` and the per-mode finishing entry points (`finishFullText`, `cleanFullText`, `finishCharOnlyText`; GLOSSARY.md "TextFinishing") are pure functions; test them with plain inputs (no engine boot). The engine passes the punctuation dictionary scan (`DictionaryManager.translatePunctuationText`) and `this.properNounTranslations` and owns only the call ORDER, except the Full Translation tail whose order lives in `text/FullTextAssembly.ts` with its twin `CharOnlyAssembly.ts`. `applyCharOnlySupplements` is a third capitalization rule set, kept separate on purpose: it reads the finished text, `applySmartCapitalization` reads each chunk's `startedBy`, and the two modes share no input shape.
- **`cleanupFormatting()` cannot move to WASM.** It starts with the whole punctuation dictionary, through the injected `translatePunctuation` scan (`DictionaryManager.translatePunctuationText`, which chunk punctuation uses too), over unprotected text only. Space-after-punctuation, colon-quote handling and the `capitalizeStart` rule follow. It is the one post-assembly cleanup in `postProcess()`; do not duplicate its logic elsewhere.
- **`translatePunctuation` runs twice per chunk, and `translatedPunctuation` is always derived from `chunk.punctuation`, never from itself**: once in its batch, then again in `assembleFullText` for cross-chunk comma spacing. Applying the dictionary to its own output would chain entries, and the final text would differ from the preview (`……→…`). Do not read `translatedPunctuation` as the dictionary's input, and do not preset it: it is overwritten. The scan is one pass, longest key first. Pinned by the two-pass block in `ChunkPostProcessor.test.js`.

- **Only the caller that owns the start of the text passes `capitalizeStart: true`** (`finishCharOnlyText`). `postProcess` runs once per chunk and passes `false`, or every chunk would start with a capital.
- **A whitespace regex on assembled text must keep `\n`**: `[ \t]+` or `[^\S\r\n]+`, never `\s+`, which drops a paragraph break beside a quote or a mark. To swallow a break optionally, use an empty alternative, `(\r?\n|)`, not `?`, which puts `undefined` in the replacement.

## Searching

- **A search folds the text and the query with `foldForSearch`**, never `toLowerCase()` alone: a title from a macOS file name is NFD and typed text is NFC, so an accented title is never found. `foldDiacritics` is for a search that ignores accents (the dictionary picker).

## Copies that must move together

- **Spacing:** `needsSpace()` (`TextAssembly.js`, 11 rules; fixture `test-fixtures/text-assembly-parity.json`) and `needsSpaceCharOnly()` (`CharOnlySpacing.ts`), which decides from the untranslated tokens and has its own test.
- **Quotes:** `QUOTE_CATEGORIES` (`QuoteProcessor.ts`) feeds `PunctuationProcessor`, but `capitalizationRules` in `FormattingPasses.ts` is updated by hand. Never copy the set: a hand-made regex missed the curly closing quotes.

## A mark's role depends on its neighbours

The tokenizer types every code point that is not Han, an ASCII letter, an ASCII digit or whitespace as `punctuation` (`+`, `★` and `é` included; `isPunctuationChar`), and one punctuation field holds several marks. So a spacing or cleanup rule allowlists what it acts on (a denylist silently admits every new mark), checks both neighbours of a mark with two roles, and reads the whole field, not its first or last character. A wrong split desyncs every later highlight.

- Add a space after a Chinese character only when the next token is `chinese_char`, `latin_word`, `TokenType.NUMBER` or an opening mark. The letter/digit rule matches `\p{L}`; its old exclusion list missed `!?:;` and closing quotes (`"2,700!"` → `"2,700 !"`).
- `.` is a decimal point only with digits on BOTH sides (excluding just a following `\d` lost the space in `...rồi.5 người`), and also an initialism's dot (`S.W.A.T.`); `’` between letters is an apostrophe (`Thori’dal`). The char-only capitalize-after-punctuation regex needs `[^\p{L}\d]*`, not `\P{L}*`, or `1.75 mét` capitalizes `mét`.
- Quote rules look for a closing+opening PAIR (`”《`, `！”“`). In `PunctuationProcessor.processSequence`, `needsTrailingSpace` needs `!endsWithOpeningQuote`, and the space-between-quotes branch gates on any non-space prefix before the trailing opening quotes, not on `CLOSING_PUNCT.includes(result[0])`. The char-only capitalize regex must allow a closing quote before the space (`!” “x`).
- The closing-quote class is derived from `QUOTE_CATEGORIES.CLOSING` (`FormattingPasses.ts`); hand-typed copies once lost `’`.
- Full Translation's cleanup still needs the punctuation scan, because `～` stays inside a chunk's text (measured over the library, 2026-11-24).
- **`「` (U+300C) is not an opening quote**: `QuoteProcessor.isOpeningQuote('「')` returns false, so `fixAngleQuotePositioning` skips it. That function fires for `《`, `〈` and curly quotes, and uses `chunk.translatedPunctuation || fallback` so dictionary mappings (`《→«`) survive. It never writes `startedBy`: for every quote-only chunk, `applySmartCapitalization`'s walk-back reads the sentence-start context from that chunk's own `startedBy`.

## Names and chunks

- **A rule that could change a name's characters belongs in `cleanupFormatting`, through `replaceUnprotected`.** `postProcess` passes proper-noun spans as `protectedRanges`, and nothing but capitalization may change inside one. A pass over the joined text (`finishFullText`, `cleanFullText`) sees no spans: letter/digit spacing ran there once and split `5th Avenue` into `5 th Avenue`, highlight included.
- **Separate empty-content chunks come from leading punctuation, not mid-text punctuation.** The JS chunker's char-loop flushes only when a content char follows accumulated punctuation, or at end of input — mid-text punctuation merges onto the still-open preceding chunk. `chunkText('道：「说')` yields `[{content:"道", punctuation:"：「", startedBy:"start"}, {content:"说", punctuation:"", startedBy:"：「"}]`. Leading punctuation (`《标题》内容`) is what produces `{content:"", punctuation:"《", startedBy:"start"}`. A run of empty chunks needs whitespace between the marks (`《 “你`); adjacent marks (`《“你`) merge into one chunk. `applySmartCapitalization` carries sentence-start context back through the whole run, not one hop. Verified against `TextChunker.chunkText()`; re-verify there before changing the examples.
