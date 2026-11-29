// Every `var(--name)` with no fallback names a custom property something defines. One that
// nothing defines resolves to whatever the element inherits, with no error (`src/styles/CLAUDE.md`,
// "Same property, different referent"): `--muted-text` was deleted on 2026-01-15 and five uses
// kept rendering in the full text colour for ten months.
//
// Defined means: declared in a stylesheet (the app's, or the vendored kit's), or written at
// runtime by the Appearance writer (read off `applyAppearanceToCssVars` itself, not copied here).
// A property set only inline (`style={{ '--c': … }}`) needs a stylesheet default before a bare
// `var()` reads it, as `--c` has in `DictionaryEntry.module.css`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyAppearanceToCssVars } from '../../utils/ui/AppearanceReducer';
import { DEFAULT_APPEARANCE } from '../../utils/appearanceConfig';

const root = path.resolve(__dirname, '../../..');
const srcDir = path.join(root, 'src');
const kitDir = path.join(root, 'vendor/lhak-style/dist');

function walk(dir: string, keep: (file: string) => boolean): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === '__tests__' || name === 'node_modules' ? [] : walk(full, keep);
    }
    return keep(full) ? [full] : [];
  });
}

const isCss = (f: string) => f.endsWith('.css');
const isCode = (f: string) => /\.(tsx?|jsx?)$/.test(f) && !/\.d\.ts$/.test(f);
const srcFiles = walk(srcDir, (f) => isCss(f) || isCode(f));
const kitCss = walk(kitDir, isCss);

function declared(): Set<string> {
  const names = new Set<string>();
  for (const file of [...srcFiles.filter(isCss), ...kitCss]) {
    for (const m of readFileSync(file, 'utf8').matchAll(/(--[\w-]+)\s*:/g)) names.add(m[1]!);
  }
  applyAppearanceToCssVars(DEFAULT_APPEARANCE);
  const style = document.documentElement.style;
  for (let i = 0; i < style.length; i++) names.add(style[i]!);
  return names;
}

/** Each `var(--name)` with nothing after the name, as `file:line: --name`. */
function bareUses(): { at: string; name: string }[] {
  return srcFiles.flatMap((file) =>
    readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        [...line.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => ({
          at: `${path.relative(root, file)}:${i + 1}`,
          name: m[1]!,
        }))
      )
  );
}

describe('CSS custom properties', () => {
  const names = declared();
  const uses = bareUses();

  it('reads every source of definitions, the runtime writer included', () => {
    expect(names).toContain('--lk-accent'); // the kit's tokens.css
    expect(names).toContain('--surface-color'); // index.css
    expect(names).toContain('--full-translation-size'); // applyAppearanceToCssVars
    expect(names).toContain('--ui-font'); // applyAppearanceToCssVars
    expect(uses.length).toBeGreaterThan(50);
  });

  it('every var() with no fallback names a defined property', () => {
    const undefinedUses = uses
      .filter(({ name }) => !names.has(name))
      .map(({ at, name }) => `${at}: ${name}`);
    expect(undefinedUses).toEqual([]);
  });
});
