/**
 * The messages are shown as they are, in the form's footer and in the toast of an edit made outside
 * it, so a rule is worded here and nowhere else.
 */

import {
  PatternTemplateEngine,
  PATTERN_VARIABLE_LETTERS,
} from '../pattern/PatternTemplateEngine.js';

export function extractPatternVariables(str: string): Set<string> {
  const vars = new Set<string>();
  for (let i = 0; i < str.length; i++) {
    if (PatternTemplateEngine.isVariableChar(str, i)) {
      vars.add(str[i]);
    }
  }
  return vars;
}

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

/** X, Y and Z must be introduced in that order, and no variable, `#` included, may repeat. */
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

/** Checks only the structure while `translation` is absent or blank, so the form can show a message
 * before it is typed. */
export function validatePatternVariables(source: string, translation?: string): string | null {
  const structureError = checkVariableStructure(source);
  if (structureError) return structureError;

  if (translation !== undefined && translation.trim().length > 0) {
    return checkVariableSymmetry(source, translation);
  }

  return null;
}
