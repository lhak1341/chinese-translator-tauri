# src/components/reader — where the rules are

The Reader's rules are in [`src/utils/reader/CLAUDE.md`](../../utils/reader/CLAUDE.md). Read it before editing here:

- `ReaderTab`: "The steps before the Reader mounts are timed", and "Timing or reproducing a Reader change" for the gate to run before committing.
- `BookReader`, `ReaderPanel`: "Windowed translation", "Clickable highlighting" and "Cross-panel sync". `BookReader` is memoized, so a prop must keep its identity (`src/components/CLAUDE.md`, "Testing these components").
- `ReaderBinding`, `BindingDialog`: "The binding is the authority".
