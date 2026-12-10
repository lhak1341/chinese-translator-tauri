# src/hooks — where the rules are

The rules for these hooks are written beside the feature each one serves. Read the matching file before editing a hook.

- **Reader** (`useBookLines`, `useWindowedTranslation`, `useOutlineTranslations`, `useReaderPanels`, `useReadingAnchor`, `usePanelSync`, `useColumnMetrics`, `useActiveView`): [`src/utils/reader/CLAUDE.md`](../utils/reader/CLAUDE.md), including the gate to run before changing what happens between opening a book and its text.
- **Engine, streaming, highlighting, hotkeys, config** (`useTranslatorEngine`, `useForceReload`, `useStreamingTranslation`, `useTranslationResults`, `useHighlightInteraction`, `useHotkeyHandler`, `useAppConfig`): [`src/components/CLAUDE.md`](../components/CLAUDE.md). Its sections on hidden tabs, refs and dep arrays, and store adapters apply to every hook here.
- **Dictionary** (`useDictionaryCRUD`, `useDictionaryEntryFilter`, `useEntryEditAndMove`, `useContextMenu`, `useMoveTargetDictionaries`): [`src/components/dictionary/CLAUDE.md`](../components/dictionary/CLAUDE.md).
- **Transform rules** (`useTransformRules`): [`src/components/rules/CLAUDE.md`](../components/rules/CLAUDE.md), "Saving".
- **App files** (`useAppFile`): [`src/utils/CLAUDE.md`](../utils/CLAUDE.md) §5.
