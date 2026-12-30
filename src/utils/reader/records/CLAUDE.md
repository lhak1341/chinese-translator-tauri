# src/utils/reader/records — Gotchas

Book records and the binding. What runs between opening a book and its text is in [`../CLAUDE.md`](../CLAUDE.md), with the gate to run after changing the binding's apply.

## A name or a fingerprint does not say the text is the same

The file name is reused (a file replaced on disk, another library folder), and the fingerprint covers only the size and the first 64 KB: it finds the record, not the content. Before reusing anything made from a book's text, compare folder, name, size and modified time, as `isSameFile` in `BookOpening.ts` does; matching on the name showed the old text for a new file (ADR-118 addendum). A test of such reuse changes the text and keeps the fingerprint.

## A required field added to a shared type

A new `BookRecord` field needs the type, a default in `emptyBookRecord` and a repair in `validateBookRecord`; `tsc` fails until all three are there (one schema deriving them was declined, ADR-054). No tool decides whether it is one of the reader's answers: if so, add it to `READER_ANSWER_FIELDS`, to both `ANSWER_SAMPLES` (`BookRecordsBackend.test.ts`, `ReconcileLibrary.test.ts`) and to `BookRecord.test.ts`'s empty-record check. Tests build records with `makeBookRecord`, except `BookRecordValidation.test.ts`'s `rawRecord`, which is malformed on purpose. Mocked backend returns are partial literals `tsc` never sees: give them every field the code under test reads.

## Records read after a write must be read settled

Every write to `books.json` queues in `transformRecords(fn)`. A read that must see one already queued uses `readSettledRecords()`; `loadBookRecords()` is a snapshot nothing is saved from. A view that stays current uses `useAppFile(bookRecordsFile, select)` and selects only what is on screen. One read interface naming the freshness is parked until a second caller needs a settled read; it would go in `createAppFile`.

## The binding is the authority; the config keys it writes are a cache

Applying a binding may fail and the book still opens, with config naming the previous novel's dictionaries. With a book open:

- **The active fiction dictionary** is `boundFictionDictionary`, never config and never the recorded `binding`, whose dictionary may be gone.
- **What an Add targets**, in every tab, comes from `loadQuickAddView()`; a screen showing it uses `useActiveView` or `configurationBindingView`.
- **The non-fiction dictionaries** are the record's `dictionarySet`, or `DEFAULT_DICTIONARY_SET` for `null`. `BookBindingStore` saves them by a config subscription that lives only while the book's answers are applied, so a new writer of `activeProperNouns` needs no wiring. Tests creating several stores close each with `announceClosedBook`.
- **The store's copy of the set is the newer one only while that subscription runs.** A rename reaches both (`answersAfterRename`), but after a failed apply "keep them" reaches the record alone, so anything that applies the set takes it from `answersNow`, never from `openSet`.

## The book index's validity key is the record's `encodingLabel`

Fill it only from the `encoding.label` the open returned, which `index_open_book` also stores. Any other source makes every sidecar read stale and rebuild on every run, with no error.
