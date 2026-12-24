import React, { useSyncExternalStore } from 'react';
import { AlertCircle } from 'lucide-react';
import { getDictionaryDropdownLabel } from '../utils/dictionary/DictionaryLabels';
import {
  getEngineIndexFault,
  subscribeEngineIndexVersion,
  type EngineIndexFault,
} from '../utils/dictionary/EngineIndexVersion';
import styles from '../styles/Reader.module.css';

/** The key the banner names, a second copy of the dispatch table's: its test reads it back
 * through `matchHotkey`. */
export const RELOAD_KEY = 'Cmd-R';

function messageFor(fault: EngineIndexFault): string {
  switch (fault.kind) {
    case 'none':
      return 'The translation engine could not load the dictionaries, so the text stays in Chinese.';
    case 'outdated':
      return 'The text is not using your latest dictionaries yet.';
    case 'unread':
      return `Couldn't read ${fault.ids.map(getDictionaryDropdownLabel).join(', ')}, so ${
        fault.ids.length === 1 ? 'its' : 'their'
      } entries are missing from the translation.`;
  }
}

/**
 * Says when the native engine's index could not be built, or lacks a dictionary (#181): without
 * it the text stays in Chinese, an edit looks ignored, or names go missing. For a tab that reads
 * with that engine; the next good build, from `Cmd-R` or a saved edit, takes it away.
 */
const EngineIndexBanner: React.FC = () => {
  const fault = useSyncExternalStore(subscribeEngineIndexVersion, getEngineIndexFault);
  if (fault === null) return null;
  return (
    <div className={styles.error} role="alert">
      <AlertCircle size={15} aria-hidden="true" />
      <span>
        {messageFor(fault)} Press {RELOAD_KEY} to try again.
      </span>
    </div>
  );
};

export default EngineIndexBanner;
