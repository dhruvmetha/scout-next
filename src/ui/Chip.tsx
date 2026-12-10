import { Button } from './Button';
import { IconButton } from './IconButton';
import styles from './Controls.module.css';

type ChipProps = {
  label: string;
  onOpen?: () => void;
  onRemove?: () => void;
};

export function Chip({ label, onOpen, onRemove }: ChipProps) {
  return (
    <span className={styles.chip}>
      {onOpen ? <Button variant="quiet" onClick={onOpen}>{label}</Button> : <span>{label}</span>}
      {onRemove && <IconButton label={`Remove ${label}`} icon="×" onClick={onRemove} />}
    </span>
  );
}
