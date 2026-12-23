import React from 'react';
import { Checkbox } from '@lhak/style/react';
import { useAppConfig } from '../../hooks/useAppConfig';
import { saveAppConfig } from '../../utils/appConfig';
import { extractErrorMessage } from '../../utils/errorHelpers';
import toast from '../../utils/toast';
import styles from '../../styles/ConfigurationManager.module.css';

/** Which engine the Reader reads with. Temporary: it goes when today's engine is deleted (#174). */
const ReaderEngineSetting: React.FC = () => {
  const { config } = useAppConfig();

  const save = async (nativeEngine: boolean): Promise<void> => {
    try {
      await saveAppConfig({ reader: { nativeEngine } });
    } catch (cause) {
      toast.error(extractErrorMessage(cause));
    }
  };

  return (
    <div className={styles.dictionariesSection}>
      <label
        className={styles.dictionaryLabel}
        title="Book text only. Chapter titles, the Candidate finder and the Translator keep today's engine."
      >
        <Checkbox
          checked={config.reader.nativeEngine}
          onCheckedChange={(checked) => void save(checked === true)}
        />
        Read books with the new engine (trial)
      </label>
    </div>
  );
};

export default ReaderEngineSetting;
