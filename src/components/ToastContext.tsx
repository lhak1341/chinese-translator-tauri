import React, { createContext, useContext, useMemo } from 'react';
import {
  createToastManager,
  ToastProvider as KitToastProvider,
  type ToastStatus,
} from '@lhak/style/react';

type ToastType = 'default' | 'success' | 'error' | 'warning';

interface ToastContextType {
  showToast: (message: string, type?: ToastType, duration?: number, customId?: string) => void;
  success: (message: string, duration?: number, customId?: string) => void;
  error: (message: string, duration?: number, customId?: string) => void;
  warning: (message: string, duration?: number, customId?: string) => void;
  removeToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const useToast = (): ToastContextType => {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error('useToast must be used within ToastProvider');
  }
  return context;
};

/** `default` shows no status icon. */
const KIT_STATUS: Record<ToastType, ToastStatus | undefined> = {
  default: undefined,
  success: 'success',
  error: 'error',
  warning: 'warning',
};

/** `duration` is in ms: left out, a toast lasts the kit's 4 s; 0 keeps it. A `customId` replaces
 * the toast it names. */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const manager = useMemo(() => createToastManager(), []);

  const contextValue = useMemo<ToastContextType>(() => {
    const showToast = (
      message: string,
      type: ToastType = 'default',
      duration?: number,
      customId?: string
    ) => {
      manager.add({ id: customId, title: message, type: KIT_STATUS[type], timeout: duration });
    };
    return {
      showToast,
      success: (message, duration, customId) => showToast(message, 'success', duration, customId),
      error: (message, duration, customId) => showToast(message, 'error', duration, customId),
      warning: (message, duration, customId) => showToast(message, 'warning', duration, customId),
      removeToast: (id) => manager.close(id),
    };
  }, [manager]);

  return (
    <ToastContext.Provider value={contextValue}>
      <KitToastProvider toastManager={manager}>{children}</KitToastProvider>
    </ToastContext.Provider>
  );
};

/** For `toast`, which code outside React calls. */
let globalToastFn: ToastContextType | null = null;

// Calls made before `setGlobalToast` runs wait here and are replayed in order, not dropped.
let pendingToastCalls: Array<() => void> = [];

export const setGlobalToast = (toastFn: ToastContextType) => {
  globalToastFn = toastFn;
  if (pendingToastCalls.length > 0) {
    const queued = pendingToastCalls;
    pendingToastCalls = [];
    queued.forEach((call) => call());
  }
};

function queueOrCall(invoke: (fn: ToastContextType) => void) {
  if (globalToastFn) {
    invoke(globalToastFn);
  } else {
    pendingToastCalls.push(() => invoke(globalToastFn!));
  }
}

export const toast = {
  success: (message: string, duration?: number, customId?: string) =>
    queueOrCall((fn) => fn.success(message, duration, customId)),
  error: (message: string, duration?: number, customId?: string) =>
    queueOrCall((fn) => fn.error(message, duration, customId)),
  warning: (message: string, duration?: number, customId?: string) =>
    queueOrCall((fn) => fn.warning(message, duration, customId)),
  show: (message: string, type?: ToastType, duration?: number, customId?: string) =>
    queueOrCall((fn) => fn.showToast(message, type, duration, customId)),
};
