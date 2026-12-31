import { inDisplayOrder, isProperNounsDict } from '../dictionary/DictionaryIdClassifier';
import {
  defaultSemanticType,
  initialEntryGuess,
  matchingRule,
} from '../dictionary/TransformRuleEngine';
import type { NewEntry } from '../dictionary/DictionaryEdit';
import type { DictionaryContextInterface, DictionaryData } from '../../types/DictionaryTypes';
import type { TransformRule } from '../../types/TransformRuleTypes';
import type { SemanticType } from '../../constants/SemanticTypes';
import type { Candidate } from '../../types/ReaderTypes';
import type { RankedCandidate } from './CandidateRanking';
import { quickAddChoices, quickAddTarget } from '../dictionary/QuickAddTarget';
import type { QuickAddView } from '../dictionary/QuickAddTarget';

type Dictionaries = Readonly<Record<string, object | undefined>>;

/** The row's "Add to" dropdown, opening on the dictionary Cmd-5 would add to.
 *
 * Every choice is a proper-nouns dictionary, and a row relies on it: `candidateType` reads the
 * target only as proper nouns or not, so the ranking's answer for `opened` is the row's answer for
 * every choice. Config is not trusted for this: a hand-edited `activeProperNouns` naming another
 * kind still opens on `properNouns`. */
export function candidateAddChoices(
  view: QuickAddView | null,
  dictionaries: Dictionaries
): { opened: string; choices: string[] } {
  const target = quickAddTarget('properNoun', view, dictionaries);
  // A proper-noun target is always `open`; `none` is Cmd-6's.
  const opened =
    target.kind === 'open' && isProperNounsDict(target.dictionaryId)
      ? target.dictionaryId
      : 'properNouns';
  const properNouns = Object.keys(dictionaries).filter(isProperNounsDict);
  const choices = inDisplayOrder(quickAddChoices(view, properNouns, opened), opened);
  return { opened, choices };
}

/** Whether a dictionary the row can add to holds `text`, whoever added it. */
export function isCandidateAdded(
  text: string,
  dictionaries: Dictionaries,
  choices: readonly string[]
): boolean {
  return choices.some(
    (id) =>
      isProperNounsDict(id) && Object.prototype.hasOwnProperty.call(dictionaries[id] ?? {}, text)
  );
}

/** Where the type a row arrives with comes from. A type the reader picked is not in it. */
export function typeProvenance(
  rules: TransformRule[],
  source: string,
  dictionaryId: string
): string {
  const match = matchingRule(rules, source, dictionaryId);
  if (match) return `${match.semanticType}, from the rule ${match.key}`;
  return `${defaultSemanticType(dictionaryId) || 'none'}, the default: no matching rule`;
}

/** The type a row arrives with: `initialEntryGuess(...).semanticType`, without building its gloss.
 * `ruled`: from a matching rule, not the default. */
export function candidateType(
  rules: TransformRule[],
  source: string,
  target: string
): { semanticType: SemanticType | ''; ruled: boolean } {
  const match = matchingRule(rules, source, target);
  return match
    ? { semanticType: match.semanticType, ruled: true }
    : { semanticType: defaultSemanticType(target), ruled: false };
}

export interface CandidateAddRow {
  text: string;
  dictionaryId: string;
  translation: string;
  semanticType: SemanticType | '';
}

export interface CandidateAdder {
  choices: string[];
  opened: string;
  isAdded: (text: string) => boolean;
  /** The translation the Add form would seed for `text` in `dictionaryId`. */
  guess: (text: string, dictionaryId: string) => string;
  /** Rejects with the reason it failed. A `semanticType` of '' writes none. */
  add: (
    text: string,
    dictionaryId: string,
    translation: string,
    semanticType: SemanticType | ''
  ) => Promise<void>;
  /** Writes every row, each to its own dictionary, as one edit (one Undo); rejects with the
   * reason, writing nothing, when any row is refused. */
  addAll: (rows: CandidateAddRow[]) => Promise<void>;
  /** `typeProvenance`'s sentence, for the unfolded row. */
  typeNote: (text: string, dictionaryId: string) => string;
  /** `rankCandidates` for the opened dictionary. The panel re-ranks when its identity changes. */
  rank: (candidates: readonly Candidate[]) => RankedCandidate[];
}

export type CandidateWriters = Pick<DictionaryContextInterface, 'addEntry' | 'addEntries'>;

export interface CandidateAdderInputs {
  /** `candidateAddChoices` over the quick-add view the run read. */
  addChoices: { opened: string; choices: string[] };
  /** The Dictionary Store as it is now, not as the run read it: an added row leaves the list. */
  dictionaries: Record<string, DictionaryData>;
  rules: TransformRule[];
  /** Built by the caller over the rules and `addChoices.opened` only, so an Add (new
   * dictionaries, a new adder) keeps it and the list is not re-ranked. */
  rank: CandidateAdder['rank'];
  writers: CandidateWriters;
}

function candidateEntry(row: CandidateAddRow): NewEntry {
  return {
    dictionaryId: row.dictionaryId,
    source: row.text,
    translation: row.translation.trim(),
    metadata: { allowAsPatternVariable: false, semanticType: row.semanticType || undefined },
  };
}

/** GLOSSARY.md "Candidate row Add". No React, so the panel's tests build the real one over fake
 * writers. */
export function createCandidateAdder({
  addChoices: { opened, choices },
  dictionaries,
  rules,
  rank,
  writers,
}: CandidateAdderInputs): CandidateAdder {
  return {
    opened,
    choices,
    isAdded: (text) => isCandidateAdded(text, dictionaries, choices),
    guess: (text, dictionaryId) =>
      initialEntryGuess(rules, dictionaries, text, dictionaryId).translation,
    typeNote: (text, dictionaryId) => typeProvenance(rules, text, dictionaryId),
    rank,
    add: async (text, dictionaryId, translation, semanticType) => {
      const entry = candidateEntry({ text, dictionaryId, translation, semanticType });
      await writers.addEntry(entry.dictionaryId, entry.source, entry.translation, entry.metadata);
    },
    addAll: (rows) => writers.addEntries(rows.map(candidateEntry)),
  };
}
