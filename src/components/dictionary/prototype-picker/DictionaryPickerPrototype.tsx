/**
 * PROTOTYPE — throwaway. Wayfinder ticket "How do you pick one dictionary out of ~65?"
 * (lhak1341/chinese-translator-tauri#57). Lives on branch prototype/dictionary-picker only.
 *
 * One target picker for the Move dialog and the workspace Basket, in three interaction models,
 * switched by the dashed strip at its top (the WebView has no URL bar):
 *   A — Type: recall. A text field filters every dictionary by name, initials or letters in
 *       order ("pntt" finds Pham Nhan Tu Tien); arrows and Enter; create rows at the bottom.
 *   B — Suggest: recognition by reason. A short ranked list built from the selection (the open
 *       book, where the entries live, which dictionaries already hold them, base, recent);
 *       digits pick; "Something else" opens the full list.
 *   C — Shelf: recognition by place. Every dictionary visible at once, grouped by tier, as
 *       chips with counts and markers; typing letters dims the rest.
 *
 * READ-ONLY: reads the real Dictionary Store, config and book binding. A new dictionary is a
 * value "new:generic:Name" / "new:custom:Name" and is never created. Recent targets live in
 * module memory for this session.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BookOpen, Check, Plus, Search } from 'lucide-react';
import { useDictionary } from '../DictionaryContext';
import { useBookBinding } from '../../BookBindingContext';
import { useAppConfig } from '../../../hooks/useAppConfig';
import { shouldSkipKey } from '../../../utils/dictionary/DuplicateAnalyzer';
import {
  bareNameOf,
  getMoveFamily,
  inDisplayOrder,
  isPairedPatternsId,
  kindOf,
  tierOf,
  toPatternsId,
  toProperNounsId,
  type MoveFamily,
} from '../../../utils/dictionary/DictionaryIdClassifier';
import styles from '../../../styles/DictionaryPickerPrototype.module.css';

// ---------------------------------------------------------------- variant + recents stores

export const PICKER_VARIANTS = [
  { key: 'A', name: 'Type' },
  { key: 'B', name: 'Suggest' },
  { key: 'C', name: 'Shelf' },
] as const;
export type PickerVariant = (typeof PICKER_VARIANTS)[number]['key'];

let variant: PickerVariant = 'A';
let recents: string[] = [];
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function usePickerVariant(): PickerVariant {
  return useSyncExternalStore(subscribe, () => variant);
}
function useRecents(): string[] {
  return useSyncExternalStore(subscribe, () => recents);
}
function setVariant(v: PickerVariant) {
  variant = v;
  notify();
}
/** Called by a mount when its move/gather "commits", so B's Recent and A's empty state see it. */
export function rememberTarget(id: string) {
  if (id.startsWith(NEW_PREFIX)) return;
  recents = [id, ...recents.filter((x) => x !== id)].slice(0, 5);
  notify();
}

export const NEW_PREFIX = 'new:';
export function newTargetLabel(value: string): string {
  const [, kind, name] = value.split(':');
  return kind === 'custom' ? 'New custom “' + name + '”' : 'New generic “_' + name + '”';
}

// ---------------------------------------------------------------- data

type Tier = 'base' | 'generic' | 'novel' | 'custom';

interface Cand {
  id: string;
  kind: string;
  name: string;
  norm: string;
  initials: string;
  tier: Tier;
  count: number | null;
  active: boolean;
  openBook: boolean;
  /** Distinct selected sources this dictionary already holds (a copy that lives elsewhere). */
  holds: number;
  /** Selected entries that live in this dictionary now. */
  lives: number;
}

export interface PickerSelectionEntry {
  id: string;
  source: string;
}

const TIER_LABEL: Record<Tier, string> = {
  base: 'Base',
  generic: 'Generic',
  novel: 'Novel',
  custom: 'Custom',
};

function tierOfCand(id: string): Tier {
  const t = tierOf(id);
  return t === 'root' ? 'base' : t === 'fiction' ? 'novel' : t;
}

function readableName(id: string): string {
  if (tierOf(id) === 'root') {
    if (id === 'properNouns') return 'Proper Nouns';
    return id.charAt(0).toUpperCase() + id.slice(1);
  }
  const bare = bareNameOf(id).replace(/^f_/, '').replace(/^_/, '');
  return bare.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
}

function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** Lower is better; null = no match. */
function matchScore(q: string, c: Cand): number | null {
  if (!q) return 0;
  if (c.norm.startsWith(q)) return 0;
  if (c.initials.startsWith(q)) return 1;
  if (c.norm.includes(q)) return 2;
  let i = 0;
  for (const ch of c.norm) if (ch === q[i]) i++;
  return i === q.length ? 3 : null;
}

function useCandidates(
  family: MoveFamily | null,
  selection: readonly PickerSelectionEntry[],
  exclude: string | undefined
): Cand[] {
  const { dictionaries, dictionaryTypes } = useDictionary();
  const { boundFictionDictionary } = useBookBinding();
  const { config } = useAppConfig();
  const activeProperNouns = config.engine.activeProperNouns;

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const [id, d] of Object.entries(dictionaries ?? {})) {
      if (!getMoveFamily(id)) continue;
      m.set(id, Object.keys(d).filter((k) => !shouldSkipKey(k)).length);
    }
    return m;
  }, [dictionaries]);

  return useMemo(() => {
    const ids = inDisplayOrder(
      Object.keys(dictionaryTypes).filter((id) => {
        const f = getMoveFamily(id);
        return f !== null && (family === null || f === family) && id !== exclude;
      })
    );
    const sources = new Set(selection.map((e) => e.source));
    return ids.map((id) => {
      const d = dictionaries?.[id];
      let holds = 0;
      if (d)
        for (const s of sources)
          if (s in d && !selection.some((e) => e.id === id && e.source === s)) holds++;
      const lives = selection.filter((e) => e.id === id).length;
      const kind = kindOf(id);
      const active =
        tierOf(id) === 'root' ||
        (kind === 'properNouns' && activeProperNouns.includes(id)) ||
        (isPairedPatternsId(id) && activeProperNouns.includes(toProperNounsId(id)));
      const openBook =
        boundFictionDictionary !== null &&
        (id === boundFictionDictionary || id === toPatternsId(boundFictionDictionary));
      const name = readableName(id);
      return {
        id,
        kind: kind === 'patterns' ? 'patterns' : kind === 'phrases' ? 'phrases' : 'proper nouns',
        name,
        norm: normalize(name),
        initials: normalize(name.replace(/[^A-Z0-9 ]/g, '').replace(/ /g, '') || name),
        tier: tierOfCand(id),
        count: counts.get(id) ?? null,
        active,
        openBook,
        holds,
        lives,
      };
    });
  }, [
    dictionaryTypes,
    dictionaries,
    family,
    exclude,
    selection,
    counts,
    activeProperNouns,
    boundFictionDictionary,
  ]);
}

// ---------------------------------------------------------------- shared bits (markers only)

/** What the list holds, said once above it: a move's family fixes the kind. */
function listCaption(family: MoveFamily | null, n: number): string {
  if (family === 'patterns') return n + ' pattern dictionaries';
  if (family === 'lexical') return n + ' phrase and proper-noun dictionaries';
  return n + ' dictionaries, patterns and proper nouns';
}

/** The tier tag; the kind has its own badge in front of the name. */
function tagOf(c: Cand, _family: MoveFamily | null): string {
  return TIER_LABEL[c.tier];
}

const KIND_LABEL: Record<string, string> = {
  patterns: 'Patterns',
  'proper nouns': 'Proper nouns',
  phrases: 'Phrases',
};
const KIND_CLASS: Record<string, string> = {
  patterns: styles.kindPatterns,
  'proper nouns': styles.kindProperNouns,
  phrases: styles.kindPhrases,
};

const KIND_GLYPH: Record<string, string> = {
  patterns: '式',
  'proper nouns': '名',
  phrases: '词',
};

/** The dictionary's kind as one glyph, first on every row and chip, in its own colour. */
function KindBadge({ kind }: { kind: string }) {
  return (
    <span
      className={styles.kindBadge + ' ' + KIND_CLASS[kind]}
      title={KIND_LABEL[kind]}
      aria-label={KIND_LABEL[kind]}
    >
      {KIND_GLYPH[kind]}
    </span>
  );
}

function fmt(n: number | null): string {
  return n === null ? 'unread' : n.toLocaleString('en-US');
}

function Markers({ c }: { c: Cand }) {
  return (
    <span className={styles.markers}>
      {c.openBook && (
        <span className={styles.openBook} title="Bound to the open book">
          <BookOpen size={11} /> open book
        </span>
      )}
      {c.lives > 0 && (
        <span className={styles.lives} title="Selected entries that live here now">
          {c.lives} from here
        </span>
      )}
      {c.holds > 0 && (
        <span
          className={styles.holds}
          title="Selected sources this dictionary already has: each is a collision"
        >
          has {c.holds}
        </span>
      )}
      {!c.active && <span className={styles.inactive}>inactive</span>}
    </span>
  );
}

function sanitizeNewName(q: string): string {
  return q
    .trim()
    .replace(/\s+/g, '')
    .replace(/[^A-Za-z0-9_.-]/g, '');
}

export interface PickerProps {
  family: MoveFamily | null;
  selection: readonly PickerSelectionEntry[];
  /** The dictionary the entries move out of (the Move dialog); never offered. */
  exclude?: string;
  value: string;
  onChange: (id: string) => void;
}

// ---------------------------------------------------------------- A: Type

function VariantType({ family, selection, exclude, value, onChange }: PickerProps) {
  const cands = useCandidates(family, selection, exclude);
  const recent = useRecents();
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const qn = normalize(q);

  type Item =
    { kind: 'cand'; c: Cand; section?: string } | { kind: 'new'; value: string; label: string };
  const items = useMemo<Item[]>(() => {
    if (!qn) {
      const rec = recent.map((id) => cands.find((c) => c.id === id)).filter((c): c is Cand => !!c);
      const out: Item[] = rec.map((c, i) => ({
        kind: 'cand',
        c,
        section: i === 0 ? 'Recent' : undefined,
      }));
      cands.forEach((c, i) =>
        out.push({
          kind: 'cand',
          c,
          section: i === 0 ? 'All ' + listCaption(family, cands.length) : undefined,
        })
      );
      return out;
    }
    const scored = cands
      .map((c) => ({ c, s: matchScore(qn, c) }))
      .filter((x): x is { c: Cand; s: number } => x.s !== null)
      .sort((a, b) => a.s - b.s);
    const out: Item[] = scored.map(({ c }) => ({ kind: 'cand', c }));
    const name = sanitizeNewName(q);
    if (name && !cands.some((c) => c.norm === normalize(name))) {
      out.push({
        kind: 'new',
        value: NEW_PREFIX + 'generic:' + name,
        label: 'Create generic “_' + name + '”, inactive',
      });
      if (family !== 'patterns')
        out.push({
          kind: 'new',
          value: NEW_PREFIX + 'custom:' + name,
          label: 'Create custom “' + name + '”, inactive',
        });
    }
    return out;
  }, [cands, qn, q, recent, family]);

  useEffect(() => setHi(0), [qn]);
  useEffect(() => {
    listRef.current?.querySelector('[data-hi="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [hi]);

  const valueOf = (it: Item) => (it.kind === 'cand' ? it.c.id : it.value);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((h) => Math.min(items.length - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter' && items[hi]) {
      const v = valueOf(items[hi]);
      // First Enter picks; Enter on the picked row falls through to the dialog, which moves.
      if (v !== value) {
        e.preventDefault();
        e.stopPropagation();
        onChange(v);
      }
    }
  };

  return (
    <div className={styles.typeRoot}>
      <label className={styles.typeField}>
        <Search size={15} />
        <input
          autoFocus
          data-picker-focus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Type a name, initials (pntt), or a new name"
          aria-label="Find a dictionary"
        />
      </label>
      <div className={styles.typeList} ref={listRef} role="listbox">
        {items.length === 0 && (
          <div className={styles.emptyLine}>No dictionary matches. Clear the field to see all.</div>
        )}
        {items.map((it, i) => (
          <div key={valueOf(it) + i}>
            {it.kind === 'cand' && it.section && (
              <div className={styles.sectionHead}>{it.section}</div>
            )}
            <div
              role="option"
              aria-selected={valueOf(it) === value}
              data-hi={i === hi}
              className={
                styles.typeRow +
                (i === hi ? ' ' + styles.typeRowHi : '') +
                (valueOf(it) === value ? ' ' + styles.rowPicked : '')
              }
              onMouseMove={() => setHi(i)}
              onClick={() => onChange(valueOf(it))}
            >
              {it.kind === 'cand' ? (
                <>
                  <span className={styles.check}>{it.c.id === value && <Check size={14} />}</span>
                  <KindBadge kind={it.c.kind} />
                  <span className={styles.rowName}>{it.c.name}</span>
                  <span className={styles.tier}>{tagOf(it.c, family)}</span>
                  <Markers c={it.c} />
                  <span className={styles.count}>{fmt(it.c.count)}</span>
                </>
              ) : (
                <>
                  <span className={styles.check}>
                    {it.value === value ? <Check size={14} /> : <Plus size={14} />}
                  </span>
                  <span className={styles.rowName}>{it.label}</span>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className={styles.hint}>↑↓ to move · Enter picks · Enter again moves</div>
    </div>
  );
}

// ---------------------------------------------------------------- B: Suggest

interface Suggestion {
  c: Cand;
  reasons: string[];
}

function buildSuggestions(
  cands: Cand[],
  recent: string[],
  selection: readonly PickerSelectionEntry[]
): Suggestion[] {
  const out = new Map<string, Suggestion>();
  const add = (c: Cand | undefined, reason: string) => {
    if (!c) return;
    const s = out.get(c.id);
    if (s) s.reasons.push(reason);
    else out.set(c.id, { c, reasons: [reason] });
  };
  const n = selection.length;
  for (const c of cands) if (c.openBook) add(c, "The open book's dictionary");
  [...cands]
    .filter((c) => c.lives > 0)
    .sort((a, b) => b.lives - a.lives)
    .slice(0, 2)
    .forEach((c) =>
      add(c, c.lives === n ? 'Where all of these live' : c.lives + ' of ' + n + ' live here')
    );
  [...cands]
    .filter((c) => c.holds > 0)
    .sort((a, b) => b.holds - a.holds)
    .slice(0, 2)
    .forEach((c) => add(c, 'Already has ' + c.holds + ' of these sources'));
  recent.slice(0, 2).forEach((id) =>
    add(
      cands.find((c) => c.id === id),
      'Picked recently'
    )
  );
  cands.filter((c) => c.tier === 'base').forEach((c) => add(c, 'Base dictionary'));
  return [...out.values()].slice(0, 7);
}

function VariantSuggest({ family, selection, exclude, value, onChange }: PickerProps) {
  const cands = useCandidates(family, selection, exclude);
  const recent = useRecents();
  const suggestions = useMemo(
    () => buildSuggestions(cands, recent, selection),
    [cands, recent, selection]
  );
  const [more, setMore] = useState(false);
  const [q, setQ] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => rootRef.current?.focus(), []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const d = Number(e.key);
    if (d >= 1 && d <= suggestions.length) {
      e.preventDefault();
      onChange(suggestions[d - 1].c.id);
    }
  };

  const qn = normalize(q);
  const rest = cands.filter((c) => matchScore(qn, c) !== null);
  const byTier = (['base', 'generic', 'novel', 'custom'] as Tier[])
    .map((t) => [t, rest.filter((c) => c.tier === t)] as const)
    .filter(([, cs]) => cs.length > 0);
  const name = sanitizeNewName(q);

  return (
    <div
      className={styles.suggestRoot}
      data-picker-focus
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <ol className={styles.suggestList}>
        {suggestions.map((s, i) => (
          <li key={s.c.id}>
            <button
              type="button"
              className={styles.suggestCard + (s.c.id === value ? ' ' + styles.rowPicked : '')}
              onClick={() => onChange(s.c.id)}
            >
              <kbd className={styles.digit}>{i + 1}</kbd>
              <KindBadge kind={s.c.kind} />
              <span className={styles.suggestMain}>
                <span className={styles.suggestName}>
                  {s.c.name} <span className={styles.tier}>{tagOf(s.c, family)}</span>
                </span>
                <span className={styles.reason}>{s.reasons.join('; ')}</span>
              </span>
              <span className={styles.suggestSide}>
                <Markers c={{ ...s.c, openBook: false, lives: 0 }} />
                <span className={styles.count}>{fmt(s.c.count)}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {!more ? (
        <button type="button" className={styles.moreButton} onClick={() => setMore(true)}>
          Something else… (all {listCaption(family, cands.length)})
        </button>
      ) : (
        <div className={styles.moreBox}>
          <input
            autoFocus
            className={styles.moreFilter}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter, or name a new dictionary"
          />
          <div className={styles.moreList}>
            {byTier.map(([t, cs]) => (
              <div key={t}>
                <div className={styles.sectionHead}>
                  {TIER_LABEL[t]} {cs.length}
                </div>
                {cs.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    className={styles.moreRow + (c.id === value ? ' ' + styles.rowPicked : '')}
                    onClick={() => onChange(c.id)}
                  >
                    <KindBadge kind={c.kind} />
                    <span className={styles.rowName}>{c.name}</span>
                    <Markers c={c} />
                    <span className={styles.count}>{fmt(c.count)}</span>
                  </button>
                ))}
              </div>
            ))}
            {name && (
              <>
                <button
                  type="button"
                  className={styles.moreRow}
                  onClick={() => onChange(NEW_PREFIX + 'generic:' + name)}
                >
                  <Plus size={13} />{' '}
                  <span className={styles.rowName}>Create generic “_{name}”, inactive</span>
                </button>
                {family !== 'patterns' && (
                  <button
                    type="button"
                    className={styles.moreRow}
                    onClick={() => onChange(NEW_PREFIX + 'custom:' + name)}
                  >
                    <Plus size={13} />{' '}
                    <span className={styles.rowName}>Create custom “{name}”, inactive</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {value.startsWith(NEW_PREFIX) && (
        <div className={styles.hint}>Picked: {newTargetLabel(value)}</div>
      )}
      <div className={styles.hint}>Press 1–{suggestions.length} to pick · Enter moves</div>
    </div>
  );
}

// ---------------------------------------------------------------- C: Shelf

function VariantShelf({ family, selection, exclude, value, onChange }: PickerProps) {
  const cands = useCandidates(family, selection, exclude);
  const [typed, setTyped] = useState('');
  const [newOpen, setNewOpen] = useState<null | 'generic' | 'custom'>(null);
  const [newName, setNewName] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => rootRef.current?.focus(), []);

  const qn = normalize(typed);
  const matches = cands.filter((c) => qn && matchScore(qn, c) !== null && matchScore(qn, c)! <= 1);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'Escape' && typed) {
      e.preventDefault();
      e.stopPropagation();
      setTyped('');
      return;
    }
    if (e.key === 'Backspace') {
      setTyped((t) => t.slice(0, -1));
      return;
    }
    if (e.key === 'Enter' && matches.length > 0 && matches[0].id !== value) {
      e.preventDefault();
      e.stopPropagation();
      onChange(matches[0].id);
      setTyped('');
      return;
    }
    if (e.key.length === 1 && /[a-z0-9]/i.test(e.key) && !e.metaKey && !e.ctrlKey) {
      setTyped((t) => t + e.key);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setTyped(''), 1500);
    }
  };

  const kinds = [...new Set(cands.map((c) => c.kind))];
  const sections = kinds.flatMap((k) =>
    (['base', 'generic', 'novel', 'custom'] as Tier[])
      .map(
        (t) =>
          [
            t,
            k,
            [...cands.filter((c) => c.tier === t && c.kind === k)].sort((a, b) =>
              a.name.localeCompare(b.name)
            ),
          ] as const
      )
      .filter(([t, kk, cs]) => cs.length > 0 || (t === 'generic' && kk !== 'phrases'))
  );

  const chip = (c: Cand) => {
    const dim = qn !== '' && !matches.includes(c);
    return (
      <button
        type="button"
        key={c.id}
        title={
          tagOf(c, family) +
          ' · ' +
          c.id +
          ' · ' +
          fmt(c.count) +
          ' entries' +
          (c.active ? '' : ' · inactive')
        }
        className={
          styles.chip +
          ' ' +
          KIND_CLASS[c.kind] +
          (c.id === value ? ' ' + styles.chipPicked : '') +
          (dim ? ' ' + styles.chipDim : '') +
          (!c.active ? ' ' + styles.chipInactive : '') +
          (matches[0] === c ? ' ' + styles.chipFirst : '')
        }
        onClick={() => onChange(c.id)}
      >
        {c.openBook && <BookOpen size={11} className={styles.chipBook} />}
        {family === null && <KindBadge kind={c.kind} />}
        <span>{c.name}</span>
        <span className={styles.chipCount}>{fmt(c.count)}</span>
        {c.holds > 0 && <span className={styles.chipHolds}>{c.holds}</span>}
        {c.lives > 0 && <span className={styles.chipLives}>{c.lives}</span>}
      </button>
    );
  };

  const newChip = (kind: 'generic' | 'custom') =>
    newOpen === kind ? (
      <form
        key={'new-' + kind}
        className={styles.newChipForm}
        onSubmit={(e) => {
          e.preventDefault();
          const n = sanitizeNewName(newName);
          if (n) onChange(NEW_PREFIX + kind + ':' + n);
          setNewOpen(null);
        }}
      >
        <input
          autoFocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={kind === 'generic' ? 'Topic name' : 'Name'}
          onBlur={() => setNewOpen(null)}
        />
      </form>
    ) : (
      <button
        type="button"
        key={'new-' + kind}
        className={styles.chipNew}
        onClick={() => setNewOpen(kind)}
      >
        <Plus size={12} /> New {kind}
      </button>
    );

  return (
    <div
      className={styles.shelfRoot}
      data-picker-focus
      tabIndex={-1}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <div className={styles.sectionHead}>{listCaption(family, cands.length)}</div>
      {sections.map(([t, k, cs], i) => (
        <section key={k + t} className={styles.shelfSection}>
          <h4 className={styles.shelfHead}>
            <KindBadge kind={k} /> {TIER_LABEL[t]}{' '}
            <span className={styles.shelfN}>{cs.length}</span>
          </h4>
          <div className={styles.chips}>
            {cs.map(chip)}
            {t === 'generic' &&
              sections.findIndex(([tt]) => tt === 'generic') === i &&
              newChip('generic')}
            {t === 'custom' && family !== 'patterns' && newChip('custom')}
          </div>
        </section>
      ))}
      {!sections.some(([t]) => t === 'custom') && family !== 'patterns' && (
        <section className={styles.shelfSection}>
          <h4 className={styles.shelfHead}>Custom</h4>
          <div className={styles.chips}>{newChip('custom')}</div>
        </section>
      )}
      <div className={styles.shelfFoot}>
        <span>
          {typed ? (
            <>
              Typed <strong>{typed}</strong> · {matches.length} match
              {matches.length === 1 ? '' : 'es'} · Enter picks the first
            </>
          ) : (
            'Type letters to narrow the shelf'
          )}
        </span>
        <span className={styles.legend}>
          <span className={styles.chipHolds}>n</span> already has n ·{' '}
          <span className={styles.chipLives}>n</span> n from here · <BookOpen size={11} /> open book
          · faded: inactive
        </span>
      </div>
      {value.startsWith(NEW_PREFIX) && (
        <div className={styles.hint}>Picked: {newTargetLabel(value)}</div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- switcher + export

export default function DictionaryPickerPrototype(props: PickerProps) {
  const v = usePickerVariant();
  return (
    <div className={styles.root}>
      <div className={styles.switchStrip} role="group" aria-label="Prototype picker variant">
        <span>Prototype picker</span>
        {PICKER_VARIANTS.map((x) => (
          <button
            type="button"
            key={x.key}
            className={styles.switchButton + (x.key === v ? ' ' + styles.switchOn : '')}
            onClick={() => setVariant(x.key)}
          >
            {x.key} {x.name}
          </button>
        ))}
      </div>
      {v === 'A' && <VariantType {...props} />}
      {v === 'B' && <VariantSuggest {...props} />}
      {v === 'C' && <VariantShelf {...props} />}
    </div>
  );
}
