import { useMemo } from 'react';
import { useAppConfig } from './useAppConfig';
import { useBookBindingSelector } from '../components/BookBindingContext';
import { selectBoundFictionDictionary, selectIsBookOpen } from '../components/BookBindingStore';
import { quickAddViewForBinding } from '../utils/reader/records/BindingActivation';
import type { QuickAddView } from '../utils/dictionary/QuickAddTarget';

/**
 * What is active, as every Add sees it: config as the open book's binding implies it
 * (`quickAddViewForBinding`, the rule `loadQuickAddView` applies too). Rendered from the
 * config subscription and the binding, so a change made on another tab shows at once.
 * `null` until config has first loaded.
 */
export function useActiveView(): QuickAddView | null {
  const isBookOpen = useBookBindingSelector(selectIsBookOpen);
  const boundFictionDictionary = useBookBindingSelector(selectBoundFictionDictionary);
  const { config, isLoading } = useAppConfig();
  const activeProperNouns = config.engine.activeProperNouns;
  const defaultQuickAddDictionary = config.ui.defaultQuickAddDictionary;
  return useMemo(
    () =>
      isLoading
        ? null
        : quickAddViewForBinding(
            { activeProperNouns, defaultQuickAddDictionary },
            isBookOpen ? { bound: boundFictionDictionary } : null
          ),
    [isLoading, activeProperNouns, defaultQuickAddDictionary, isBookOpen, boundFictionDictionary]
  );
}
