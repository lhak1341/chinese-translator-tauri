import { isFictionProperNounsId, isProperNounsDict } from './DictionaryIdClassifier';

/**
 * See GLOSSARY.md "Dictionary preset". Applying one copies its dictionaries into the active list, so
 * editing a preset later changes no book that used it.
 *
 * Fiction is never in a preset. A book's fiction dictionary is its binding's, and a preset
 * carrying one novel's names into another book is the wrong-dictionary failure the binding
 * exists to prevent.
 */
export interface DictionaryPreset {
  name: string;
  dictionaries: readonly string[];
}

function isPresetDictionary(id: unknown): id is string {
  return typeof id === 'string' && isProperNounsDict(id) && !isFictionProperNounsId(id);
}

/** Reads element by element, so one malformed preset costs only itself. A second preset with a name
 * already taken is dropped. */
export function parseDictionaryPresets(raw: unknown): DictionaryPreset[] {
  if (!Array.isArray(raw)) return [];
  const presets: DictionaryPreset[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const { name, dictionaries } = entry as Record<string, unknown>;
    if (typeof name !== 'string' || !Array.isArray(dictionaries)) continue;
    const trimmed = name.trim();
    if (!trimmed || presets.some((preset) => preset.name === trimmed)) continue;
    presets.push({
      name: trimmed,
      dictionaries: [...new Set(dictionaries.filter(isPresetDictionary))],
    });
  }
  return presets;
}

/** Worded for the dialog, or `null` when the name is fine. `except` is the preset being renamed. */
export function presetNameProblem(
  presets: readonly DictionaryPreset[],
  name: string,
  except?: string
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'A preset needs a name.';
  if (trimmed !== except && presets.some((preset) => preset.name === trimmed)) {
    return `A preset named "${trimmed}" already exists.`;
  }
  return null;
}

/** Takes the non-fiction part of `active`. The caller checks the name first (`presetNameProblem`). */
export function withPresetSaved(
  presets: readonly DictionaryPreset[],
  name: string,
  active: readonly string[]
): DictionaryPreset[] {
  return [...presets, { name: name.trim(), dictionaries: active.filter(isPresetDictionary) }];
}

export function withPresetRenamed(
  presets: readonly DictionaryPreset[],
  oldName: string,
  newName: string
): DictionaryPreset[] {
  return presets.map((preset) =>
    preset.name === oldName ? { ...preset, name: newName.trim() } : preset
  );
}

export function withPresetDeleted(
  presets: readonly DictionaryPreset[],
  name: string
): DictionaryPreset[] {
  return presets.filter((preset) => preset.name !== name);
}

/** Turns nothing off. `skipped` names the dictionaries that no longer exist, which stay in the
 * preset. */
export function activeAfterPreset(
  active: readonly string[],
  preset: DictionaryPreset,
  exists: (dictionaryId: string) => boolean
): { activeProperNouns: string[]; changed: boolean; skipped: string[] } {
  const skipped = preset.dictionaries.filter((id) => !exists(id));
  const added = preset.dictionaries.filter(
    (id) => exists(id) && isPresetDictionary(id) && !active.includes(id)
  );
  return { activeProperNouns: [...active, ...added], changed: added.length > 0, skipped };
}

/** `presets` itself when none holds `oldId`. A `newId` a preset cannot hold (a demotion to fiction)
 * drops the dictionary instead. */
export function presetsAfterRename(
  presets: readonly DictionaryPreset[],
  oldId: string,
  newId: string
): readonly DictionaryPreset[] {
  if (!presets.some((preset) => preset.dictionaries.includes(oldId))) return presets;
  return presets.map((preset) => {
    if (!preset.dictionaries.includes(oldId)) return preset;
    const renamed = isPresetDictionary(newId)
      ? preset.dictionaries.map((id) => (id === oldId ? newId : id))
      : preset.dictionaries.filter((id) => id !== oldId);
    return { ...preset, dictionaries: [...new Set(renamed)] };
  });
}
