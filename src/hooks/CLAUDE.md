# src/hooks — where the rules are

The rules for these hooks are written beside the feature each one serves. Read the matching file before editing a hook.

- **Reader** (`useBookLines`, `useWindowedTranslation`, `useOutlineTranslations`): [`src/utils/reader/CLAUDE.md`](../utils/reader/CLAUDE.md), including the gate to run before changing what happens between opening a book and its text.
- **Reader scrolling and rows** (`useReaderPanels`, `useReaderPanel`, `useReadingAnchor`, `usePanelSync`, `useColumnMetrics`): [`src/utils/reader/panels/CLAUDE.md`](../utils/reader/panels/CLAUDE.md), and the gate above.
- **Book records and binding** (`useBookRecords`, `useActiveView`): [`src/utils/reader/records/CLAUDE.md`](../utils/reader/records/CLAUDE.md).
- **Every hook**: [`src/components/CLAUDE.md`](../components/CLAUDE.md), for hidden tabs, refs and dep arrays, store adapters and config (`useAppConfig`).
- **Engine, reload, streaming, highlighting** (`useTranslatorEngine`, `useForceReload`, `useReloadRetranslate`, `useAutoTranslateTrigger`, `useStreamingTranslation`, `useTranslationResults`, `useHighlightInteraction`, `useNativeTranslation`): [`src/components/translator/CLAUDE.md`](../components/translator/CLAUDE.md).
- **Hotkeys** (`useHotkeyHandler`, `useReaderCommands`): [`src/utils/ui/CLAUDE.md`](../utils/ui/CLAUDE.md).
- **Tests of any hook**: [`src/test/CLAUDE.md`](../test/CLAUDE.md).
- **Dictionary** (`useDictionaryCRUD`, `useDictionaryEntryFilter`, `useEntryEditAndMove`, `useContextMenu`, `useMoveTargetDictionaries`, `useEngineIndex`): [`src/components/dictionary/CLAUDE.md`](../components/dictionary/CLAUDE.md).
- **Transform rules** (`useTransformRules`): [`src/components/rules/CLAUDE.md`](../components/rules/CLAUDE.md), "Saving".
- **App files** (`useAppFile`): [`src/utils/CLAUDE.md`](../utils/CLAUDE.md), "State has one owner".
