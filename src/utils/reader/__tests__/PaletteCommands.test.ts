import { describe, it, expect, vi } from 'vitest';
import { matchHotkey } from '../../ui/HotkeyDispatchTable';
import { buildPaletteCommands, filterPaletteCommands } from '../PaletteCommands';
import type { ReaderActions } from '../ReaderActions';
import type { QuickAddSource } from '../../highlighting/SelectionMapping';

function actions(overrides: Partial<ReaderActions> = {}): ReaderActions {
  return {
    openChapterOutline: vi.fn(),
    previousChapter: vi.fn(),
    nextChapter: vi.fn(),
    bindDictionaries: vi.fn(),
    reloadDictionary: vi.fn(),
    quickAddCharacter: vi.fn(),
    quickAddPhrase: vi.fn(),
    quickAddProperNoun: vi.fn(),
    quickAddPattern: vi.fn(),
    quickAddCustomProperNoun: vi.fn(),
    quickAddCustomStructuralPattern: vi.fn(),
    openCommandPalette: vi.fn(),
    pageDown: vi.fn(),
    pageUp: vi.fn(),
    ...overrides,
  };
}

function build(overrides: Partial<Parameters<typeof buildPaletteCommands>[0]> = {}) {
  return buildPaletteCommands({
    books,
    currentFileName: 'open.txt',
    actions: actions(),
    source: { kind: 'source', text: '' },
    onRefused: vi.fn(),
    onSwitchBook: vi.fn(),
    onReopenWithEncoding: vi.fn(),
    onEditOmissions: vi.fn(),
    ...overrides,
  });
}

const books = [
  { fileName: 'open.txt', title: 'The Open Book' },
  { fileName: 'other.txt', title: 'Another Novel' },
  { fileName: 'third.txt', title: 'Third Story' },
];

describe('buildPaletteCommands', () => {
  it("the Omitted text row opens the dialog seeded with the palette's source", () => {
    const onEditOmissions = vi.fn();
    const row = (source: QuickAddSource) =>
      build({ books: [], source, onEditOmissions }).find((c) => c.id === 'edit-omissions');

    row({ kind: 'source', text: '@黄色小说/class12/1.html' })?.run();
    row({ kind: 'refused', reason: 'Selection spans more than one line' })?.run();

    expect(onEditOmissions.mock.calls).toEqual([['@黄色小说/class12/1.html'], ['']]);
  });

  it('offers every action the ticket names', () => {
    const commands = build();
    const ids = commands.map((command) => command.id);
    expect(ids).toContain('jump-to-chapter');
    expect(ids).toContain('bind-dictionaries');
    expect(ids).toContain('reload-dictionaries');
    expect(ids).toContain('add-proper-noun');
    expect(ids).toContain('switch-book:other.txt');
  });

  it('shows each row its direct shortcut, and none for rows that have no binding', () => {
    const commands = build();
    const hintFor = (id: string) => commands.find((command) => command.id === id)?.hint;
    expect(hintFor('jump-to-chapter')).toBe('Cmd/Ctrl+G');
    expect(hintFor('previous-chapter')).toBe('[');
    expect(hintFor('next-chapter')).toBe(']');
    expect(hintFor('bind-dictionaries')).toBe('Cmd/Ctrl+B');
    expect(hintFor('reload-dictionaries')).toBe('Cmd/Ctrl+R');
    expect(hintFor('add-character')).toBe('Cmd/Ctrl+1');
    expect(hintFor('switch-book:other.txt')).toBeUndefined();
  });

  it('leaves the open book out of the switch-book rows', () => {
    const commands = build();
    const switchIds = commands.filter((c) => c.id.startsWith('switch-book:')).map((c) => c.id);
    expect(switchIds).toEqual(['switch-book:other.txt', 'switch-book:third.txt']);
  });

  it('runs the action the row names', () => {
    const reloadDictionary = vi.fn();
    const onSwitchBook = vi.fn();
    const commands = build({ actions: actions({ reloadDictionary }), onSwitchBook });
    commands.find((command) => command.id === 'reload-dictionaries')?.run();
    commands.find((command) => command.id === 'switch-book:third.txt')?.run();
    expect(reloadDictionary).toHaveBeenCalledTimes(1);
    expect(onSwitchBook).toHaveBeenCalledWith('third.txt');
  });

  it.each(
    build()
      .filter((command) => command.action)
      .map((command) => command.id)
  )('%s runs its own action and no other', (id) => {
    const spies = actions();
    const row = build({ actions: spies }).find((command) => command.id === id);
    row?.run();
    const called = Object.entries(spies)
      .filter(([, spy]) => vi.mocked(spy).mock.calls.length > 0)
      .map(([name]) => name);
    expect(called).toEqual([row?.action]);
  });

  it('hands an Add row the source it was built with', () => {
    const quickAddCharacter = vi.fn();
    const commands = build({
      actions: actions({ quickAddCharacter }),
      source: { kind: 'source', text: '萧炎' },
    });
    commands.find((command) => command.id === 'add-character')?.run();
    expect(quickAddCharacter).toHaveBeenCalledWith('萧炎', undefined);
  });

  it('hands an Add row the place its source was selected at', () => {
    const quickAddCharacter = vi.fn();
    const place = { text: '说萧炎', start: 1, end: 3 };
    const commands = build({
      actions: actions({ quickAddCharacter }),
      source: { kind: 'source', text: '萧炎', place },
    });
    commands.find((command) => command.id === 'add-character')?.run();
    expect(quickAddCharacter).toHaveBeenCalledWith('萧炎', place);
  });

  it('hands a non-Add row no text, as its hotkey does', () => {
    const reloadDictionary = vi.fn();
    const commands = build({
      actions: actions({ reloadDictionary }),
      source: { kind: 'source', text: '萧炎' },
    });
    commands.find((command) => command.id === 'reload-dictionaries')?.run();
    expect(reloadDictionary).toHaveBeenCalledWith();
  });

  it('a refused source stops the Add rows, and only them', () => {
    const quickAddCharacter = vi.fn();
    const nextChapter = vi.fn();
    const onRefused = vi.fn();
    const commands = build({
      actions: actions({ quickAddCharacter, nextChapter }),
      source: { kind: 'refused', reason: 'two lines' },
      onRefused,
    });
    commands.find((command) => command.id === 'add-character')?.run();
    expect(onRefused).toHaveBeenCalledWith('two lines');
    expect(quickAddCharacter).not.toHaveBeenCalled();
    commands.find((command) => command.action === 'nextChapter')?.run();
    expect(nextChapter).toHaveBeenCalledTimes(1);
  });

  it('offers reopening the open book with another encoding, as a row of its own', () => {
    // Its own row, not a named action: an action id is a hotkey action type, and this has
    // no key. It acts on the open book, so it sits with the book rows.
    const onReopenWithEncoding = vi.fn();
    const row = build({ books: [], onReopenWithEncoding }).find(
      (command) => command.id === 'reopen-with-encoding'
    );
    expect(row?.group).toBe('Books');
    expect(row?.hint).toBeUndefined();
    expect(row?.action).toBeUndefined();
    row?.run();
    expect(onReopenWithEncoding).toHaveBeenCalledTimes(1);
  });

  it('names its action on every row but the book rows', () => {
    const commands = build();
    for (const command of commands) {
      if (command.group === 'Books') expect(command.action).toBeUndefined();
      else expect(command.action).toBeDefined();
    }
  });

  it('builds without books — a shelf of one still offers every other action', () => {
    const commands = build({ books: [] });
    expect(commands.some((command) => command.id.startsWith('switch-book:'))).toBe(false);
    expect(commands.length).toBeGreaterThan(0);
  });
});

describe('filterPaletteCommands', () => {
  const commands = build();

  it('returns everything for an empty or whitespace query', () => {
    expect(filterPaletteCommands(commands, '')).toHaveLength(commands.length);
    expect(filterPaletteCommands(commands, '   ')).toHaveLength(commands.length);
  });

  it('matches on the label, case-insensitively', () => {
    const matched = filterPaletteCommands(commands, 'RELOAD');
    expect(matched.map((command) => command.id)).toEqual(['reload-dictionaries']);
  });

  it('matches a book by its title', () => {
    expect(filterPaletteCommands(commands, 'another').map((command) => command.id)).toEqual([
      'switch-book:other.txt',
    ]);
  });

  it('finds an accented title whichever way the file name or the query holds its accents', () => {
    const title = 'Tạp Đồ Truyện';
    for (const [held, typed] of [
      [title.normalize('NFD'), 'tạp đồ'.normalize('NFC')],
      [title.normalize('NFC'), 'tạp đồ'.normalize('NFD')],
    ]) {
      const rows = build({
        books: [{ fileName: 'a.txt', title: held }],
        currentFileName: undefined,
      });
      expect(filterPaletteCommands(rows, typed).map((c) => c.id)).toEqual(['switch-book:a.txt']);
      expect(filterPaletteCommands(rows, 'tap do')).toEqual([]);
    }
  });

  it('requires every whitespace-separated token to match, in any order', () => {
    expect(filterPaletteCommands(commands, 'chapter jump').map((c) => c.id)).toEqual([
      'jump-to-chapter',
    ]);
    expect(filterPaletteCommands(commands, 'chapter nothing')).toEqual([]);
  });

  it('matches on keywords the label does not contain', () => {
    expect(filterPaletteCommands(commands, 'outline').map((command) => command.id)).toEqual([
      'jump-to-chapter',
    ]);
  });

  it('matches on the group name, so a group is browsable by typing it', () => {
    const matched = filterPaletteCommands(commands, 'books');
    // The two switch rows, reopening the open book and its Omitted text.
    expect(matched.length).toBe(4);
    expect(matched.every((command) => command.group === 'Books')).toBe(true);
  });
});

/**
 * The palette's hints are what the shortcuts are discovered through, so they are pinned
 * to the dispatch table rather than to themselves: every hint is parsed back into the
 * keypress it describes and pushed through `matchHotkey`. Change a binding in
 * `HotkeyDispatchTable.ts` and the palette's advertised key fails here instead of
 * silently advertising a dead one.
 */
describe('hints match what the dispatch table actually does', () => {
  /** "Cmd/Ctrl+B" → the Cmd+B keypress; a bare hint like "[" → that key, unmodified. */
  function pressFor(hint: string) {
    const isModified = hint.startsWith('Cmd/Ctrl+');
    return {
      key: (isModified ? hint.slice('Cmd/Ctrl+'.length) : hint).toLowerCase(),
      code: '',
      metaKey: isModified,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
    };
  }

  const commands = build();
  const hinted = commands.filter((command) => command.hint);

  it.each(hinted.map((command) => command.id))(
    '%s advertises the key that fires its action',
    (id) => {
      const command = hinted.find((candidate) => candidate.id === id);
      expect(
        matchHotkey(pressFor(command?.hint as string), {
          visibleTab: 'reader',
          ownTab: 'app',
          isInputFocused: false,
        })
      ).toEqual({ type: command?.action });
    }
  );

  it('gives every action row a hint', () => {
    const actionRows = commands.filter((command) => command.action).map((command) => command.id);
    expect(hinted.map((command) => command.id).sort()).toEqual(actionRows.sort());
  });
});
