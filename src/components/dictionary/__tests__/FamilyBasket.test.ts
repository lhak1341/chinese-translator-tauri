/**
 * One family's Basket state and the transitions that reset several of its fields at once.
 */
import { describe, expect, test } from 'vitest';
import {
  EMPTY_FAMILY_BASKET,
  filtersCleared,
  landed,
  renamed,
  retargeted,
  type FamilyBasket,
} from '../FamilyBasket';
import { NO_BASKET_FILTERS } from '../../../utils/dictionary/BasketSearch';
import type { DictionaryRename } from '../../../utils/dictionary/DictionaryIdClassifier';
import { entryRefKey } from '../../../utils/dictionary/DictionaryEdit';
import { entryFields } from '../../../utils/dictionary/EntryValue';

const OLD_A = 'properNouns-f_A';
const OLD_B = 'properNouns-_B';
const RENAMES: DictionaryRename[] = [
  [OLD_A, 'properNouns-f_Renamed'],
  [OLD_B, 'properNouns-_Moved'],
];

const copyIn = (dictionaryId: string) => ({
  dictionaryId,
  fields: entryFields('giáp'),
  active: true,
});

/** Every string anywhere in `value`: object values, array items, Map keys and values, Sets. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (value instanceof Map) for (const [k, v] of value) strings([k, v], out);
  else if (value instanceof Set) for (const v of value) strings(v, out);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

describe('renamed', () => {
  /** Typed as a whole `FamilyBasket`: a field added later fails type-check here until this
   * fixture fills it, with an old id when it can hold one. */
  const everyField: FamilyBasket = {
    refs: new Map([
      [entryRefKey({ dictionaryId: OLD_A, key: '甲' }), { dictionaryId: OLD_A, key: '甲' }],
    ]),
    filters: { ...NO_BASKET_FILTERS, dictionaries: new Set([OLD_A, OLD_B]) },
    target: OLD_B,
    pendingCreate: OLD_A,
    notInTarget: true,
    conflicts: new Map([
      [
        '甲',
        {
          excluded: new Set([OLD_A]),
          survivorId: OLD_B,
          edits: {},
          decidedOver: [copyIn(OLD_B), copyIn(OLD_A)],
        },
      ],
    ]),
    keep: false,
  };

  test('leaves no old id in any field, Map keys included', () => {
    const after = strings(renamed(everyField, RENAMES));
    // The walk reaches every slot the fixture filled (it is not vacuous).
    expect(strings(everyField).filter((s) => s.includes(OLD_A) || s.includes(OLD_B)).length).toBe(
      10
    );
    expect(after.filter((s) => s.includes(OLD_A) || s.includes(OLD_B))).toEqual([]);
  });

  test('carries each field to the new id and keeps the rest', () => {
    const after = renamed(everyField, RENAMES);
    expect([...after.refs.values()]).toEqual([
      { dictionaryId: 'properNouns-f_Renamed', key: '甲' },
    ]);
    expect(after.target).toBe('properNouns-_Moved');
    expect(after.conflicts.get('甲')?.decidedOver).toEqual([
      copyIn('properNouns-_Moved'),
      copyIn('properNouns-f_Renamed'),
    ]);
    expect(after.notInTarget).toBe(true);
    expect(after.keep).toBe(false);
  });
});

describe('retargeted', () => {
  const decided: FamilyBasket = {
    ...EMPTY_FAMILY_BASKET,
    target: OLD_A,
    notInTarget: false,
    keep: false,
    conflicts: new Map([
      ['甲', { excluded: new Set(), survivorId: null, edits: {}, decidedOver: [copyIn(OLD_A)] }],
    ]),
  };

  test('a new target turns "Not in target" and "keep them" on and drops the decisions', () => {
    const after = retargeted(decided, OLD_B, 'properNouns-_C');
    expect(after).toMatchObject({
      target: OLD_B,
      pendingCreate: 'properNouns-_C',
      notInTarget: true,
      keep: true,
    });
    expect(after.conflicts.size).toBe(0);
  });

  test('the same target again changes only the pending create', () => {
    const after = retargeted(decided, OLD_A, null);
    expect(after).toEqual({ ...decided, pendingCreate: null });
  });
});

test('landed: the moved refs and every decision leave, the rest stay', () => {
  const a = { dictionaryId: OLD_A, key: '甲' };
  const b = { dictionaryId: OLD_B, key: '乙' };
  const basket: FamilyBasket = {
    ...EMPTY_FAMILY_BASKET,
    refs: new Map([
      [entryRefKey(a), a],
      [entryRefKey(b), b],
    ]),
    conflicts: new Map([
      ['甲', { excluded: new Set(), survivorId: null, edits: {}, decidedOver: null }],
    ]),
  };
  const after = landed(basket, [a]);
  expect([...after.refs.values()]).toEqual([b]);
  expect(after.conflicts.size).toBe(0);
  expect(basket.refs.size).toBe(2);
});

test('filtersCleared turns every filter off, "Not in target" included', () => {
  const basket: FamilyBasket = {
    ...EMPTY_FAMILY_BASKET,
    filters: { ...NO_BASKET_FILTERS, dictionaries: new Set([OLD_A]) },
    notInTarget: true,
  };
  expect(filtersCleared(basket)).toEqual({
    ...basket,
    filters: NO_BASKET_FILTERS,
    notInTarget: false,
  });
});
