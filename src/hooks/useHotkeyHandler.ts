import { useEffect, useRef } from 'react';
import { useVisibleTab } from '../components/VisibleTabContext';
import { isEditableTarget, isFocusableControl } from '../utils/ui/EditableFocus';
import { isDialogOpen } from '../utils/ui/OpenDialog';
import {
  matchHotkey,
  takesSource,
  SOURCE_ACTION_LABELS,
  type HotkeyHandlers,
} from '../utils/ui/HotkeyDispatchTable';
import { resolveQuickAddSource } from '../utils/highlighting/SelectionMapping';
import type { SelectedPlace } from '../utils/highlighting/SelectionMapping';
import type {
  HotkeyAction,
  HotkeyOwner,
  MatchHotkeyContext,
} from '../utils/ui/HotkeyDispatchTable';
import { extractErrorMessage } from '../utils/errorHelpers';
import { logger } from '../utils/logger';
import toast from '../utils/toast';

export interface HotkeyHandlerOptions {
  /** Source actions (`SOURCE_ACTION_LABELS`) receive what `resolveQuickAddSource` gives. */
  handlers: HotkeyHandlers;
  canUndo?: boolean;
  canRedo?: boolean;
  workspaceOpen?: boolean;
  workspaceMode?: MatchHotkeyContext['workspaceMode'];
  /**
   * The tab this registration belongs to, or `'app'` for the tab container's. Not whether
   * it is showing: that comes from `VisibleTabProvider`, so no caller can get it wrong.
   */
  ownTab: HotkeyOwner;
}

/**
 * Listens for keys, and calls the handler of the action `matchHotkey` answers with. Which keys
 * there are, every tab rule and which registration answers live in that table; docs/HOTKEYS.md
 * lists them for the user. Handlers keyed by action type are not the registry ADR-012 rejected:
 * no caller states when its keys fire.
 */
export function useHotkeyHandler(options: HotkeyHandlerOptions): void {
  // Read at key-press time, so a changed option does not re-register the listener.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { visibleTab } = useVisibleTab();
  const visibleTabRef = useRef(visibleTab);
  visibleTabRef.current = visibleTab;

  useEffect(() => {
    const handleQuickAdd = async (
      event: KeyboardEvent,
      callback: ((text?: string, place?: SelectedPlace) => void | Promise<void>) | undefined,
      label: string
    ): Promise<void> => {
      // The tab container's registration matches the visible tab's keys too. Without this it would
      // read the selection and clipboard for a callback that isn't there.
      if (!callback) return;
      event.preventDefault();
      try {
        const source = await resolveQuickAddSource();
        if (source.kind === 'refused') {
          toast.error(source.reason);
          return;
        }
        await callback(source.text, source.place);
      } catch (error) {
        const errorMsg = extractErrorMessage(error);
        toast.error(`Failed to open ${label}: ${errorMsg}`);
        logger.error(`${label} error:`, error);
      }
    };

    const dispatch = async (action: HotkeyAction, event: KeyboardEvent): Promise<void> => {
      const { handlers } = optionsRef.current;
      if (takesSource(action.type)) {
        await handleQuickAdd(event, handlers[action.type], SOURCE_ACTION_LABELS[action.type]);
        return;
      }
      switch (action.type) {
        case 'tabSwitch':
          await handlers.tabSwitch?.(action.tab);
          return;
        case 'dictionaryTabHotkey':
          await handlers.dictionaryTabHotkey?.(action.key);
          return;
        default:
          // Every remaining action takes no argument (`HandlerArgs`).
          await (handlers[action.type] as (() => void | Promise<void>) | undefined)?.();
      }
    };

    const handleKeyDown = async (event: KeyboardEvent): Promise<void> => {
      // `addEventListener` ignores the returned promise, so a throw would be an unhandled rejection.
      try {
        const action = matchHotkey(event, {
          visibleTab: visibleTabRef.current,
          ownTab: optionsRef.current.ownTab,
          canUndo: optionsRef.current.canUndo,
          canRedo: optionsRef.current.canRedo,
          workspaceOpen: optionsRef.current.workspaceOpen,
          workspaceMode: optionsRef.current.workspaceMode,
          isInputFocused: isEditableTarget(event.target),
          isControlFocused: isFocusableControl(event.target),
          isDialogOpen: isDialogOpen(),
        });
        if (!action) return;
        event.preventDefault();
        await dispatch(action, event);
      } catch (error) {
        logger.error('Hotkey handler error:', error);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);
}
