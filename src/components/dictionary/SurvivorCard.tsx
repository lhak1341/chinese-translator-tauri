import React from 'react';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import {
  entryCapabilities,
  showsSemanticType,
  tierOf,
} from '../../utils/dictionary/DictionaryIdClassifier';
import { TIER_TAG } from '../../utils/dictionary/DictionaryPickerModel';
import type { ComparedField } from '../../utils/dictionary/DuplicateGroups';
import type { FamilyCopy } from '../../utils/dictionary/FamilyIndex';
import {
  toggleVariableType,
  type EntryFields,
  type EntryPatch,
} from '../../utils/dictionary/EntryValue';
import {
  SEMANTIC_TYPE_ABBREVIATIONS,
  SEMANTIC_TYPE_COLORS,
  SEMANTIC_TYPE_LIST,
  type SemanticType,
} from '../../constants/SemanticTypes';
import { BadgeChip, MetadataBadge, SemanticTypeToggleCell } from './TableBuildingBlocks';
import { extractPatternVariables } from '../../utils/dictionary/PatternEntryRules';
import type { CardCopy } from '../../utils/dictionary/SurvivorChoice';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

function semanticLabel(type: string): string {
  return SEMANTIC_TYPE_ABBREVIATIONS[type as SemanticType] ?? type;
}

/** A dictionary's readable name with its tier tag; the full id on hover. */
export function DictionaryName({ id }: { id: string }): React.ReactElement {
  return (
    <span className={styles.dictionary} title={id}>
      <span className={styles.dictionaryName}>{getDictionaryLabel(id)}</span>
      <span className={styles.tier}>{TIER_TAG[tierOf(id)]}</span>
    </span>
  );
}

/**
 * What a copy carries, read-only. Fields its dictionary's kind shows (`entryCapabilities`) are
 * plain; a field stored but not shown there (a type on a phrase with VAR off) is muted rather
 * than dropped, because the Worklist compares every stored field and a group must never sit
 * under *Differs* with copies that look the same.
 */
export function CopyMetadata({ copy }: { copy: FamilyCopy }): React.ReactElement {
  const { dictionaryId, fields } = copy;
  const capabilities = entryCapabilities(dictionaryId);
  const chips: { label: string; hidden: boolean }[] = [];
  if (capabilities.variableFlag === 'toggle') {
    chips.push({ label: fields.allowAsPatternVariable ? 'VAR' : 'no VAR', hidden: false });
  }
  if (fields.semanticType) {
    chips.push({
      label: semanticLabel(fields.semanticType),
      hidden: !showsSemanticType(dictionaryId, fields.allowAsPatternVariable),
    });
  }
  for (const [name, types] of Object.entries(fields.allowedVariableTypes)) {
    if (types.length > 0) {
      chips.push({
        label: `${name}: ${types.map(semanticLabel).join(', ')}`,
        hidden: !capabilities.variableTypes,
      });
    }
  }
  return (
    <span
      className={styles.metadata}
      title={chips.map((chip) => chip.label).join(' · ') || undefined}
    >
      {chips.map(({ label, hidden }) => (
        <span
          key={label}
          className={`${styles.metaChip} ${hidden ? styles.metaChipHidden : ''}`}
          title={hidden ? 'Saved, but not read in this dictionary' : undefined}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

function Differs({
  field,
  differs,
}: {
  field: ComparedField;
  differs: ReadonlySet<ComparedField>;
}) {
  if (!differs.has(field)) return null;
  return (
    <span className={styles.differsMark} title="The ticked copies disagree on this field">
      differs
    </span>
  );
}

export interface SurvivorCardProps {
  source: string;
  copies: readonly CardCopy[];
  survivorId: string | null;
  /** The dictionary the survivor will live in: its kind decides which fields show. */
  targetId: string;
  /** The survivor as it will be written. */
  fields: EntryFields;
  differs: ReadonlySet<ComparedField>;
  onToggleInclude: (dictionaryId: string) => void;
  onPickSurvivor: (dictionaryId: string) => void;
  onEdit: (patch: EntryPatch) => void;
  disabled?: boolean;
}

/**
 * The survivor card (GLOSSARY.md "Survivor card"): the copies of one source, each with an
 * include tick and a survivor pick, over the survivor's fields, every one editable and marked
 * where the ticked copies differ. Fields show as the home dictionary's kind treats them
 * (`entryCapabilities(targetId)`): a proper-noun home hides VAR and always shows the type.
 * Pure: the workspace module owns every value.
 */
export default function SurvivorCard({
  source,
  copies,
  survivorId,
  targetId,
  fields,
  differs,
  onToggleInclude,
  onPickSurvivor,
  onEdit,
  disabled,
}: SurvivorCardProps): React.ReactElement {
  const capabilities = entryCapabilities(targetId);
  const variables = [...extractPatternVariables(source)].filter((name) => name !== '#').sort();
  return (
    <div className={styles.survivor}>
      <div className={styles.copies} role="list" aria-label="Copies">
        {copies.map((copy) => {
          const label = getDictionaryLabel(copy.dictionaryId);
          return (
            <div
              key={copy.dictionaryId}
              className={`${styles.copy} ${copy.included ? '' : styles.copyExcluded}`}
              role="listitem"
            >
              <input
                type="checkbox"
                className="lk-checkbox"
                checked={copy.included}
                disabled={disabled === true || copy.locked}
                onChange={() => onToggleInclude(copy.dictionaryId)}
                aria-label={`Include ${label}`}
                title={
                  copy.locked ? 'The survivor replaces this copy' : 'Include in the consolidation'
                }
                tabIndex={0}
              />
              <input
                type="radio"
                name={`survivor-${source}`}
                checked={copy.dictionaryId === survivorId}
                disabled={disabled === true || !copy.included}
                onChange={() => onPickSurvivor(copy.dictionaryId)}
                aria-label={`Survivor ${label}`}
                title="Start the survivor from this copy"
                tabIndex={0}
              />
              <span className={styles.dictionary} title={copy.dictionaryId}>
                <span className={styles.dictionaryName}>{label}</span>
                <span className={styles.tier}>{TIER_TAG[tierOf(copy.dictionaryId)]}</span>
                {!copy.active && <span className={styles.inactiveMark}>inactive</span>}
              </span>
              <span className={styles.translation}>{copy.fields.translation}</span>
              <CopyMetadata copy={copy} />
            </div>
          );
        })}
      </div>

      <div className={styles.fields} aria-label="Survivor">
        <label className={styles.field}>
          <span className={styles.fieldLabel}>
            Translation <Differs field="translation" differs={differs} />
          </span>
          <input
            type="text"
            className={styles.translationInput}
            value={fields.translation}
            disabled={disabled}
            onChange={(e) => onEdit({ translation: e.target.value })}
            aria-label="Survivor translation"
            spellCheck={false}
          />
        </label>

        {capabilities.variableFlag === 'toggle' && (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>
              Variable <Differs field="allowAsPatternVariable" differs={differs} />
            </span>
            <MetadataBadge
              type="variable"
              active={fields.allowAsPatternVariable}
              onClick={() =>
                !disabled && onEdit({ allowAsPatternVariable: !fields.allowAsPatternVariable })
              }
            />
          </div>
        )}

        {showsSemanticType(targetId, fields.allowAsPatternVariable) && (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>
              Type <Differs field="semanticType" differs={differs} />
            </span>
            <SemanticTypeToggleCell
              activeType={fields.semanticType}
              onSelect={(type) => !disabled && onEdit({ semanticType: type })}
              patternSource={capabilities.variableTypes ? source : undefined}
              size="form"
              align="left"
              width="auto"
              rowLabel="Survivor"
            />
          </div>
        )}

        {capabilities.variableTypes &&
          variables.map((name) => (
            <div key={name} className={styles.field}>
              <span className={styles.fieldLabel}>
                {name} types <Differs field="allowedVariableTypes" differs={differs} />
              </span>
              <span className={styles.typeChips}>
                {SEMANTIC_TYPE_LIST.map((type) => {
                  const active = (fields.allowedVariableTypes[name] ?? []).includes(type);
                  return (
                    <BadgeChip
                      key={type}
                      label={SEMANTIC_TYPE_ABBREVIATIONS[type]}
                      active={active}
                      activeColor={SEMANTIC_TYPE_COLORS[type]}
                      onClick={() =>
                        !disabled &&
                        onEdit({
                          allowedVariableTypes: toggleVariableType(
                            fields.allowedVariableTypes,
                            name,
                            type
                          ),
                        })
                      }
                      title={`${active ? 'Remove' : 'Add'} ${type} for ${name}`}
                    />
                  );
                })}
              </span>
            </div>
          ))}
      </div>
    </div>
  );
}
