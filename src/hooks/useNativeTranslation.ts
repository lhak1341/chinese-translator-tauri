import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';
import { appConfigFile, DEFAULT_APP_CONFIG } from '../utils/appConfig';
import { extractErrorMessage } from '../utils/errorHelpers';
import { HIGHLIGHT_SCROLL_DELAY_MS, scrollToCenter } from '../utils/highlighting/ScrollHelpers';
import {
  mapOriginalSelection,
  mapReaderSelection,
  type SelectionMapper,
} from '../utils/highlighting/SelectionMapping';
import { logger } from '../utils/logger';
import { NativeDocument, type NativeDocumentSnapshot } from '../utils/NativeDocument';
import type { NativeEntry } from '../utils/reader/NativeLines';
import type { Panel } from '../utils/reader/PanelRows';
import { nativeCalls, type WhatWon } from '../utils/reader/ReaderEngine';
import { entryKey } from '../utils/reader/ReaderHighlight';
import toast from '../utils/toast';
import { validateTranslationInput } from '../utils/TranslationInputValidator';
import { holdTopLine, topLineOf, type TopLine } from '../utils/ui/TopLine';
import { useAppFile } from './useAppFile';
import { useEngineIndexVersion } from './useEngineIndexVersion';
import type { TranslatePreview } from './useFullTranslationPreview';

const PANELS = ['original', 'translation', 'characterOnly'] as const satisfies readonly Panel[];

export interface UseNativeTranslationOptions {
  /** The Translator's input. */
  text: string;
  /** Whether the Translator is the visible tab. */
  isActive: boolean;
  /** The three panels' scrollers, whichever engine fills them. */
  originalTextRef: RefObject<HTMLElement | null>;
  translationTextRef: RefObject<HTMLElement | null>;
  characterOnlyTextRef: RefObject<HTMLElement | null>;
  /** The whole text is translated, in this many ms. Must be stable. */
  onTranslated: (ms: number) => void;
}

/** What the three panels draw. */
export interface NativeTextView extends Pick<NativeDocumentSnapshot, 'lines' | 'translated'> {
  highlight: NativeEntry | null;
  /** Stable. */
  onEntryClick: (entry: NativeEntry, panel: Panel) => void;
}

export interface NativeTranslationState {
  /** The Translator is on the native engine: today's must not be asked for its text. */
  isOn: boolean;
  /** `null` while the setting is off. */
  view: NativeTextView | null;
  isTranslating: boolean;
  stop: () => void;
  /** Call before setting the input: the same text again goes on where it was stopped or failed. */
  translateAgain: (text: string) => void;
  /** For `useSelectionMapper`. */
  mapSelection: SelectionMapper;
  /** For `useDictionaryModals`; both `undefined` while the setting is off. */
  preview: TranslatePreview | undefined;
  whatWon: WhatWon | undefined;
}

/**
 * The Translator tab on the native engine (`config.translator.nativeEngine`, #170): its text
 * (`NativeDocument`), the lit entry, and what an Add needs. Lines, entries and selections are the
 * Reader's (`NativeLines.ts`), with a line of the input for a line of the book.
 *
 * **A change of the setting is taken up when the tab is shown.** It is made in another tab, where
 * today's engine refuses the Translator's calls, so turning it off there would leave the text
 * untranslated.
 *
 * The lit entry is kept over a dictionary edit, and lights whatever holds its characters then
 * (`isSameHighlight`). It belongs to one text. The top line of each panel stays where it is while
 * translations land; a new text starts at the top.
 */
export function useNativeTranslation({
  text,
  isActive,
  originalTextRef,
  translationTextRef,
  characterOnlyTextRef,
  onTranslated,
}: UseNativeTranslationOptions): NativeTranslationState {
  const saved = useAppFile(appConfigFile, ({ value }) => value?.translator.nativeEngine);
  const isUnreadable = useAppFile(appConfigFile, ({ status }) => status === 'unreadable');
  const [taken, setTaken] = useState<boolean | null>(null);
  // While config is read again, or once it cannot be, the last answer stands; with none, an
  // unreadable config means the default, as in `useAppConfig`.
  const wanted =
    saved ?? taken ?? (isUnreadable ? DEFAULT_APP_CONFIG.translator.nativeEngine : null);
  if (isActive && wanted !== taken) setTaken(wanted);
  const isOn = taken ?? false;

  const indexVersion = useEngineIndexVersion(isOn);
  const problem = useMemo(
    () => (isOn && text ? validateTranslationInput(text).error : undefined),
    [isOn, text]
  );
  useEffect(() => {
    if (problem) toast.error(problem);
  }, [problem, text]);

  const [scrollers] = useState(() => ({
    original: originalTextRef,
    translation: translationTextRef,
    characterOnly: characterOnlyTextRef,
  }));
  const [store] = useState(
    () =>
      new NativeDocument({
        translateWindow: nativeCalls.translateWindow,
        topLine: () => topLineOf(scrollers.translation.current)?.index ?? 0,
        onTranslated,
        onFailed: (cause) => {
          logger.error('Translation failed:', cause);
          toast.error(`Translation error: ${extractErrorMessage(cause)}`);
        },
      })
  );

  // Where each panel is before a landing is drawn; the layout effect below puts it back.
  const held = useRef<(TopLine | null)[] | null>(null);
  const subscribe = useCallback(
    (redraw: () => void) =>
      store.subscribe(() => {
        held.current ??= PANELS.map((panel) => topLineOf(scrollers[panel].current));
        redraw();
      }),
    [store, scrollers]
  );
  const { lines, translated, isTranslating } = useSyncExternalStore(subscribe, store.getSnapshot);
  const drawnLines = useRef(lines);
  useLayoutEffect(() => {
    const isNewText = drawnLines.current !== lines;
    drawnLines.current = lines;
    PANELS.forEach((panel, at) => {
      const scroller = scrollers[panel].current;
      if (!isNewText) holdTopLine(scroller, held.current?.[at] ?? null);
      else if (scroller) scroller.scrollTop = 0;
    });
    held.current = null;
    // After every draw: a run ended and begun at once draws the same values, and a place kept from
    // then would undo the user's scrolling at the next landing.
  });

  useEffect(() => () => store.close(), [store]);
  useEffect(() => {
    store.update({
      text: isOn ? text : '',
      indexVersion,
      isEnabled: isOn && isActive && indexVersion > 0 && problem === undefined,
    });
  }, [store, isOn, text, indexVersion, isActive, problem]);

  // `lines` is what the entry was lit in: it is the same array only while the text is.
  const [lit, setLit] = useState<{ entry: NativeEntry; lines: readonly string[] } | null>(null);
  const highlight = lit?.lines === lines ? lit.entry : null;
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(scrollTimer.current), []);
  const onEntryClick = useCallback(
    (entry: NativeEntry, clicked: Panel): void => {
      setLit({ entry, lines: store.getSnapshot().lines });
      clearTimeout(scrollTimer.current);
      scrollTimer.current = setTimeout(() => {
        const selector = `[data-index="${entry.line}"] [data-entry="${entryKey(entry)}"]`;
        for (const panel of PANELS) {
          if (panel !== clicked) scrollToCenter(scrollers[panel].current?.querySelector(selector));
        }
      }, HIGHLIGHT_SCROLL_DELAY_MS);
    },
    [store, scrollers]
  );

  const mapSelection = useCallback<SelectionMapper>(
    (range) => {
      const { lines: texts, translated: made } = store.getSnapshot();
      const row = (index: number) => ({
        text: texts[index],
        segments: made[index]?.rows.original.runs,
      });
      const mapping = mapReaderSelection(range, scrollers.translation.current, row);
      return mapping.kind === 'unmapped'
        ? mapOriginalSelection(range, scrollers.original.current, row)
        : mapping;
    },
    [store, scrollers]
  );

  const view = useMemo(
    () => (isOn ? { lines, translated, highlight, onEntryClick } : null),
    [isOn, lines, translated, highlight, onEntryClick]
  );
  const preview = useMemo(
    () => (isOn ? nativeCalls.previewAt(indexVersion) : undefined),
    [isOn, indexVersion]
  );

  return {
    isOn,
    view,
    isTranslating,
    stop: store.stop,
    translateAgain: store.resume,
    mapSelection,
    preview,
    whatWon: isOn ? nativeCalls.whatWon : undefined,
  };
}
