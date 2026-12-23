/**
 * Today's engine for `bun run finishing-check` (scripts/finishing-check.mjs): takes passages from
 * every book, translates them both ways with the book's own dictionaries and the real WASM binary,
 * and writes each passage with its two texts and the word choices behind the full translation.
 *
 * It runs under vitest for the same reason as scripts/explain/explain.harness.js: only vitest can
 * undo the suite's WASM mock. Reads app data and novels, writes only `CHECK_OUT`.
 */
import { test, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createTranslationEngine } from '../../src/utils/TranslationEngine.js';
import { isWasmPatternProcessorReady } from '../../src/utils/wasm/WasmPatternProcessor.js';
import { isConsumedSource, isPatternSource } from '../../src/utils/TranslationSourcePriority';

vi.mock(
  import('../../src/wasm/translation_wasm_core.js'),
  async (importOriginal) => await importOriginal()
);
vi.mock(import('../../src/utils/wasm/WasmSharedModule'), async () => {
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

const APP = process.env.CHECK_APP;
const PER_BOOK = Number(process.env.CHECK_PASSAGES);
/** The length of a passage: about a Reader window. */
const LENGTH = 1500;

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function loadDictionaries(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.endsWith('.trie.json'));
  return Object.fromEntries(files.map((f) => [f.slice(0, -5), readJson(path.join(dir, f))]));
}

/** The name dictionaries a book is read with, as `novels` in src-tauri/src/word_counts.rs has them. */
function activeFor(book) {
  const set = book.dictionarySet?.activeProperNouns ?? ['properNouns'];
  const own = book.binding?.fictionDictionary;
  return [...set.filter((id) => !id.startsWith('properNouns-f_')), ...(own ? [own] : [])];
}

/** A novel's text, by the encoding its book record says; without one, by what its bytes are. */
function decode(bytes, label) {
  if (label) return new TextDecoder(label).decode(bytes);
  const mark = bytes.subarray(0, 2).toString('hex');
  if (mark === 'fffe') return new TextDecoder('utf-16le').decode(bytes);
  if (mark === 'feff') return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

/** Passages spread evenly over a book, each from the start of a line to the end of one. */
function passagesOf(text) {
  const passages = [];
  for (let n = 0; n < PER_BOOK; n++) {
    const line = text.indexOf('\n', Math.floor((text.length * (n + 0.5)) / PER_BOOK)) + 1;
    const end = text.indexOf('\n', line + LENGTH);
    const passage = text.slice(line, end < 0 ? undefined : end + 1).slice(0, LENGTH * 4);
    if (line > 0 && passage.trim()) passages.push(passage);
  }
  return passages;
}

function kindOf(source) {
  if (isPatternSource(source)) return 'pattern';
  if (source.startsWith('number_conversion')) return 'number';
  if (source.startsWith('properNouns')) return 'name';
  return source === 'phrases' ? 'phrase' : 'character';
}

/** What a chunk's tokens were given, as [source range, kind, translation], from the chunk's place. */
function choicesOf(tokens, at) {
  const starts = [at];
  for (const token of tokens) {
    starts.push(starts.at(-1) + (token.originalValue ?? token.value).length);
  }
  const choices = [];
  tokens.forEach((token, i) => {
    if (token.translated == null || !token.translationSource) return;
    let last = i;
    for (let j = i + 1; j < tokens.length; j++) {
      const follower = tokens[j];
      if (follower.groupLeader === i && isConsumedSource(follower.translationSource)) last = j;
    }
    choices.push({
      source: { start: starts[i], end: starts[last + 1] },
      kind: kindOf(token.translationSource),
      translation: token.translated,
    });
  });
  return { choices, text: tokens.map((token) => token.originalValue ?? token.value).join('') };
}

test('today', { timeout: 3_600_000 }, async () => {
  const dictionaries = loadDictionaries(path.join(APP, 'dictionaries'));
  const library =
    readJson(path.join(APP, 'config.json')).libraryPath ||
    path.join(os.homedir(), 'Downloads/_FICTION');
  const books = [];
  let unread = 0;
  for (const book of Object.values(readJson(path.join(APP, 'books.json')))) {
    const file = path.join(library, book.lastKnownPath ?? '');
    if (!book.lastKnownPath || !fs.existsSync(file)) {
      unread++;
      continue;
    }
    const decoded = decode(fs.readFileSync(file), book.encodingLabel);
    const active = activeFor(book);
    const engine = createTranslationEngine();
    await engine.initialize(dictionaries, { activeProperNouns: active });
    // Full translation's finishing on the character-only reading's words.
    const oneByOne = createTranslationEngine();
    const { characters, punctuation } = dictionaries;
    await oneByOne.initialize({ characters, punctuation }, { activeProperNouns: [] });
    oneByOne.numberProcessor.processTokens = () => {};
    if (!isWasmPatternProcessorReady()) throw new Error('the pattern processor is not running');

    let text = '';
    let choices = [];
    const postProcess = engine.postProcess.bind(engine);
    engine.postProcess = (tokens, options) => {
      const at = options.chunkCharOffset ?? 0;
      const chunk = choicesOf(tokens, at);
      if (!text.startsWith(chunk.text, at)) throw new Error(`a chunk is not at its place, ${at}`);
      choices.push(...chunk.choices);
      return postProcess(tokens, options);
    };

    const passages = [];
    // Both engines read NFC, so the ranges of the choices count one text.
    for (const passage of passagesOf(decoded.replace(/\r\n?/g, '\n').normalize('NFC'))) {
      text = passage;
      choices = [];
      const full = (await engine.translateWithSegments(text)).translatedText;
      const characterOnly = (await engine.translateWithCharactersOnly(text)).translatedText;
      const charactersAsFull = (await oneByOne.translateWithSegments(text)).translatedText;
      choices.sort((a, b) => a.source.start - b.source.start);
      passages.push({ text, choices, today: { full, characterOnly, charactersAsFull } });
    }
    engine.destroy();
    oneByOne.destroy();
    books.push({ title: book.title, active, passages });
  }
  fs.writeFileSync(process.env.CHECK_OUT, JSON.stringify({ books, unread }));
});
