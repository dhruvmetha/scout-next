import type { ReactElement, ReactNode } from 'react';
import { Button } from './Button';
import styles from './ActionRow.module.css';

type ActionRowProps = {
  paperId: string;
  isUpload: boolean;
  canPass?: boolean;
  passed?: boolean;
  saved: boolean;
  read: boolean;
  savePending: boolean;
  onPass: (paperId: string) => void;
  onSave: (paperId: string) => void;
  onMarkRead: (paperId: string) => void;
  renderSaveTrigger?: (trigger: ReactElement) => ReactNode;
  children?: ReactNode;
};

export function ActionRow({
  paperId, isUpload, canPass = true, passed = false, saved, read, savePending,
  onPass, onSave, onMarkRead, renderSaveTrigger, children,
}: ActionRowProps) {
  const save = (
    <Button
      variant="quiet"
      aria-pressed={saved}
      aria-busy={savePending || undefined}
      disabled={savePending}
      onClick={() => { onSave(paperId); }}
    >
      Save
    </Button>
  );

  // Replace the pressed controls when the paper changes so a held press cannot carry over.
  return (
    <div key={paperId} className={styles.row} role="group" aria-label="Paper actions">
      <Button variant="quiet" aria-pressed={passed} disabled={isUpload || !canPass} onClick={() => { onPass(paperId); }}>
        {passed ? 'Passed' : 'Pass'}
      </Button>
      {renderSaveTrigger ? renderSaveTrigger(save) : save}
      <Button variant="quiet" aria-pressed={read} onClick={() => { onMarkRead(paperId); }}>
        {read ? 'Mark unread' : 'Mark read'}
      </Button>
      {children}
    </div>
  );
}
