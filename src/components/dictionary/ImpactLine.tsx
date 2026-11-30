import React from 'react';
import { getDictionaryLabel } from '../../utils/dictionary/DictionaryLabels';
import type { CommitImpact } from './CrossDictionaryWorkspace';
import styles from '../../styles/CrossDictionaryWorkspace.module.css';

const entries = (n: number): string => `${n} ${n === 1 ? 'entry' : 'entries'}`;
const books = (n: number): string => `${n} ${n === 1 ? 'book' : 'books'}`;

/**
 * A commit point's impact line (GLOSSARY.md "Reach"): "3 books lose 14 entries · 1 gains 2",
 * opening to the books one by one, with the "keep them" tick for a non-fiction target. It never
 * asks for confirmation, stands out only when a book loses entries, and renders nothing when
 * no book changes. Shared by the Worklist card and the Gather pane.
 */
export default function ImpactLine({
  impact,
  targetId,
  onKeepChange,
}: {
  impact: CommitImpact;
  targetId: string;
  onKeepChange: (on: boolean) => void;
}): React.JSX.Element | null {
  if (impact.line === null) return null;
  const loses = impact.losing.length > 0;
  const { keep } = impact;
  return (
    <div className={styles.impact}>
      <details>
        <summary className={loses ? styles.impactLoses : styles.impactSummary}>
          {impact.line}
        </summary>
        <ul className={styles.impactBooks}>
          {impact.losing.map((book) => (
            <li key={`lose-${book.fingerprint}`}>
              {book.title} <span className={styles.impactLoses}>loses {entries(book.entries)}</span>
            </li>
          ))}
          {impact.gaining.map((book) => (
            <li key={`gain-${book.fingerprint}`}>
              {book.title} <span className={styles.meta}>gains {entries(book.entries)}</span>
            </li>
          ))}
        </ul>
      </details>
      {keep && (
        <label className={styles.impactKeep}>
          <input
            type="checkbox"
            className="lk-checkbox"
            checked={keep.on}
            onChange={(e) => onKeepChange(e.target.checked)}
          />
          Keep them: {books(keep.fingerprints.length)} read {getDictionaryLabel(keep.dictionaryId)}
          {keep.otherEntries > 0 && (
            <span className={styles.meta}>
              {' '}
              + {keep.otherEntries} other {keep.otherEntries === 1 ? 'entry' : 'entries'}
            </span>
          )}
        </label>
      )}
      {loses && impact.fictionTarget && (
        <p className={styles.meta}>
          {getDictionaryLabel(targetId)} is one novel's dictionary: those books lose the entries.
        </p>
      )}
    </div>
  );
}
