import { Button } from './Button';
import styles from './Feedback.module.css';
import { Cluster } from './Layout';

type UndoToastProps = {
  message: string;
  operationId: string;
  onUndo: (operationId: string) => void;
};

export function UndoToast({ message, operationId, onUndo }: UndoToastProps) {
  return (
    <div className={styles.toast}>
      <Cluster gap="8">
        <span role="status">{message}</span>
        {/* A replacement operation must get a new press target. */}
        <Button key={operationId} variant="quiet" onClick={() => { onUndo(operationId); }}>Undo</Button>
      </Cluster>
    </div>
  );
}
