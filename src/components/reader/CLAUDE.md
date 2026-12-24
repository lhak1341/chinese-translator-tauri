# src/components/reader — where the rules are

The Reader's rules are in [`src/utils/reader/CLAUDE.md`](../../utils/reader/CLAUDE.md), with [`panels/`](../../utils/reader/panels/CLAUDE.md) and [`records/`](../../utils/reader/records/CLAUDE.md) beside it. Read these before editing here:

- `ReaderTab`: "The steps before the Reader mounts are timed", and "Timing or reproducing a Reader change" for the gate to run before committing.
- `BookReader`, `ReaderPanel`: "Windowed translation" and "Clickable highlighting", and all of `panels/`.
- `BookReader` is memoized and reads no binding context (#108, #116) and no dictionary data: its hooks take the Dictionary Store's stable `useDictionaryActions()`, and what renders dictionaries (the Candidate finder's adder and dismissals) is read inside `CandidateFinderPanel` (ADR-117 addendum; `BookReader.dictionaryWrites.test.tsx`). `ReaderTab` re-renders on every config write, and a reopen makes several around the Reader's mount, so every prop `ReaderTab` passes it keeps its identity across those re-renders (pinned in `ReaderTab.openBook.test.tsx`); one built inline in the JSX re-renders the whole Reader on each.
- `ReaderBinding`, `BindingDialog`: "The binding is the authority" in `records/`.
