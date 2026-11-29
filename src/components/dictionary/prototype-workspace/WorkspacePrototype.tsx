/**
 * PROTOTYPE — throwaway. Wayfinder ticket "What does the cross-dictionary workspace look like?"
 * (lhak1341/chinese-translator-tauri#56). Lives on branch prototype/cross-dictionary-workspace only.
 *
 * Three variants of a cross-dictionary workspace inside the Dictionary tab, switchable via
 * ?variant=A|B|C and the floating bar (or ←/→ outside an input):
 *   A — Basket: search everything, collect into a basket across searches, gather into one target.
 *   B — Worklist: walk duplicate groups one card at a time; pick the survivor; Enter/S/I.
 *   C — Build the target: results on the left, the target dictionary filling up on the right.
 *
 * READ-ONLY: reads the real Dictionary Store snapshot. Gather / Consolidate / Commit write
 * nothing; they append the plan they would commit to the state panel (bottom right).
 */
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Plus, Check, X, ArrowRight, Search } from 'lucide-react';
import { Select } from '@lhak/style/react';
import type { DictionaryEntryValue } from '../../../types/DictionaryTypes';
import { entryFields } from '../../../utils/dictionary/EntryValue';
import { getDictionaryLabel } from '../../../utils/dictionary/DictionaryLabels';
import { shouldSkipKey } from '../../../utils/dictionary/DuplicateAnalyzer';
import {
  getMoveFamily,
  inDisplayOrder,
  isPairedPatternsId,
  kindOf,
  tierOf,
  toProperNounsId,
  type MoveFamily,
} from '../../../utils/dictionary/DictionaryIdClassifier';
import styles from '../../../styles/WorkspacePrototype.module.css';
// PROTOTYPE (wayfinder #57): the shared target picker, in place of the dropdown.
import DictionaryPickerPrototype, {
  newTargetLabel,
  rememberTarget,
} from '../prototype-picker/DictionaryPickerPrototype';

type Dicts = Record<string, Record<string, DictionaryEntryValue | string>>;

interface Row {
  key: string;
  id: string;
  source: string;
  translation: string;
  semanticType: string;
  family: MoveFamily;
  hay: string;
  active: boolean;
}

interface Plan {
  at: string;
  variant: string;
  action: string;
  target: string;
  writes: { source: string; translation: string; from: string }[];
  deletes: { source: string; from: string }[];
  note?: string;
}

const VARIANTS = [
  { key: 'A', name: 'Basket' },
  { key: 'B', name: 'Worklist' },
  { key: 'C', name: 'Build the target' },
] as const;
type VariantKey = (typeof VARIANTS)[number]['key'];

const NEW_PREFIX = 'new:';
const RESULT_GROUP_CAP = 150;

// ---------------------------------------------------------------- data

function isActiveDict(id: string, activeProperNouns: readonly string[]): boolean {
  if (tierOf(id) === 'root') return true;
  if (kindOf(id) === 'properNouns') return activeProperNouns.includes(id);
  if (isPairedPatternsId(id)) return activeProperNouns.includes(toProperNounsId(id));
  return false;
}

function buildRows(dicts: Dicts, activeProperNouns: readonly string[]): Row[] {
  const rows: Row[] = [];
  for (const id of Object.keys(dicts)) {
    const family = getMoveFamily(id);
    if (!family) continue;
    const dict = dicts[id];
    if (!dict) continue;
    const active = isActiveDict(id, activeProperNouns);
    for (const [source, value] of Object.entries(dict)) {
      if (shouldSkipKey(source)) continue;
      const f = entryFields(value);
      rows.push({
        key: id + '\t' + source,
        id,
        source,
        translation: f.translation,
        semanticType: f.semanticType ?? '',
        family,
        hay: (source + '\t' + f.translation).toLowerCase(),
        active,
      });
    }
  }
  return rows;
}

function groupKey(r: Pick<Row, 'family' | 'source'>): string {
  return r.family + '\t' + r.source;
}

function buildGroups(rows: Row[]): Map<string, Row[]> {
  const m = new Map<string, Row[]>();
  for (const r of rows) {
    const k = groupKey(r);
    const g = m.get(k);
    if (g) g.push(r);
    else m.set(k, [r]);
  }
  return m;
}

function label(id: string): string {
  if (id.startsWith(NEW_PREFIX)) return 'New: ' + id.slice(NEW_PREFIX.length);
  return getDictionaryLabel(id);
}

function tierTag(id: string): string {
  const t = tierOf(id);
  return t === 'root' ? 'base' : t;
}

function targetItems(dicts: Dicts, family: MoveFamily | null, newName: string) {
  const ids = inDisplayOrder(
    Object.keys(dicts).filter((id) => (family ? getMoveFamily(id) === family : getMoveFamily(id)))
  );
  const items = ids.map((id) => ({ value: id, label: label(id) + '  ·  ' + tierTag(id) }));
  if (newName.trim()) {
    items.unshift({
      value: NEW_PREFIX + newName.trim(),
      label: '＋ New generic: _' + newName.trim(),
    });
  }
  return items;
}

/** The dictionary a group would most plausibly consolidate into: a base or generic copy first. */
function suggestTarget(group: Row[]): string {
  const byTier = (t: string) => group.find((r) => tierOf(r.id) === t)?.id;
  return byTier('generic') ?? byTier('root') ?? byTier('custom') ?? group[0].id;
}

function filterRows(rows: Row[], q: string): Row[] {
  const s = q.trim().toLowerCase();
  if (!s) return [];
  return rows.filter((r) => r.hay.includes(s));
}

/** Character-only gloss as the character-only pass reads it: one `characters` lookup per code
 * point (ADR-087). Prototype approximation: no number conversion, punctuation or casing. */
function glossOf(source: string, dicts: Dicts): string {
  const chars = dicts['characters'] ?? {};
  return Array.from(source)
    .map((ch) => {
      const v = chars[ch];
      return v === undefined ? ch : typeof v === 'string' ? v : entryFields(v).translation;
    })
    .join(' ');
}

function now(): string {
  return new Date().toLocaleTimeString();
}

// ---------------------------------------------------------------- shared bits

function Badge({ row }: { row: Row }) {
  return (
    <span className={row.active ? styles.dictActive : styles.dictInactive} title={row.id}>
      {label(row.id)}
      <span className={styles.tier}>{tierTag(row.id)}</span>
      {!row.active && <span className={styles.inactiveMark}>inactive</span>}
    </span>
  );
}

function TargetPicker({
  dicts,
  family,
  value,
  onChange,
}: {
  dicts: Dicts;
  family: MoveFamily | null;
  value: string;
  onChange: (v: string) => void;
}) {
  const [newName, setNewName] = useState('');
  const items = useMemo(() => targetItems(dicts, family, newName), [dicts, family, newName]);
  return (
    <div className={styles.picker}>
      <Select
        aria-label="Target dictionary"
        className={styles.pickerSelect}
        items={items}
        value={value || null}
        onValueChange={(v) => v !== null && onChange(v)}
        placeholder="Choose a target dictionary…"
      />
      <input
        className={styles.newName}
        placeholder="or new topic name…"
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
      />
    </div>
  );
}

// ---------------------------------------------------------------- Variant A: Basket

function VariantA({ dicts, rows, groups, onPlan }: VariantProps) {
  const [q, setQ] = useState('');
  const [dupesOnly, setDupesOnly] = useState(false);
  const [basket, setBasket] = useState<Map<string, Row>>(new Map());
  // Per collision: the basket row key that survives, or 'target' to keep the target's own entry.
  const [survivor, setSurvivor] = useState<Record<string, string>>({});
  const [target, setTarget] = useState('');
  const [picking, setPicking] = useState(false);
  const [showExisting, setShowExisting] = useState(false);
  const pickerSelection = useMemo(
    () => [...basket.values()].map((r) => ({ id: r.id, source: r.source })),
    [basket]
  );

  const targetDict = target && !target.startsWith(NEW_PREFIX) ? dicts[target] : undefined;
  const inTarget = (source: string) => Boolean(targetDict && source in targetDict);

  const hits = useMemo(() => filterRows(rows, q), [rows, q]);
  const hitGroups = useMemo(() => {
    const seen = new Map<string, Row[]>();
    for (const r of hits) {
      const k = groupKey(r);
      if (seen.has(k)) continue;
      const g = groups.get(k) ?? [r];
      if (dupesOnly && g.length < 2) continue;
      seen.set(k, g);
    }
    return [...seen.values()];
  }, [hits, groups, dupesOnly]);

  const toggle = (r: Row) =>
    setBasket((b) => {
      const n = new Map(b);
      if (n.has(r.key)) n.delete(r.key);
      else n.set(r.key, r);
      return n;
    });
  const addGroup = (g: Row[]) =>
    setBasket((b) => {
      const n = new Map(b);
      for (const r of g) if (r.id !== target) n.set(r.key, r);
      return n;
    });

  const basketGroups = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of basket.values()) {
      if (r.id === target) continue; // already where it is going
      const k = groupKey(r);
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return [...m.entries()];
  }, [basket, target]);
  const families = new Set([...basket.values()].map((r) => r.family));
  const isCollision = (g: Row[]) => g.length > 1 || inTarget(g[0].source);
  const collisions = basketGroups.filter(([, g]) => isCollision(g));
  const incoming = basketGroups.filter(([, g]) => !isCollision(g));
  const unresolved = collisions.filter(([k]) => !survivor[k]).length;
  const moving = basketGroups.reduce((n, [, g]) => n + g.length, 0);

  // What the target holds now, filtered by the search on the left.
  const existing = useMemo(() => {
    if (!targetDict) return [];
    const s = q.trim().toLowerCase();
    return Object.entries(targetDict)
      .filter(([k]) => !shouldSkipKey(k))
      .map(([k, v]) => ({ source: k, translation: entryFields(v).translation }))
      .filter((e) => !s || (e.source + '\t' + e.translation).toLowerCase().includes(s));
  }, [targetDict, q]);
  const targetSize = targetDict
    ? Object.keys(targetDict).filter((k) => !shouldSkipKey(k)).length
    : 0;

  const gather = () => {
    const writes: Plan['writes'] = [];
    const deletes: Plan['deletes'] = [];
    for (const [k, g] of basketGroups) {
      const choice = survivor[k];
      if (choice !== 'target') {
        const keep = g.find((r) => r.key === choice) ?? g[0];
        writes.push({ source: keep.source, translation: keep.translation, from: keep.id });
      }
      for (const r of g) deletes.push({ source: r.source, from: r.id });
    }
    onPlan({ at: now(), variant: 'A', action: 'Gather', target, writes, deletes });
    rememberTarget(target);
    setBasket(new Map());
    setSurvivor({});
  };

  const head = (source: string) => (
    <>
      <span className={styles.source}>{source}</span>
      <span className={styles.gloss}>{glossOf(source, dicts)}</span>
    </>
  );

  return (
    <div className={styles.split}>
      <section className={styles.pane}>
        <div className={styles.toolbar}>
          <Search size={15} />
          <input
            autoFocus
            className={styles.search}
            placeholder="Search source or translation in every phrase, proper-noun and pattern dictionary…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <label className={styles.chip}>
            <input
              type="checkbox"
              className="lk-checkbox"
              checked={dupesOnly}
              onChange={(e) => setDupesOnly(e.target.checked)}
            />
            Duplicates only
          </label>
        </div>
        <div className={styles.meta}>
          {q.trim()
            ? hits.length +
              ' entries · ' +
              hitGroups.length +
              ' source groups' +
              (hitGroups.length > RESULT_GROUP_CAP ? ' · showing first ' + RESULT_GROUP_CAP : '')
            : rows.length +
              ' entries in ' +
              new Set(rows.map((r) => r.id)).size +
              ' dictionaries. Type to search.'}
        </div>
        <div className={styles.scroll}>
          {hitGroups.slice(0, RESULT_GROUP_CAP).map((g) => (
            <div key={groupKey(g[0])} className={styles.group}>
              <div className={styles.groupHead}>
                {head(g[0].source)}
                {inTarget(g[0].source) && <span className={styles.inTargetTag}>in target</span>}
                {g.length > 1 && <span className={styles.dupBadge}>×{g.length} dictionaries</span>}
                {g.length > 1 && (
                  <button className={styles.linkButton} onClick={() => addGroup(g)}>
                    <Plus size={13} /> all
                  </button>
                )}
              </div>
              {g.map((r) => (
                <div key={r.key} className={basket.has(r.key) ? styles.rowPicked : styles.row}>
                  {r.id === target ? (
                    <span className={styles.targetMark} title="This copy is in the target already">
                      <Check size={14} />
                    </span>
                  ) : (
                    <button
                      className={styles.addButton}
                      onClick={() => toggle(r)}
                      title="Add to basket"
                    >
                      {basket.has(r.key) ? <Check size={14} /> : <Plus size={14} />}
                    </button>
                  )}
                  <span className={styles.translation}>{r.translation}</span>
                  {r.semanticType && (
                    <span className={styles.sem}>{r.semanticType.slice(0, 3).toUpperCase()}</span>
                  )}
                  <Badge row={r} />
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>

      <aside className={styles.basket}>
        <div className={styles.basketTop}>
          {!target || picking ? (
            <DictionaryPickerPrototype
              family={families.size === 1 ? [...families][0] : null}
              selection={pickerSelection}
              value={target}
              onChange={(v) => {
                setTarget(v);
                setPicking(false);
              }}
            />
          ) : (
            <div className={styles.meta}>
              Target:{' '}
              <strong>
                {target.startsWith(NEW_PREFIX) ? newTargetLabel(target) : label(target)}
              </strong>{' '}
              <button className={styles.linkButton} onClick={() => setPicking(true)}>
                change
              </button>
            </div>
          )}
          <div className={styles.meta}>
            {!target
              ? 'No target yet: this is the basket. Choose a target to see what it will contain.'
              : targetDict
                ? label(target) + ' holds ' + targetSize + ' entries · ' + moving + ' coming in'
                : 'New dictionary · ' + moving + ' coming in'}
          </div>
        </div>
        <div className={styles.scroll}>
          {basketGroups.length === 0 && (
            <p className={styles.empty}>
              Add entries from any search. They stay here while you search again.
            </p>
          )}

          {collisions.length > 0 && (
            <div className={styles.sectionHead}>
              Conflicts <span className={styles.count}>{collisions.length}</span>
            </div>
          )}
          {collisions.map(([k, g]) => (
            <div key={k} className={styles.basketGroupClash}>
              <div className={styles.groupHead}>
                {head(g[0].source)}
                <span className={styles.clashBadge}>{survivor[k] ? 'resolved' : 'pick one'}</span>
              </div>
              {targetDict && g[0].source in targetDict && (
                <label className={styles.basketRow}>
                  <input
                    type="radio"
                    name={k}
                    checked={survivor[k] === 'target'}
                    onChange={() => setSurvivor((s) => ({ ...s, [k]: 'target' }))}
                  />
                  <span className={styles.translation}>
                    {entryFields(targetDict[g[0].source]).translation}
                  </span>
                  <span className={styles.inTargetTag}>already in target</span>
                </label>
              )}
              {g.map((r) => (
                <label key={r.key} className={styles.basketRow}>
                  <input
                    type="radio"
                    name={k}
                    checked={survivor[k] === r.key}
                    onChange={() => setSurvivor((s) => ({ ...s, [k]: r.key }))}
                  />
                  <span className={styles.translation}>{r.translation}</span>
                  <Badge row={r} />
                  <button className={styles.iconX} onClick={() => toggle(r)} title="Remove">
                    <X size={12} />
                  </button>
                </label>
              ))}
            </div>
          ))}

          {incoming.length > 0 && (
            <div className={styles.sectionHead}>
              {target ? 'Incoming' : 'Basket'}{' '}
              <span className={styles.count}>{incoming.length}</span>
            </div>
          )}
          {incoming.map(([k, g]) => (
            <div key={k} className={target ? styles.incoming : styles.basketLine}>
              {head(g[0].source)}
              <span className={styles.translation}>{g[0].translation}</span>
              <Badge row={g[0]} />
              <button className={styles.iconX} onClick={() => toggle(g[0])} title="Remove">
                <X size={12} />
              </button>
            </div>
          ))}

          {targetDict && (
            <>
              <button className={styles.sectionToggle} onClick={() => setShowExisting((s) => !s)}>
                {showExisting ? '▾' : '▸'} Already in target{' '}
                <span className={styles.count}>
                  {q.trim() ? existing.length + ' match “' + q.trim() + '”' : existing.length}
                </span>
              </button>
              {showExisting &&
                existing.slice(0, 300).map((e) => (
                  <div key={'e' + e.source} className={styles.existing}>
                    {head(e.source)}
                    <span className={styles.translation}>{e.translation}</span>
                  </div>
                ))}
              {showExisting && existing.length > 300 && (
                <div className={styles.meta}>first 300 shown; search to narrow</div>
              )}
            </>
          )}
        </div>
        <div className={styles.basketFoot}>
          {families.size > 1 && (
            <div className={styles.warn}>
              Mixed families: patterns would go to the pair&apos;s patterns half.
            </div>
          )}
          <button
            className={'primary ' + styles.bigButton}
            disabled={!target || moving === 0 || unresolved > 0}
            onClick={gather}
          >
            Gather {moving} into {target ? label(target) : '…'}
            {unresolved > 0 && ' (' + unresolved + ' to resolve)'}
          </button>
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- Variant B: Worklist

type Status = 'done' | 'skipped' | 'intentional';
type BFilter = 'all' | 'differ' | 'same' | 'inactive';

function VariantB({ dicts, groups, onPlan, isActive }: VariantProps) {
  const [filter, setFilter] = useState<BFilter>('differ');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [cursor, setCursor] = useState(0);
  const [pick, setPick] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  // Copies left out of the consolidation: untouched, they stay where they are.
  const [excluded, setExcluded] = useState<Record<string, string[]>>({});
  const isOut = (k: string, r: Row) => (excluded[k] ?? []).includes(r.key);
  const toggleOut = (k: string, r: Row) =>
    setExcluded((x) => {
      const cur = x[k] ?? [];
      return { ...x, [k]: cur.includes(r.key) ? cur.filter((c) => c !== r.key) : [...cur, r.key] };
    });

  const all = useMemo(
    () =>
      [...groups.entries()]
        .filter(([, g]) => g.length > 1)
        .sort((a, b) => b[1].length - a[1].length || a[1][0].source.localeCompare(b[1][0].source)),
    [groups]
  );
  const queue = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all.filter(([, g]) => {
      const differ = new Set(g.map((r) => r.translation)).size > 1;
      if (filter === 'differ' && !differ) return false;
      if (filter === 'same' && differ) return false;
      if (filter === 'inactive' && g.every((r) => r.active)) return false;
      if (s && !g.some((r) => r.hay.includes(s))) return false;
      return true;
    });
  }, [all, filter, q]);
  const idx = Math.min(cursor, Math.max(0, queue.length - 1));
  const current = queue[idx];
  const doneCount = queue.filter(([k]) => status[k]).length;

  const decide = (s: Status) => {
    if (!current) return;
    const [k, g] = current;
    if (s === 'done') {
      const included = g.filter((r) => !isOut(k, r));
      if (included.length === 0) return;
      const keep = included.find((r) => r.key === pick[k]) ?? included[0];
      const tgt = targets[k] ?? suggestTarget(included);
      const left = g.filter((r) => isOut(k, r));
      onPlan({
        at: now(),
        variant: 'B',
        action: left.length ? 'Consolidate ' + included.length + ' of ' + g.length : 'Consolidate',
        target: tgt,
        writes: [{ source: keep.source, translation: edit[k] ?? keep.translation, from: keep.id }],
        deletes: included
          .filter((r) => r.id !== tgt)
          .map((r) => ({ source: r.source, from: r.id })),
        note: left.length ? 'left alone: ' + left.map((r) => r.id).join(', ') : undefined,
      });
    } else {
      onPlan({
        at: now(),
        variant: 'B',
        action: s === 'skipped' ? 'Skip' : 'Mark intentional',
        target: '',
        writes: [],
        deletes: [],
        note: g[0].source,
      });
    }
    setStatus((st) => ({ ...st, [k]: s }));
    const next = queue.findIndex(([qk], i) => i > idx && !status[qk]);
    setCursor(next === -1 ? idx : next);
  };

  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement;
      const typing = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
      if (e.key === 'Enter' && (!typing || el.dataset.proto === 'translation')) {
        e.preventDefault();
        decide('done');
      } else if (typing) return;
      else if (e.key === 's') decide('skipped');
      else if (e.key === 'i') decide('intentional');
      else if (e.key === 'j') setCursor((c) => Math.min(c + 1, queue.length - 1));
      else if (e.key === 'k') setCursor((c) => Math.max(c - 1, 0));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const winStart = Math.max(0, idx - 60);
  return (
    <div className={styles.split}>
      <aside className={styles.queue}>
        <div className={styles.toolbar}>
          <input
            className={styles.search}
            placeholder="Narrow the queue…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setCursor(0);
            }}
          />
        </div>
        <div className={styles.chips}>
          {(['differ', 'same', 'inactive', 'all'] as BFilter[]).map((f) => (
            <button
              key={f}
              className={filter === f ? styles.chipOn : styles.chipOff}
              onClick={() => {
                setFilter(f);
                setCursor(0);
              }}
            >
              {
                {
                  differ: 'Translations differ',
                  same: 'Same translation',
                  inactive: 'Involves inactive',
                  all: 'All',
                }[f]
              }
            </button>
          ))}
        </div>
        <div className={styles.meta}>
          {doneCount} of {queue.length} decided · {all.length} duplicate groups in total
        </div>
        <div className={styles.scroll}>
          {queue.slice(winStart, idx + 120).map(([k, g], i) => (
            <button
              key={k}
              className={winStart + i === idx ? styles.queueItemOn : styles.queueItem}
              onClick={() => setCursor(winStart + i)}
            >
              <span className={styles.queueText}>
                <span className={styles.source}>{g[0].source}</span>
                <span className={styles.gloss}>{glossOf(g[0].source, dicts)}</span>
              </span>
              <span className={styles.count}>×{g.length}</span>
              {status[k] && <span className={styles.statusTag}>{status[k]}</span>}
            </button>
          ))}
        </div>
      </aside>

      <section className={styles.cardPane}>
        {!current ? (
          <p className={styles.empty}>Nothing in this queue.</p>
        ) : (
          (() => {
            const [k, g] = current;
            const included = g.filter((r) => !isOut(k, r));
            const keepKey = included.some((r) => r.key === pick[k])
              ? pick[k]
              : (included[0]?.key ?? '');
            const tgt = targets[k] ?? (included.length ? suggestTarget(included) : g[0].id);
            const left = g.length - included.length;
            return (
              <div className={styles.card}>
                <div className={styles.cardHead}>
                  <span className={styles.cardSource}>{g[0].source}</span>
                  <span className={styles.cardGloss}>{glossOf(g[0].source, dicts)}</span>
                </div>
                <div className={styles.meta}>
                  {g.length} copies · {new Set(g.map((r) => r.translation)).size} distinct
                  translations
                  {status[k] && ' · already ' + status[k]}
                </div>
                {g.map((r) => (
                  <label
                    key={r.key}
                    className={
                      isOut(k, r) ? styles.copyOut : keepKey === r.key ? styles.copyOn : styles.copy
                    }
                  >
                    <input
                      type="checkbox"
                      className="lk-checkbox"
                      title="Include this copy in the consolidation"
                      checked={!isOut(k, r)}
                      onChange={() => toggleOut(k, r)}
                    />
                    <input
                      type="radio"
                      name={'b' + k}
                      disabled={isOut(k, r)}
                      checked={keepKey === r.key}
                      onChange={() => setPick((p) => ({ ...p, [k]: r.key }))}
                    />
                    {keepKey === r.key ? (
                      <input
                        data-proto="translation"
                        className={styles.translationEdit}
                        value={edit[k] ?? r.translation}
                        onChange={(e) => setEdit((x) => ({ ...x, [k]: e.target.value }))}
                      />
                    ) : (
                      <span className={styles.translation}>{r.translation}</span>
                    )}
                    {r.semanticType && (
                      <span className={styles.sem}>{r.semanticType.slice(0, 3).toUpperCase()}</span>
                    )}
                    <Badge row={r} />
                    {isOut(k, r) && <span className={styles.leftTag}>left alone</span>}
                  </label>
                ))}
                {left > 0 && (
                  <div className={styles.meta}>
                    Consolidating {included.length} of {g.length}. The {left} unticked{' '}
                    {left === 1 ? 'copy stays' : 'copies stay'} where{' '}
                    {left === 1 ? 'it is' : 'they are'}, so this source stays a duplicate group.
                  </div>
                )}
                <div className={styles.cardTarget}>
                  Keep it in
                  <TargetPicker
                    dicts={dicts}
                    family={g[0].family}
                    value={tgt}
                    onChange={(v) => setTargets((t) => ({ ...t, [k]: v }))}
                  />
                  <span className={styles.meta}>
                    {tgt === suggestTarget(g) ? 'suggested: a base/generic copy wins' : ''}
                  </span>
                </div>
                <div className={styles.cardActions}>
                  <button
                    className={'primary ' + styles.bigButton}
                    disabled={included.length === 0}
                    onClick={() => decide('done')}
                  >
                    {left > 0
                      ? 'Consolidate ' + included.length + ' of ' + g.length
                      : 'Consolidate'}{' '}
                    <kbd>Enter</kbd>
                  </button>
                  <button
                    className={'secondary ' + styles.bigButton}
                    onClick={() => decide('skipped')}
                  >
                    Skip <kbd>S</kbd>
                  </button>
                  <button
                    className={'secondary ' + styles.bigButton}
                    onClick={() => decide('intentional')}
                  >
                    Intentional <kbd>I</kbd>
                  </button>
                  <span className={styles.meta}>J/K move through the queue</span>
                </div>
              </div>
            );
          })()
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- Variant C: Build the target

function VariantC({ dicts, rows, onPlan }: VariantProps) {
  const [target, setTarget] = useState('');
  const [q, setQ] = useState('');
  const [facet, setFacet] = useState<string | null>(null);
  const [staged, setStaged] = useState<Map<string, Row>>(new Map());
  const [choice, setChoice] = useState<Record<string, string>>({});

  const family: MoveFamily | null = target
    ? target.startsWith(NEW_PREFIX)
      ? 'lexical'
      : getMoveFamily(target)
    : null;
  const hits = useMemo(
    () => filterRows(rows, q).filter((r) => (!family || r.family === family) && r.id !== target),
    [rows, q, family, target]
  );
  const facets = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of hits) m.set(r.id, (m.get(r.id) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [hits]);
  const shown = facet ? hits.filter((r) => r.id === facet) : hits;

  const targetDict = target && !target.startsWith(NEW_PREFIX) ? (dicts[target] ?? {}) : {};
  const stagedBySource = useMemo(() => {
    const m = new Map<string, Row[]>();
    for (const r of staged.values()) m.set(r.source, [...(m.get(r.source) ?? []), r]);
    return [...m.entries()];
  }, [staged]);
  const conflicts = stagedBySource.filter(([s, g]) => g.length > 1 || s in targetDict);
  const clean = stagedBySource.filter(([s, g]) => g.length === 1 && !(s in targetDict));
  const unresolved = conflicts.filter(([s]) => !choice[s]).length;
  const existing = useMemo(() => {
    const s = q.trim().toLowerCase();
    return Object.entries(targetDict)
      .filter(([k]) => !shouldSkipKey(k))
      .filter(([k, v]) => !s || (k + '\t' + entryFields(v).translation).toLowerCase().includes(s))
      .slice(0, 100);
  }, [targetDict, q]);

  const stage = (list: Row[]) =>
    setStaged((st) => {
      const n = new Map(st);
      for (const r of list) n.set(r.key, r);
      return n;
    });
  const unstage = (r: Row) =>
    setStaged((st) => {
      const n = new Map(st);
      n.delete(r.key);
      return n;
    });

  const commit = () => {
    const writes: Plan['writes'] = [];
    for (const [s, g] of stagedBySource) {
      const c = choice[s];
      if (c === 'target') continue;
      const keep = g.find((r) => r.key === c) ?? g[0];
      writes.push({ source: s, translation: keep.translation, from: keep.id });
    }
    const deletes = [...staged.values()].map((r) => ({ source: r.source, from: r.id }));
    onPlan({ at: now(), variant: 'C', action: 'Commit', target, writes, deletes });
    setStaged(new Map());
    setChoice({});
  };

  return (
    <div className={styles.cWrap}>
      <div className={styles.cTop}>
        <span className={styles.cTopLabel}>Building</span>
        <TargetPicker
          dicts={dicts}
          family={null}
          value={target}
          onChange={(v) => {
            setTarget(v);
            setStaged(new Map());
          }}
        />
        <span className={styles.meta}>
          {target
            ? Object.keys(targetDict).length + ' entries now · ' + staged.size + ' incoming'
            : 'Choose or name the dictionary you are building.'}
        </span>
        <button
          className={'primary ' + styles.bigButton}
          disabled={!target || staged.size === 0 || unresolved > 0}
          onClick={commit}
        >
          Commit {staged.size}
          {unresolved > 0 && ' (' + unresolved + ' conflicts)'}
        </button>
      </div>
      <div className={styles.split}>
        <section className={styles.pane}>
          <div className={styles.toolbar}>
            <Search size={15} />
            <input
              className={styles.search}
              placeholder="Find entries to bring in…"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setFacet(null);
              }}
            />
            <button
              className={styles.linkButton}
              disabled={shown.length === 0}
              onClick={() => stage(shown.slice(0, 500))}
            >
              <ArrowRight size={13} /> all shown ({Math.min(shown.length, 500)})
            </button>
          </div>
          {facets.length > 0 && (
            <div className={styles.facets}>
              <button
                className={facet === null ? styles.chipOn : styles.chipOff}
                onClick={() => setFacet(null)}
              >
                all {hits.length}
              </button>
              {facets.slice(0, 14).map(([id, n]) => (
                <button
                  key={id}
                  className={facet === id ? styles.chipOn : styles.chipOff}
                  onClick={() => setFacet(id)}
                >
                  {label(id)} {n}
                </button>
              ))}
            </div>
          )}
          <div className={styles.scroll}>
            {shown.slice(0, 400).map((r) => (
              <div key={r.key} className={staged.has(r.key) ? styles.rowPicked : styles.row}>
                <span className={styles.source}>{r.source}</span>
                <span className={styles.translation}>{r.translation}</span>
                <Badge row={r} />
                <button
                  className={styles.addButton}
                  onClick={() => (staged.has(r.key) ? unstage(r) : stage([r]))}
                  title="Bring into target"
                >
                  {staged.has(r.key) ? <Check size={14} /> : <ArrowRight size={14} />}
                </button>
              </div>
            ))}
          </div>
        </section>
        <section className={styles.targetPane}>
          <div className={styles.basketHead}>{target ? label(target) : 'Target'}</div>
          <div className={styles.scroll}>
            {conflicts.map(([s, g]) => (
              <div key={s} className={styles.basketGroupClash}>
                <div className={styles.groupHead}>
                  <span className={styles.source}>{s}</span>
                  <span className={styles.clashBadge}>{choice[s] ? 'resolved' : 'conflict'}</span>
                </div>
                {s in targetDict && (
                  <label className={styles.basketRow}>
                    <input
                      type="radio"
                      name={'c' + s}
                      checked={choice[s] === 'target'}
                      onChange={() => setChoice((c) => ({ ...c, [s]: 'target' }))}
                    />
                    <span className={styles.translation}>
                      {entryFields(targetDict[s]).translation}
                    </span>
                    <span className={styles.meta}>already here</span>
                  </label>
                )}
                {g.map((r) => (
                  <label key={r.key} className={styles.basketRow}>
                    <input
                      type="radio"
                      name={'c' + s}
                      checked={choice[s] === r.key}
                      onChange={() => setChoice((c) => ({ ...c, [s]: r.key }))}
                    />
                    <span className={styles.translation}>{r.translation}</span>
                    <Badge row={r} />
                    <button className={styles.iconX} onClick={() => unstage(r)}>
                      <X size={12} />
                    </button>
                  </label>
                ))}
              </div>
            ))}
            {clean.map(([s, g]) => (
              <div key={s} className={styles.incoming}>
                <span className={styles.source}>{s}</span>
                <span className={styles.translation}>{g[0].translation}</span>
                <span className={styles.meta}>from {label(g[0].id)}</span>
                <button className={styles.iconX} onClick={() => unstage(g[0])}>
                  <X size={12} />
                </button>
              </div>
            ))}
            {existing.map(([s, v]) => (
              <div key={'e' + s} className={styles.existing}>
                <span className={styles.source}>{s}</span>
                <span className={styles.translation}>{entryFields(v).translation}</span>
              </div>
            ))}
            {!target && (
              <p className={styles.empty}>
                Pick a target above, or type a new topic name to start an empty one.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- shell

interface VariantProps {
  dicts: Dicts;
  rows: Row[];
  groups: Map<string, Row[]>;
  onPlan: (p: Plan) => void;
  isActive: boolean;
}

function readVariant(): VariantKey {
  const v = new URLSearchParams(window.location.search).get('variant');
  return VARIANTS.some((x) => x.key === v) ? (v as VariantKey) : 'A';
}

export default function WorkspacePrototype({
  dictionaries,
  activeProperNouns,
  isActive,
  onExit,
}: {
  dictionaries: Dicts;
  activeProperNouns: readonly string[];
  isActive: boolean;
  onExit: () => void;
}) {
  const [variant, setVariantState] = useState<VariantKey>(readVariant);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [panelOpen, setPanelOpen] = useState(true);

  const rows = useMemo(
    () => buildRows(dictionaries, activeProperNouns),
    [dictionaries, activeProperNouns]
  );
  const groups = useMemo(() => buildGroups(rows), [rows]);

  const setVariant = (v: VariantKey) => {
    const url = new URL(window.location.href);
    url.searchParams.set('variant', v);
    window.history.replaceState(null, '', url);
    setVariantState(v);
  };
  const step = (d: number) => {
    const i = VARIANTS.findIndex((x) => x.key === variant);
    setVariant(VARIANTS[(i + d + VARIANTS.length) % VARIANTS.length].key);
  };

  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft') step(-1);
      if (e.key === 'ArrowRight') step(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const props: VariantProps = {
    dicts: dictionaries,
    rows,
    groups,
    onPlan: (p) => setPlans((ps) => [p, ...ps]),
    isActive,
  };
  const name = VARIANTS.find((x) => x.key === variant)?.name;
  const dupGroups = [...groups.values()].filter((g) => g.length > 1).length;

  return (
    <div className={styles.root}>
      <div className={styles.banner}>
        <strong>Prototype</strong> · cross-dictionary workspace · {name} · reads the real
        dictionaries, writes nothing · {rows.length} entries, {dupGroups} duplicate groups
        <button className={styles.linkButton} onClick={onExit}>
          exit
        </button>
      </div>
      <div className={styles.body} key={variant}>
        {variant === 'A' && <VariantA {...props} />}
        {variant === 'B' && <VariantB {...props} />}
        {variant === 'C' && <VariantC {...props} />}
      </div>

      <div className={styles.statePanel}>
        <button className={styles.statePanelHead} onClick={() => setPanelOpen((o) => !o)}>
          Would commit ({plans.length}) {panelOpen ? '▾' : '▸'}
        </button>
        {panelOpen && (
          <pre className={styles.statePre}>
            {plans.length === 0
              ? 'Nothing yet. Gather / Consolidate / Commit append the plan here.'
              : plans
                  .slice(0, 8)
                  .map(
                    (p) =>
                      p.at +
                      '  ' +
                      p.variant +
                      ' ' +
                      p.action +
                      (p.target ? ' → ' + p.target : '') +
                      (p.note ? '  ' + p.note : '') +
                      (p.writes.length
                        ? '\n  write ' +
                          p.writes
                            .map((w) => w.source + '=' + w.translation + ' (from ' + w.from + ')')
                            .join('\n        ')
                        : '') +
                      (p.deletes.length
                        ? '\n  delete ' + p.deletes.map((d) => d.source + ' @' + d.from).join(', ')
                        : '')
                  )
                  .join('\n\n')}
          </pre>
        )}
      </div>

      <div className={styles.switcher}>
        <button
          className={styles.switchArrow}
          onClick={() => step(-1)}
          aria-label="Previous variant"
        >
          <ChevronLeft size={16} />
        </button>
        <span className={styles.switchLabel}>
          {variant} ({name})
        </span>
        <button className={styles.switchArrow} onClick={() => step(1)} aria-label="Next variant">
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
