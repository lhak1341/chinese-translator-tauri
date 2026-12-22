/**
 * The cursor the Worklist and the Basket each keep over a list rebuilt around it.
 */
import { describe, expect, test } from 'vitest';
import { CURSOR_AT_START, cursorAt, settle } from '../KeyedCursor';

const list = (...keys: string[]) => keys.map((key) => ({ key }));

describe('cursorAt', () => {
  test('takes the item at the index, clamped to either end', () => {
    const items = list('a', 'b', 'c');
    expect(cursorAt(items, 1)).toEqual({ key: 'b', index: 1 });
    expect(cursorAt(items, -1)).toEqual({ key: 'a', index: 0 });
    expect(cursorAt(items, 3)).toEqual({ key: 'c', index: 2 });
  });

  test('an empty list leaves it at the start', () => {
    expect(cursorAt([], 2)).toEqual(CURSOR_AT_START);
  });
});

describe('settle', () => {
  const onC = { key: 'c', index: 2 };

  test('a cursor at the start lands on the first item', () => {
    const { position, current } = settle(CURSOR_AT_START, list('a', 'b'));
    expect(position).toBe(0);
    expect(current?.key).toBe('a');
  });

  test('stays on its item when the list grows around it', () => {
    const { cursor, position, current } = settle(onC, list('x', 'a', 'b', 'c'));
    expect(position).toBe(3);
    expect(current?.key).toBe('c');
    expect(cursor).toEqual({ key: 'c', index: 3 });
  });

  test('keeps its index when its item is gone, and holds the item it landed on', () => {
    const { cursor, position } = settle(onC, list('a', 'b', 'd', 'e'));
    expect(position).toBe(2);
    expect(cursor).toEqual({ key: 'd', index: 2 });
  });

  test('falls back to the last item when the list is now shorter than its index', () => {
    expect(settle(onC, list('a')).cursor).toEqual({ key: 'a', index: 0 });
  });

  test('an empty list starts it over', () => {
    const { cursor, position, current } = settle(onC, []);
    expect(position).toBe(-1);
    expect(current).toBeNull();
    expect(cursor).toEqual(CURSOR_AT_START);
  });

  test('no list built: on nothing for now, its place kept', () => {
    const { cursor, position, current } = settle(onC, null);
    expect(position).toBe(-1);
    expect(current).toBeNull();
    expect(cursor).toEqual(onC);
  });
});
