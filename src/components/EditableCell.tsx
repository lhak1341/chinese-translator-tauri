import type React from 'react';
import styles from '../styles/RulesManager.module.css';
import { useInlineFieldEdit, type InlineFieldEdit } from '../hooks/useInlineFieldEdit';

interface RenderProps {
  value: string;
  type?: 'text' | 'number';
  placeholder?: string;
  label: string;
  inputClassName?: string;
  spanClassName?: string;
  title?: string;
  maxLength?: number;
  /** What the span shows instead of the plain value (a pattern's highlighted variables). */
  display?: React.ReactNode;
}

function renderEditableCell(edit: InlineFieldEdit, props: RenderProps) {
  const {
    value,
    type = 'text',
    placeholder,
    label,
    inputClassName,
    spanClassName,
    title = 'Click to edit',
    maxLength,
    display,
  } = props;

  if (edit.editing) {
    return (
      <input
        type={type}
        min={type === 'number' ? 0 : undefined}
        maxLength={maxLength}
        autoFocus
        aria-label={label}
        className={inputClassName}
        value={edit.tempValue}
        readOnly={edit.isSaving}
        onChange={(e) => edit.handleChange(e.target.value)}
        onBlur={() => edit.commitEdit()}
        onKeyDown={edit.onKeyDown}
      />
    );
  }
  return (
    <span
      onClick={edit.startEdit}
      className={[value ? undefined : styles.placeholderText, spanClassName]
        .filter(Boolean)
        .join(' ')}
      style={{ cursor: 'pointer' }}
      title={title}
      aria-label={label}
    >
      {display ?? (value || placeholder || '—')}
    </span>
  );
}

/** Click-to-edit text/number cell that holds its own edit state (the Rules table). */
function EditableCell({
  value,
  onCommit,
  allowEmpty,
  ...renderProps
}: RenderProps & {
  onCommit: (newValue: string) => Promise<void>;
  /** Commit an emptied cell (as `''`) — for an optional field, where clearing is an edit. */
  allowEmpty?: boolean;
}) {
  const edit = useInlineFieldEdit(value, onCommit, { allowEmpty });
  return renderEditableCell(edit, { value, ...renderProps });
}

/**
 * For a caller that owns the `useInlineFieldEdit` because it needs `.editing` itself, e.g. to hide
 * a sibling badge mid-edit (`MatchRow` in `RuleMatchesModal.tsx`).
 */
export function ControlledEditableCell({
  edit,
  value,
  ...renderProps
}: RenderProps & { edit: InlineFieldEdit }) {
  return renderEditableCell(edit, { value, ...renderProps });
}

export default EditableCell;
