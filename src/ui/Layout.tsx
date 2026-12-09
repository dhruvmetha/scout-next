import type { ReactNode } from 'react';
import type { SpaceStep } from '../tokens/build/tokens';
import styles from './Layout.module.css';
import { useTwoPane } from './useTwoPane';

export type LayoutGap = Exclude<SpaceStep, '2'>;

type LayoutProps = { children: ReactNode; gap: LayoutGap };

function layoutClass(layout: string, gap: LayoutGap) {
  return [styles[layout], styles[`gap${gap}`]].join(' ');
}

export function Stack({ children, gap }: LayoutProps) {
  return <div className={layoutClass('stack', gap)}>{children}</div>;
}

export function Cluster({ children, gap }: LayoutProps) {
  return <div className={layoutClass('cluster', gap)}>{children}</div>;
}

export function Grid({ children, gap }: LayoutProps) {
  const twoPane = useTwoPane();
  return <div className={layoutClass(twoPane ? 'grid' : 'stack', gap)}>{children}</div>;
}

export function Split({ first, second, gap }: { first: ReactNode; second: ReactNode; gap: LayoutGap }) {
  const twoPane = useTwoPane();

  return (
    <div className={layoutClass(twoPane ? 'twoPane' : 'stack', gap)}>
      <div>{first}</div>
      <div>{second}</div>
    </div>
  );
}
