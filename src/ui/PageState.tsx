import type { ReactElement, ReactNode } from 'react';
import styles from './Feedback.module.css';
import { Cluster } from './Layout';

export function LoadingState({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="status" aria-label={label}>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

type MessageProps = { message: string; action?: ReactElement };

export function EmptyState({ message, action }: MessageProps) {
  return (
    <Cluster gap="8">
      <span className={styles.emptyMessage}>{message}</span>
      {action}
    </Cluster>
  );
}

export function ErrorState({ message, action }: MessageProps) {
  return (
    <Cluster gap="8">
      <span role="alert" className={styles.errorMessage}>{message}</span>
      {action}
    </Cluster>
  );
}
