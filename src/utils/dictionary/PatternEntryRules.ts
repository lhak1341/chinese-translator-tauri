/**
 * Pattern-entry business rules: variable extraction, the X→Y→Z ordering
 * convention, and source/translation symmetry.
 *
 * Called by PersistTimeValidator.ts, the one entry validator the form and every
 * write share. The messages are shown as they are, in the form's footer and in the
 * toast of an edit made outside it, so a rule is worded here and nowhere else.
 */

import {
  PatternTemplateEngine,
  PATTERN_VARIABLE_LETTERS,
} from '../pattern/PatternTemplateEngine.js';

/**
 * Extracts the set of X/Y/Z/# pattern variables present in a string, using
 * PatternTemplateEngine.isVariableChar so a capital letter fused to a real
 * word (e.g. the Y in "Yến") is never misread as a variable.
 */
export function extractPatternVariables(str: string): Set<string> {
  const vars = new Set<string>();
  for (let i = 0; i < str.length; i++) {
    if (PatternTemplateEngine.isVariableChar(str, i)) {
      vars.add(str[i]);
    }
  }
  return vars;
}

/**
 * Counts standalone occurrences of a single variable letter in a string.
 */
function countVariableOccurrences(str: string, letter: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === letter && PatternTemplateEngine.isVariableChar(str, i)) count++;
  }
  return count;
}

function outOfOrder(letter: string, before: string): string {
  return `Source has "${letter}" but no "${before}": add "${before}" first, or remove "${letter}".`;
}

/**
 * Structural ordering: variables must be introduced X, then Y, then Z.
 * Y without X, or Z without Y, is invalid. Also rejects a variable letter
 * repeated within the source (each of X/Y/Z may appear at most once).
 */
export function checkVariableStructure(source: string): string | null {
  for (const letter of PATTERN_VARIABLE_LETTERS) {
    if (countVariableOccurrences(source, letter) > 1) {
      return `Source can use "${letter}" only once.`;
    }
  }

  const sourceVars = extractPatternVariables(source);
  if (sourceVars.has('Y') && !sourceVars.has('X')) {
    return outOfOrder('Y', 'X');
  }
  if (sourceVars.has('Z') && !sourceVars.has('Y')) {
    return outOfOrder('Z', 'Y');
  }
  return null;
}

/**
 * Full X/Y/Z/# symmetry: every variable in source must appear in translation,
 * and every variable in translation must appear in source.
 */
export function checkVariableSymmetry(source: string, translation: string): string | null {
  const sourceVars = extractPatternVariables(source);
  const translationVars = extractPatternVariables(translation);

  for (const variable of sourceVars) {
    if (!translationVars.has(variable)) {
      // The letter can be in plain sight and still not count (the X of "Xích" or "Xnày").
      const insideWord = translation.includes(variable)
        ? ` (the "${variable}" inside a word doesn't count)`
        : '';
      return `Translation is missing "${variable}"${insideWord}.`;
    }
  }
  for (const variable of translationVars) {
    if (!sourceVars.has(variable)) {
      return `Translation has "${variable}", but the source doesn't.`;
    }
  }
  return null;
}

/**
 * Full pattern-entry variable validation: structure first (cheap, source-only,
 * so it can run while the user is still typing the translation), then
 * symmetry once a translation is present.
 *
 * @param source - Pattern source string
 * @param translation - Translation string; when omitted or blank, only the
 *   structural check runs (used for live form-time feedback before the
 *   translation field is filled in)
 * @returns The first failing rule's error message, or null when valid
 */
export function validatePatternVariables(source: string, translation?: string): string | null {
  const structureError = checkVariableStructure(source);
  if (structureError) return structureError;

  if (translation !== undefined && translation.trim().length > 0) {
    return checkVariableSymmetry(source, translation);
  }

  return null;
}
