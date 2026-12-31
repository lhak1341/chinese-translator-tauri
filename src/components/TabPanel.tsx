import React from 'react';
import type { TabId } from '../types/ComponentTypes';
import { useVisibleTab } from './VisibleTabContext';
import styles from '../styles/TabbedInterface.module.css';

/** Read by a tab's nav button and its panel alike, so the ARIA ids that tie them cannot differ. */
export function tabDomIds(id: TabId): { tab: string; panel: string } {
  return { tab: `tab-${id}`, panel: `panel-${id}` };
}

interface TabPanelProps {
  id: TabId;
  /** The panel scrolls itself, for a tab whose content has no scroller of its own. */
  scroll?: boolean;
  children: React.ReactNode;
}

/**
 * Every panel stays mounted, since leaving the Reader to edit a dictionary entry and coming back
 * must not reload the book. So a hidden tab is hidden by CSS, and only here.
 */
const TabPanel: React.FC<TabPanelProps> = ({ id, scroll = false, children }) => {
  const { visibleTab } = useVisibleTab();
  const ids = tabDomIds(id);
  const visibility =
    visibleTab === id ? styles.componentWrapperVisible : styles.componentWrapperHidden;
  return (
    <div
      role="tabpanel"
      id={ids.panel}
      aria-labelledby={ids.tab}
      className={`${styles.componentWrapper} ${scroll ? styles.componentWrapperScroll : ''} ${visibility}`}
    >
      {children}
    </div>
  );
};

export default TabPanel;
