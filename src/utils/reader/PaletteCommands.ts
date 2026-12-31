import type { ReaderActionId, ReaderActions } from './ReaderActions';
import type { QuickAddSource } from '../highlighting/SelectionMapping';
import { takesSource } from '../ui/HotkeyDispatchTable';
import { foldForSearch } from '../text/foldForSearch';

/** Also searched, so typing a group's name lists that group. */
export type PaletteGroup = 'Navigate' | 'Dictionaries' | 'Add entry' | 'Books';

export interface PaletteCommand {
  id: string;
  label: string;
  /** The action's shortcut, since the palette is also where shortcuts are discovered. One spelling
   * for every platform ("Cmd/Ctrl+B"): it beats a platform sniff that can be wrong. */
  hint?: string;
  group: PaletteGroup;
  /** What a reader might type instead of the label's words ("toc" for the chapter outline). */
  keywords?: readonly string[];
  /** Unset on the Books group, whose rows are the palette's own: an action id is a hotkey action
   * type, and these have no key. */
  action?: ReaderActionId;
  run: () => void;
}

export interface PaletteBook {
  fileName: string;
  title: string;
}

/** What the open book's palette takes from the shelf (GLOSSARY.md "Reader Commands"). */
export interface ShelfNavigation {
  /** Every book on the shelf, including the open one. */
  books: readonly PaletteBook[];
  /** Opens it as a shelf click does, with its binding applied. */
  switchBook: (fileName: string) => void;
  /** Shows the encoding choice for the open book. */
  reopenWithEncoding: () => void;
}

export interface BuildPaletteCommandsInput {
  /** Every book on the shelf, including the open one. */
  books: readonly PaletteBook[];
  /** Left out of the switch rows: its own would do nothing. */
  currentFileName: string;
  actions: ReaderActions;
  /** What an Add row starts from (`resolveQuickAddSource`), resolved as the palette opened:
   * focusing its search collapses the selection. */
  source: QuickAddSource;
  /** Called instead of an Add row's action when `source` is a refusal. */
  onRefused: (reason: string) => void;
  onSwitchBook: (fileName: string) => void;
  onReopenWithEncoding: () => void;
  onEditOmissions: (seed: string) => void;
}

/** In display order. */
const ACTION_ROWS: ReadonlyArray<Omit<PaletteCommand, 'run'> & { action: ReaderActionId }> = [
  {
    id: 'jump-to-chapter',
    label: 'Jump to chapter',
    hint: 'Cmd/Ctrl+G',
    group: 'Navigate',
    keywords: ['outline', 'toc', 'contents', 'table'],
    action: 'openChapterOutline',
  },
  {
    id: 'previous-chapter',
    label: 'Previous chapter',
    hint: '[',
    group: 'Navigate',
    keywords: ['back'],
    action: 'previousChapter',
  },
  {
    id: 'next-chapter',
    label: 'Next chapter',
    hint: ']',
    group: 'Navigate',
    keywords: ['forward'],
    action: 'nextChapter',
  },
  {
    id: 'bind-dictionaries',
    label: 'Bind dictionaries for this book',
    hint: 'Cmd/Ctrl+B',
    group: 'Dictionaries',
    keywords: ['fiction', 'binding'],
    action: 'bindDictionaries',
  },
  {
    id: 'reload-dictionaries',
    label: 'Reload dictionaries',
    hint: 'Cmd/Ctrl+R',
    group: 'Dictionaries',
    keywords: ['refresh', 'engine'],
    action: 'reloadDictionary',
  },
  {
    id: 'add-character',
    label: 'Add to Characters',
    hint: 'Cmd/Ctrl+1',
    group: 'Add entry',
    keywords: ['selection', 'entry'],
    action: 'quickAddCharacter',
  },
  {
    id: 'add-phrase',
    label: 'Add to Phrases',
    hint: 'Cmd/Ctrl+2',
    group: 'Add entry',
    keywords: ['selection', 'entry'],
    action: 'quickAddPhrase',
  },
  {
    id: 'add-proper-noun',
    label: 'Add to Proper Nouns',
    hint: 'Cmd/Ctrl+3',
    group: 'Add entry',
    keywords: ['selection', 'entry', 'name'],
    action: 'quickAddProperNoun',
  },
  {
    id: 'add-pattern',
    label: 'Add to Patterns',
    hint: 'Cmd/Ctrl+4',
    group: 'Add entry',
    keywords: ['selection', 'entry'],
    action: 'quickAddPattern',
  },
  {
    id: 'add-fiction-proper-noun',
    label: "Add to this fiction's Proper Nouns",
    hint: 'Cmd/Ctrl+5',
    group: 'Add entry',
    keywords: ['selection', 'entry', 'name', 'bound'],
    action: 'quickAddCustomProperNoun',
  },
  {
    id: 'add-fiction-structural-pattern',
    label: "Add to this fiction's Structural Patterns",
    hint: 'Cmd/Ctrl+6',
    group: 'Add entry',
    keywords: ['selection', 'entry', 'bound'],
    action: 'quickAddCustomStructuralPattern',
  },
];

export function buildPaletteCommands({
  books,
  currentFileName,
  actions,
  source,
  onRefused,
  onSwitchBook,
  onReopenWithEncoding,
  onEditOmissions,
}: BuildPaletteCommandsInput): PaletteCommand[] {
  const commands: PaletteCommand[] = ACTION_ROWS.map((row) => ({
    ...row,
    // The hotkey hook asks `takesSource` too, so a row and its key start from the same text.
    run: () => {
      if (!takesSource(row.action)) {
        void actions[row.action]();
        return;
      }
      if (source.kind === 'refused') {
        onRefused(source.reason);
        return;
      }
      void actions[row.action](source.text, source.place);
    },
  }));

  // For a book that decoded with confidence but wrongly.
  commands.push({
    id: 'reopen-with-encoding',
    label: 'Reopen with a different encoding…',
    group: 'Books',
    keywords: ['encoding', 'charset', 'mojibake', 'gbk', 'utf-8', 'big5'],
    run: onReopenWithEncoding,
  });

  // So a selected stretch of branding lands in the box. A refused selection seeds nothing.
  commands.push({
    id: 'edit-omissions',
    label: 'Omitted text…',
    group: 'Books',
    keywords: ['hide', 'omit', 'remove', 'junk', 'watermark', 'branding', 'source'],
    run: () => onEditOmissions(source.kind === 'source' ? source.text : ''),
  });

  for (const book of books) {
    if (book.fileName === currentFileName) continue;
    commands.push({
      id: `switch-book:${book.fileName}`,
      label: `Switch to ${book.title}`,
      group: 'Books',
      run: () => onSwitchBook(book.fileName),
    });
  }

  return commands;
}

function haystack(command: PaletteCommand): string {
  return foldForSearch([command.label, command.group, ...(command.keywords ?? [])].join(' '));
}

/** Every word of the query has to be somewhere in the row, in any order. */
export function filterPaletteCommands(
  commands: readonly PaletteCommand[],
  query: string
): PaletteCommand[] {
  const tokens = foldForSearch(query.trim()).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...commands];
  return commands.filter((command) => {
    const text = haystack(command);
    return tokens.every((token) => text.includes(token));
  });
}
