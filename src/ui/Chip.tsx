import { IconButton } from './IconButton';
import styles from './Controls.module.css';

type ChipProps = {
  label: string;
  onRemove?: () => void;
};

export function Chip({ label, onRemove }: ChipProps) {
  return (
    <span className={styles.chip}>
      <span>{label}</span>
      {onRemove && <IconButton label={`Remove ${label}`} icon="×" onClick={onRemove} />}
    </span>
  );
}
