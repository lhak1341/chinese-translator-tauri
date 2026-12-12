/**
 * The cross-dictionary workspace's Worklist, run without React over the real Dictionary Store and
 * the fake dictionary disk.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createDictionaryStore, type DictionaryStore } from '../DictionaryStore';
import {
  createCrossDictionaryWorkspace,
  type CrossDictionaryWorkspace,
} from '../CrossDictionaryWorkspace';
import { planUpdate } from '../../../utils/dictionary/DictionaryEdit';
import { fakeDictionaryDisk } from './fakeDictionaryDisk';

const entry = (translation: string) => ({ translation, allowAsPatternVariable: false });

let fake: ReturnType<typeof fakeDictionaryDisk>;
let store: DictionaryStore;
let workspace: CrossDictionaryWorkspace;

const sources = () => workspace.getSnapshot().queue.map((group) => group.source);
const current = () => workspace.getSnapshot().current?.source ?? null;

beforeEach(async () => {
  fake = fakeDictionaryDisk({
    characters: { 张: 'trương', 三: 'tam' },
    properNouns: {
      张三: entry('Trương Tam'),
      李四: entry('Lý Tứ'),
      王五: entry('Vương Ngũ'),
      赵六: entry('Triệu Lục'),
    },
    'properNouns-_Theme': {
      张三: entry('Trương Ba'),
      李四: entry('Lý Tư'),
      王五: entry('Vương Năm'),
      赵六: entry('Triệu Lục'),
    },
    'properNouns-f_A': { 孙七: entry('Tôn Thất') },
    'properNouns-f_B': { 孙七: entry('Tôn Bảy') },
    patterns: { X的Y: entry('Y của X') },
    'patterns-_Theme': { X的Y: entry('Y cua X') },
  });
  store = createDictionaryStore(fake.deps);
  await store.loadAll();
  workspace = createCrossDictionaryWorkspace({ dictionaries: store });
  workspace.attach();
});

describe('opening', () => {
  test('opens on Names & phrases with Differs, the card on the first group', () => {
    expect(workspace.getSnapshot().isOpen).toBe(false);
    workspace.open();
    const snapshot = workspace.getSnapshot();
    expect(snapshot).toMatchObject({
      isOpen: true,
      family: 'lexical',
      filter: 'differs',
      cursor: 0,
    });
    expect(sources()).toEqual(['张三', '李四', '王五']);
    expect(current()).toBe('张三');
  });

  test('counts every filter, and per-novel groups only under Per novel', () => {
    workspace.open();
    expect(workspace.getSnapshot().counts).toEqual({
      differs: 3,
      same: 1,
      inactive: 0,
      perNovel: 1,
      all: 5,
      intentional: 0,
    });
    workspace.setFilter('perNovel');
    expect(sources()).toEqual(['孙七']);
  });

  test('leaves unread dictionaries out', async () => {
    fake.unreadable.add('properNouns-_Theme');
    await store.loadAll();
    workspace.open();
    workspace.setFilter('all');
    expect(sources()).toEqual(['孙七']);
  });

  test('leaving keeps the family and filter for the next open', () => {
    workspace.open();
    workspace.setFamily('patterns');
    workspace.leave();
    expect(workspace.getSnapshot().isOpen).toBe(false);
    workspace.open();
    expect(workspace.getSnapshot().family).toBe('patterns');
  });
});

describe('the family switch', () => {
  test('Cmd+] and Cmd+[ step between the families and stop at either end', () => {
    workspace.open();
    workspace.stepFamily(-1);
    expect(workspace.getSnapshot().family).toBe('lexical');
    workspace.stepFamily(1);
    expect(workspace.getSnapshot().family).toBe('patterns');
    expect(sources()).toEqual(['X的Y']);
    workspace.stepFamily(1);
    expect(workspace.getSnapshot().family).toBe('patterns');
    workspace.stepFamily(-1);
    expect(workspace.getSnapshot().family).toBe('lexical');
    expect(sources()).toEqual(['张三', '李四', '王五']);
  });
});

describe('moving through the queue', () => {
  beforeEach(() => workspace.open());

  test('J and K move one group, and stop at either end', () => {
    workspace.moveCursor(-1);
    expect(current()).toBe('张三');
    workspace.moveCursor(1);
    workspace.moveCursor(1);
    workspace.moveCursor(1);
    expect(current()).toBe('王五');
    workspace.moveCursor(-1);
    expect(current()).toBe('李四');
  });

  test('S marks the group skipped and moves to the next one not skipped', () => {
    workspace.selectIndex(1);
    workspace.skip();
    expect(current()).toBe('王五');
    workspace.selectIndex(0);
    workspace.skip();
    expect(current()).toBe('王五');
    expect([...workspace.getSnapshot().skipped].sort()).toEqual(
      ['lexical\t张三', 'lexical\t李四'].sort()
    );
    expect(sources()).toEqual(['张三', '李四', '王五']);
  });

  test('a filter or query change puts the card back at the head of the queue', () => {
    workspace.selectIndex(2);
    workspace.setQuery('lý');
    expect(sources()).toEqual(['李四']);
    expect(current()).toBe('李四');
    workspace.setQuery('');
    expect(current()).toBe('张三');
  });
});

describe('following the Dictionary Store', () => {
  beforeEach(() => workspace.open());

  test('an edit that makes the copies agree moves the group out of Differs, and the card stays put', async () => {
    workspace.selectIndex(1);
    expect(current()).toBe('李四');
    await store.commit((d) =>
      planUpdate(d, 'properNouns-_Theme', '张三', '张三', 'Trương Tam', {
        allowAsPatternVariable: false,
      })
    );
    expect(sources()).toEqual(['李四', '王五']);
    expect(current()).toBe('李四');
  });

  test('the card moves to the next group when its own group leaves the queue', async () => {
    workspace.selectIndex(1);
    await store.commit((d) =>
      planUpdate(d, 'properNouns-_Theme', '李四', '李四', 'Lý Tứ', {
        allowAsPatternVariable: false,
      })
    );
    expect(current()).toBe('王五');
  });

  test('Involves inactive follows the active list', () => {
    workspace.setActiveProperNouns(['properNouns']);
    expect(workspace.getSnapshot().counts.inactive).toBe(5);
    workspace.setActiveProperNouns(['properNouns', 'properNouns-_Theme']);
    expect(workspace.getSnapshot().counts.inactive).toBe(1);
  });

  test('detached, it no longer follows the store', async () => {
    const listener = vi.fn();
    workspace.subscribe(listener);
    workspace.detach();
    await store.commit((d) =>
      planUpdate(d, 'properNouns-_Theme', '李四', '李四', 'Lý Tứ', {
        allowAsPatternVariable: false,
      })
    );
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('the gloss', () => {
  test('reads characters per code point and follows an edit to characters at once', async () => {
    workspace.open();
    const gloss = (source: string) => workspace.getSnapshot().gloss(source);
    expect(gloss('张三')).toBe('trương tam');
    await store.commit((d) => planUpdate(d, 'characters', '三', '三', 'ba'));
    expect(gloss('张三')).toBe('trương ba');
  });
});
