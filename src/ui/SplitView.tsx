import type { ReactNode } from 'react';
import { Split } from './Layout';
import { useTwoPane } from './useTwoPane';
import type { PaperView } from './ViewSwitch';
import styles from './SplitView.module.css';

type SplitViewProps = { list: ReactNode; detail: ReactNode; active: 'list' | PaperView };

export function SplitView({ list, detail, active }: SplitViewProps) {
  const twoPane = useTwoPane();
  const showList = active === 'list' || (active === 'overview' && twoPane);
  const showDetail = active !== 'list';

  return (
    <div className={showList && showDetail ? undefined : styles.singlePane}>
      <Split
        first={<div hidden={!showList}>{list}</div>}
        second={<div hidden={!showDetail}>{detail}</div>}
        gap="24"
      />
    </div>
  );
}
