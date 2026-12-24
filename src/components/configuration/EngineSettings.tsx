import React from 'react';
import { Checkbox } from '@lhak/style/react';
import { useAppConfig } from '../../hooks/useAppConfig';
import { saveAppConfig } from '../../utils/appConfig';
import { extractErrorMessage } from '../../utils/errorHelpers';
import toast from '../../utils/toast';
import styles from '../../styles/ConfigurationManager.module.css';

const TABS = [
  {
    tab: 'reader',
    label: 'Read books with the new engine (trial)',
    title: 'Everything the Reader translates.',
  },
  {
    tab: 'translator',
    label: 'Translate the Translator tab with the new engine (trial)',
    title: 'Everything the Translator tab translates.',
  },
] as const;

/** Which engine each tab uses. Temporary: it goes when today's engine is deleted (#174). */
const EngineSettings: React.FC = () => {
  const { config } = useAppConfig();

  const save = async (tab: 'reader' | 'translator', nativeEngine: boolean): Promise<void> => {
    try {
      await saveAppConfig({ [tab]: { nativeEngine } });
    } catch (cause) {
      toast.error(extractErrorMessage(cause));
    }
  };

  return (
    <div className={styles.dictionariesSection}>
      {TABS.map(({ tab, label, title }) => (
        <label key={tab} className={styles.dictionaryLabel} title={title}>
          <Checkbox
            checked={config[tab].nativeEngine}
            onCheckedChange={(checked) => void save(tab, checked === true)}
          />
          {label}
        </label>
      ))}
    </div>
  );
};

export default EngineSettings;
