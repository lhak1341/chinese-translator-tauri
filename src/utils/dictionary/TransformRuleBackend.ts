import type { TransformRule } from '../../types/TransformRuleTypes';
import { validateTransformRule } from './TransformRuleValidation';
import { createAppFile, type AppFileReadable } from '../appFile';

/** Rules saved before 2026-08-24 hold `moveWords: number`, where any count but 0 meant relocate
 * (GLOSSARY.md "Transform Rule"). Runs before `validateTransformRule`, which would drop them. */
function migrateLegacyMoveWords(raw: unknown[]): unknown[] {
  return raw.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const legacy = item as Record<string, unknown> & { moveWords?: number };
    if (legacy.moveWords === undefined) return item;
    const { moveWords, ...rest } = legacy;
    return { ...rest, relocate: Boolean(moveWords) };
  });
}

function parseRules(data: unknown): { value: TransformRule[]; dropped: number } {
  const migrated = migrateLegacyMoveWords(Array.isArray(data) ? data : []);
  const value: TransformRule[] = [];
  for (const item of migrated) {
    const rule = validateTransformRule(item);
    if (rule) value.push(rule);
  }
  return { value, dropped: migrated.length - value.length };
}

/** `transform-rules.json` (GLOSSARY.md "App file"). A failed read throws, so that the Rules tab can
 * say why its list is empty. */
const rulesFile = createAppFile<TransformRule[]>({
  fileName: 'transform-rules.json',
  what: 'Transform Rules (transform-rules.json)',
  load: () => window.electronAPI.loadTransformRules(),
  save: (rules) => window.electronAPI.saveTransformRules(rules),
  parse: parseRules,
  onUnreadable: 'throw',
  saveError: 'Failed to save transform rules',
});

/** `transform-rules.json` as a view reads it: render with `useTransformRules`. */
export const transformRulesFile: AppFileReadable<TransformRule[]> = rulesFile.readable;

export interface LoadTransformRulesResult {
  rules: TransformRule[];
  droppedCount: number;
}

export async function loadTransformRules(): Promise<LoadTransformRulesResult> {
  const { value, dropped } = await rulesFile.read();
  return { rules: value, droppedCount: dropped };
}

/** One change to the rule list: computed from the rules it is applied to, and throwing when
 * that list makes it invalid (a conflict). */
export type RuleChange = (rules: TransformRule[]) => TransformRule[];

/**
 * Changes run one at a time, in the order they were committed, each against the rules that last
 * saved successfully, so a failed save drops only its own change, and the changes queued behind it
 * re-plan without it. A change that throws at its turn saves nothing.
 */
export function commitRuleChange(change: RuleChange): Promise<TransformRule[]> {
  return rulesFile.transform((current) => {
    const next = change(current);
    return { value: next, result: next };
  });
}

/** `null` while nothing is loaded. Replaced, never mutated. */
export function getTransformRulesSnapshot(): TransformRule[] | null {
  return rulesFile.snapshot();
}

export function invalidateTransformRules(): void {
  rulesFile.invalidate();
}
