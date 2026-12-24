/**
 * The harness behind `bun run explain` (scripts/explain-translation.mjs): translates one text with
 * the real engine, the real WASM binary and the production dictionaries, and writes a report of
 * which phase claimed each span and why Phase 1 bound each pattern variable as it did.
 *
 * It runs under vitest (its own config, `scripts/explain/vitest.config.mjs`, so the main suite
 * never collects it) because only vitest can undo the suite's WASM mock the way
 * `TranslationEngine.phase1.test.js` does. Reads app data, writes only `EXPLAIN_OUT` and, for the
 * native engine's run, the active name dictionaries to `EXPLAIN_ACTIVE`.
 */
import { test, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createTranslationEngine } from '../../src/utils/TranslationEngine.js';
import { activePatternIds } from '../../src/utils/reader/CandidatePatternCoverage';
import { activeProperNounsOfBook } from '../../src/utils/reader/records/BindingActivation';
import { validateBookRecord } from '../../src/utils/reader/records/BookRecordValidation';
import { isSemanticTokenType } from '../../src/utils/TokenHelpers';

const capture = vi.hoisted(() => ({ calls: [], current: null }));

vi.mock(
  '../../src/wasm/translation_wasm_core.js',
  async (importOriginal) => await importOriginal()
);
vi.mock('../../src/utils/wasm/WasmSharedModule', async () => {
  const core = await import('../../src/wasm/translation_wasm_core.js');
  const fsm = await import('fs');
  let loading;
  return {
    loadSharedWasmModule: () =>
      (loading ??= core.default({
        module_or_path: fsm.readFileSync('src/wasm/translation_wasm_core_bg.wasm'),
      })),
  };
});
vi.mock('../../src/utils/pattern/PatternVariableCache.js', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    buildPatternVariableCache: (tokens, options) => {
      const cache = mod.buildPatternVariableCache(tokens, options);
      capture.current = { tokens, cache, raw: [], checked: [], kept: [], dropped: [] };
      capture.calls.push(capture.current);
      return cache;
    },
  };
});
vi.mock('../../src/utils/wasm/WasmPatternProcessor.js', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    processTokensWasm: async (...args) => {
      // Chunks are translated concurrently: take this call's record before the first await.
      const record = capture.current;
      const response = await mod.processTokensWasm(...args);
      if (record) record.raw = response.results ?? [];
      return response;
    },
  };
});

vi.mock('../../src/utils/pattern/NameSplitGuard', async (importOriginal) => {
  const mod = await importOriginal();
  return {
    ...mod,
    dropNameSplittingResults: (results, tokens, nameSpanAt) => {
      const decision = mod.dropNameSplittingResults(results, tokens, nameSpanAt);
      const record = capture.calls.find((c) => c.tokens === tokens);
      if (record) Object.assign(record, { checked: results, ...decision });
      return decision;
    },
  };
});

const APP = process.env.EXPLAIN_APP;
const TEXT = process.env.EXPLAIN_TEXT;
const BOOK = process.env.EXPLAIN_BOOK || '';

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function loadDictionaries(dir) {
  const dicts = {};
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith('.json') && !f.endsWith('.trie.json')) {
      dicts[f.slice(0, -5)] = readJson(path.join(dir, f));
    }
  }
  return dicts;
}

/** The active proper-noun list the app would use: config's, or a book's own set and fiction dictionary. */
function resolveActive() {
  const config = readJson(path.join(APP, 'config.json'));
  if (!BOOK) {
    return {
      active: config.activeProperNouns ?? ['properNouns'],
      from: 'config.json activeProperNouns (the Translator tab, or the book open last)',
    };
  }
  const books = Object.entries(readJson(path.join(APP, 'books.json'))).map(([id, raw]) =>
    validateBookRecord(id, raw)
  );
  const hits = books.filter((b) => b?.title.includes(BOOK));
  if (hits.length !== 1) {
    const names = hits.map((b) => b.title).join(' | ');
    throw new Error(`--book "${BOOK}" matched ${hits.length} books${names ? ': ' + names : ''}`);
  }
  const b = hits[0];
  return {
    active: activeProperNounsOfBook(b),
    from: `book "${b.title}" (its dictionary set + fiction dictionary)`,
  };
}

const semText = (tokens, from, to) =>
  tokens
    .slice(from, to + 1)
    .filter((t) => isSemanticTokenType(t.type))
    .map((t) => t.originalValue ?? t.value)
    .join('');

function claims(tokens) {
  const lines = [];
  tokens.forEach((t, i) => {
    if (!isSemanticTokenType(t.type) || t.translated === null || t.translated === undefined) return;
    let end = i;
    tokens.forEach((f, j) => {
      if (j > i && f.groupLeader === i && String(f.translationSource ?? '').endsWith('_consumed'))
        end = j;
    });
    lines.push(
      `  ${semText(tokens, i, end)}  →  ${JSON.stringify(t.translated)}   [${t.translationSource}]`
    );
  });
  return lines;
}

function patternEntry(dicts, patternIds, original) {
  for (const id of patternIds) {
    const entry = dicts[id]?.[original];
    if (entry !== undefined)
      return { id, entry: typeof entry === 'string' ? { translation: entry } : entry };
  }
  return { id: '?', entry: {} };
}

function explainResult(result, call, dicts, patternIds, lines, label) {
  const original = result.pattern?.originalPattern ?? '?';
  const { id, entry } = patternEntry(dicts, patternIds, original);
  const span = semText(call.tokens, result.startIndex, result.endIndex);
  lines.push(
    `  ${label}${original} (${id}) over ${span}  →  ${JSON.stringify(result.translation)}`
  );
  // Semantic text of the whole chunk, and where this result starts in it.
  const full = semText(call.tokens, 0, call.tokens.length - 1);
  const base = semText(call.tokens, 0, result.startIndex - 1).length;
  // A result's variables hold the bound TRANSLATIONS (X → "chúng ta"), so the source text of
  // each is recovered from the cache: the longest key in the span, after the previous variable,
  // whose translation is that value. A nested pattern's result is not in the cache.
  const names = Object.keys(result.variables ?? {}).sort(
    (a, b) => original.indexOf(a) - original.indexOf(b)
  );
  let from = 0;
  for (const name of names) {
    const translated = result.variables[name];
    const keys = Object.entries(call.cache)
      .filter(([key, info]) => info.translation === translated && span.indexOf(key, from) >= 0)
      .sort(
        (a, b) => b[0].length - a[0].length || span.indexOf(a[0], from) - span.indexOf(b[0], from)
      );
    const allowed = entry.allowedVariableTypes?.[name];
    const allows = allowed ? `   ${name} allows: ${allowed.join(', ')}` : `   ${name}: any type`;
    if (keys.length === 0) {
      lines.push(
        `      ${name} = ${JSON.stringify(translated)}  (a nested pattern's result)${allows}`
      );
      continue;
    }
    const [value, hit] = keys[0];
    const at = span.indexOf(value, from);
    from = at + value.length;
    lines.push(
      `      ${name} = ${value} → ${JSON.stringify(translated)}  (${hit.type ?? 'untyped'}, ${hit.source})${allows}`
    );
    const offset = base + at;
    const longer = Object.entries(call.cache)
      .filter(([key]) => key.length > value.length && full.startsWith(key, offset))
      .sort((a, b) => b[0].length - a[0].length);
    // The pattern's literal text right after this variable (的 after X in X的Y), if any.
    const rest = original.slice(original.indexOf(name) + name.length);
    const literalAfter = rest.slice(0, rest.search(/[XYZ#]|$/));
    for (const [key, info] of longer) {
      const typeOk = !allowed || allowed.includes(info.type ?? '');
      const swallows = literalAfter !== '' && full.startsWith(literalAfter, offset + value.length);
      const why = swallows
        ? `cannot fit: it covers the literal "${literalAfter}" the pattern needs after ${name}`
        : typeOk
          ? 'type allowed: refused by the rest of the pattern (the literal after it, or a better-scoring match)'
          : `refused: type "${info.type}" is not in ${name}'s allowed types`;
      lines.push(
        `        longer candidate ${key}  (${info.type ?? 'untyped'}, ${info.source}) — ${why}`
      );
    }
  }
}

test('explain', async () => {
  const dicts = loadDictionaries(path.join(APP, 'dictionaries'));
  const { active, from } = resolveActive();
  fs.writeFileSync(process.env.EXPLAIN_ACTIVE, JSON.stringify(active));
  const engine = createTranslationEngine();
  await engine.initialize(dicts, { activeProperNouns: active });

  const chunks = [];
  const postProcess = engine.postProcess.bind(engine);
  engine.postProcess = (tokens, options) => {
    chunks.push(claims(tokens));
    return postProcess(tokens, options);
  };

  const result = await engine.translateWithSegments(TEXT);
  const patternIds = activePatternIds(active).filter((id) => dicts[id]);

  const out = [];
  out.push(`Text:    ${TEXT}`);
  out.push(`Output:  ${result.translatedText}`);
  out.push(`Active proper nouns (${from}):`);
  out.push(`  ${active.join(', ')}`);
  out.push(`Active patterns: ${patternIds.join(', ')}`);
  out.push('');
  out.push(
    'Who claimed each span (Phase 1 pattern sources end in _pattern / hierarchical_pattern):'
  );
  chunks.forEach((lines, i) => {
    if (chunks.length > 1) out.push(` chunk ${i + 1}`);
    out.push(...(lines.length ? lines : ['  (nothing)']));
  });
  out.push('');
  out.push('Phase 1 (patterns):');
  if (engine.patternStore.enabled === false)
    out.push('  Phase 1 is DISABLED in this engine (PatternStore.enabled = false)');
  if (capture.calls.length === 0) out.push('  the matcher was never called');
  for (const call of capture.calls) {
    if (call.raw.length === 0)
      out.push(`  ${semText(call.tokens, 0, call.tokens.length - 1)}: no pattern matched`);
    for (const r of call.kept) explainResult(r, call, dicts, patternIds, out, '');
    for (const { result: r, name } of call.dropped) {
      const id =
        engine.dictionaryManager.findMatchesAtToken(call.tokens, name.start, active)[0]
          ?.dictionary ?? '?';
      const word = `${semText(call.tokens, name.start, name.end)} (${id})`;
      const sameSpan = name.start === r.startIndex && name.end === r.endIndex;
      const why = sameSpan
        ? `the name ${word} covers its exact span`
        : `the longer name ${word} overlaps it`;
      explainResult(r, call, dicts, patternIds, out, `DROPPED (ADR-116: ${why}) `);
    }
    // The bounds check runs before the guard, so what the guard never saw failed it.
    for (const r of call.raw.filter((raw) => !call.checked.includes(raw)))
      explainResult(r, call, dicts, patternIds, out, 'OUT OF BOUNDS (a matcher bug) ');
    const names = [];
    call.tokens.forEach((t, pos) => {
      if (!isSemanticTokenType(t.type)) return;
      const m = engine.dictionaryManager.findMatchesAtToken(call.tokens, pos, active)[0];
      if (m) names.push(`${m.word} (${m.dictionary ?? '?'})`);
    });
    out.push(
      `  proper nouns Phase 2's lookup finds here: ${names.length ? names.join(', ') : 'none'}`
    );
  }
  fs.writeFileSync(process.env.EXPLAIN_OUT, out.join('\n') + '\n');
}, 300_000);
