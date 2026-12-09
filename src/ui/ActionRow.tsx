import type { ReactNode } from 'react';
import { Button } from './Button';
import styles from './ActionRow.module.css';

type ActionRowProps = {
  paperId: string;
  isUpload: boolean;
  saved: boolean;
  read: boolean;
  savePending: boolean;
  onPass: (paperId: string) => void;
  onSave: (paperId: string) => void;
  onMarkRead: (paperId: string) => void;
  children?: ReactNode;
};

export function ActionRow({
  paperId, isUpload, saved, read, savePending, onPass, onSave, onMarkRead, children,
}: ActionRowProps) {
  // Replace the pressed controls when the paper changes so a held press cannot carry over.
  return (
    <div key={paperId} className={styles.row} role="group" aria-label="Paper actions">
      <Button variant="quiet" disabled={isUpload} onClick={() => { onPass(paperId); }}>
        Pass
      </Button>
      <Button
        variant="quiet"
        aria-pressed={saved}
        aria-busy={savePending || undefined}
        disabled={savePending}
        onClick={() => { onSave(paperId); }}
      >
        Save
      </Button>
      <Button variant="quiet" aria-pressed={read} onClick={() => { onMarkRead(paperId); }}>
        Mark read
      </Button>
      {children}
    </div>
  );
}
