import { useState, useEffect, useCallback, useRef } from 'react';
import type React from 'react';
import { isSubmitEnter } from '../utils/ui/SubmitEnter';

export interface InlineFieldEdit {
  editing: boolean;
  /** A commit is running: the field ignores typing, Escape and another commit until it answers. */
  isSaving: boolean;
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
  // The ref is the guard, since the blur after an Enter can come before a render.
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!editing) setTempValue(currentValue);
  }, [currentValue, editing]);

  const startEdit = useCallback(() => setEditing(true), []);
  const handleChange = useCallback((v: string) => {
    if (!savingRef.current) setTempValue(v);
  }, []);

  const cancelEdit = useCallback(() => {
    if (savingRef.current) return;
    setTempValue(currentValue);
    setEditing(false);
  }, [currentValue]);

  const commitEdit = useCallback(async () => {
    if (savingRef.current) return;
    const trimmed = tempValue.trim();
    if (trimmed !== currentValue && (trimmed || allowEmpty)) {
      savingRef.current = true;
      setIsSaving(true);
      try {
        await onCommit(trimmed);
      } catch {
        setTempValue(currentValue);
      } finally {
        savingRef.current = false;
        setIsSaving(false);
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

  return {
    editing,
    isSaving,
    tempValue,
    startEdit,
    handleChange,
    commitEdit,
    cancelEdit,
    onKeyDown,
  };
}
