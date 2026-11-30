import { describe, expect, test } from 'vitest';
import type { DuplicateCopy } from '../DuplicateGroups';
import type { EntryFields } from '../EntryValue';
import {
  deriveSurvivor,
  editChoice,
  NO_CHOICE,
  pickCopy,
  toggleCopy,
  type SurvivorChoice,
} from '../SurvivorChoice';

function fields(translation: string, extra: Partial<EntryFields> = {}): EntryFields {
  return {
    translation,
    allowAsPatternVariable: false,
    semanticType: '',
    allowedVariableTypes: {},
    ...extra,
  };
}

function copy(dictionaryId: string, translation: string, extra?: Partial<EntryFields>) {
  return { dictionaryId, fields: fields(translation, extra), active: true } as DuplicateCopy;
}

const A = 'properNouns-f_a';
const B = 'properNouns-f_b';
const ROOT = 'properNouns';
const COPIES = [copy(A, 'Trương Tam'), copy(B, 'Trương Tam Phong'), copy(ROOT, 'Tam Phong')];

function choice(over: Partial<SurvivorChoice> = {}): SurvivorChoice {
  return { ...NO_CHOICE, ...over };
}

describe('deriveSurvivor: which copy the survivor starts from', () => {
  test.each([
    ['nothing picked: the target holds a copy', choice(), ROOT, ROOT],
    ['nothing picked: the target holds none', choice(), 'properNouns-f_c', A],
    ['the pick, when ticked', choice({ survivorId: B }), ROOT, B],
    [
      'an unticked pick falls back to the target copy',
      choice({ survivorId: B, excluded: new Set([B]) }),
      ROOT,
      ROOT,
    ],
    [
      'with the first copy unticked and no target copy, the first ticked one',
      choice({ excluded: new Set([A]) }),
      'properNouns-f_c',
      B,
    ],
  ])('%s', (_, given, targetId, expected) => {
    expect(deriveSurvivor(COPIES, given, targetId).survivor?.dictionaryId).toBe(expected);
  });

  test('every copy unticked and no target copy: no survivor, the first copy shown', () => {
    const card = deriveSurvivor(
      COPIES,
      choice({ excluded: new Set([A, B, ROOT]), edits: { semanticType: 'character' } }),
      'properNouns-f_c'
    );
    expect(card.survivor).toBeNull();
    expect(card.fields).toEqual(fields('Trương Tam', { semanticType: 'character' }));
  });
});

describe('deriveSurvivor: the card', () => {
  test('the target copy is locked and included even when listed as excluded', () => {
    const card = deriveSurvivor(COPIES, choice({ excluded: new Set([ROOT, A]) }), ROOT);
    expect(card.copies.map((c) => [c.dictionaryId, c.included, c.locked])).toEqual([
      [A, false, false],
      [B, true, false],
      [ROOT, true, true],
    ]);
  });

  test('differs compares the ticked copies only', () => {
    const same = [copy(A, 'x'), copy(B, 'x'), copy(ROOT, 'y', { semanticType: 'character' })];
    expect([...deriveSurvivor(same, choice(), ROOT).differs].sort()).toEqual([
      'semanticType',
      'translation',
    ]);
    expect([...deriveSurvivor(same, choice({ excluded: new Set([ROOT]) }), A).differs]).toEqual([]);
  });

  test('a proper noun kept in phrases starts with VAR on, then the edits apply', () => {
    const card = deriveSurvivor(
      [copy(A, 'Trương Tam'), copy('phrases', 'trương tam')],
      choice({ survivorId: A, edits: { translation: 'Trương Tam Phong' } }),
      'phrases'
    );
    expect(card.fields).toEqual(fields('Trương Tam Phong', { allowAsPatternVariable: true }));
  });
});

describe('the reducers', () => {
  const card = deriveSurvivor(COPIES, choice(), ROOT).copies;

  test('toggleCopy unticks and ticks again, and leaves the locked copy ticked', () => {
    const off = toggleCopy(choice(), card, A);
    expect([...off.excluded]).toEqual([A]);
    expect([...toggleCopy(off, card, A).excluded]).toEqual([]);
    const locked = choice();
    expect(toggleCopy(locked, card, ROOT)).toBe(locked);
    expect(toggleCopy(locked, card, 'not-on-card')).toBe(locked);
  });

  test('pickCopy takes a ticked copy and drops the edits; an unticked one is refused', () => {
    const edited = choice({ edits: { translation: 'x' } });
    expect(pickCopy(edited, card, B)).toEqual(choice({ survivorId: B }));
    const unticked = deriveSurvivor(COPIES, choice({ excluded: new Set([B]) }), ROOT).copies;
    expect(pickCopy(edited, unticked, B)).toBe(edited);
  });

  test('editChoice merges over earlier edits and keeps the host extras', () => {
    const host = { ...choice({ edits: { translation: 'x' } }), decidedOver: 'k' };
    expect(editChoice(host, { semanticType: 'character' })).toEqual({
      ...host,
      edits: { translation: 'x', semanticType: 'character' },
    });
  });
});
