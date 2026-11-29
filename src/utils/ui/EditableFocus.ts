/** True when `target` is a control that takes Tab to move focus on: a button, a link, or an
 * element playing one (`role`). A bare focusable container (a list with `tabIndex`) is not. */
export function isFocusableControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === 'BUTTON' || target.tagName === 'A' || target.tagName === 'SUMMARY') {
    return true;
  }
  const role = target.getAttribute('role');
  return role !== null && CONTROL_ROLES.has(role);
}

const CONTROL_ROLES = new Set([
  'button',
  'link',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'option',
  'menuitem',
]);

/** True when `target` is a form control or content-editable element — a hotkey that
 * shadows a printable character (e.g. `[`/`]` for chapter navigation) must not fire while
 * the user is typing into one. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable
  );
}
