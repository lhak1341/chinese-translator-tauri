import { useState, useEffect, useCallback } from 'react';
import type React from 'react';
import { isSubmitEnter } from '../utils/ui/SubmitEnter';

export interface InlineFieldEdit {
  editing: boolean;
  tempValue: string;
  startEdit: () => void;
  handleChange: (v: string) => void;
  commitEdit: () => Promise<void>;
  cancelEdit: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

/**
 * `currentValue` must be the live prop, since the field shows it again after a save.
 *
 * `onCommit` gets the trimmed value, only when it differs from `currentValue` and is non-empty —
 * or, with `allowEmpty`, empty too: for an optional field, where clearing is an edit (e.g. a
 * Transform Rule's length limit or label). If it throws, the field resets and closes.
 */
export function useInlineFieldEdit(
  currentValue: string,
  onCommit: (newValue: string) => Promise<void>,
  { allowEmpty = false }: { allowEmpty?: boolean } = {}
): InlineFieldEdit {
  const [editing, setEditing] = useState(false);
  const [tempValue, setTempValue] = useState(currentValue);

  useEffect(() => {
    if (!editing) setTempValue(currentValue);
  }, [currentValue, editing]);

  const startEdit = useCallback(() => setEditing(true), []);
  const handleChange = useCallback((v: string) => setTempValue(v), []);

  const cancelEdit = useCallback(() => {
    setTempValue(currentValue);
    setEditing(false);
  }, [currentValue]);

  const commitEdit = useCallback(async () => {
    const trimmed = tempValue.trim();
    if (trimmed !== currentValue && (trimmed || allowEmpty)) {
      try {
        await onCommit(trimmed);
      } catch {
        setTempValue(currentValue);
        setEditing(false);
        return;
      }
    }
    setEditing(false);
  }, [tempValue, currentValue, onCommit, allowEmpty]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (isSubmitEnter(e)) {
        e.preventDefault();
        void commitEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit();
      }
    },
    [commitEdit, cancelEdit]
  );

  return { editing, tempValue, startEdit, handleChange, commitEdit, cancelEdit, onKeyDown };
}
