import React from 'react';
import styles from '../styles/AppReadinessOverlay.module.css';

/** Covers its nearest positioned ancestor while the dictionaries load. */
const AppReadinessOverlay: React.FC = () => (
  <div className={styles.overlay} role="status" aria-live="polite" aria-busy="true">
    <div className={styles.card}>
      <div className={styles.spinner} aria-hidden="true" />
      <h2 className={styles.title}>Loading dictionaries…</h2>
      <p className={styles.hint}>This usually takes a moment on first launch.</p>
    </div>
  </div>
);

export default AppReadinessOverlay;
