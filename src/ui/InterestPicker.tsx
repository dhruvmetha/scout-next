import { Fragment, useCallback, useState } from 'react';
import { Button } from './Button';
import { Stack } from './Layout';
import { Sheet } from './Sheet';
import styles from './InterestPicker.module.css';

type Interest = { id: string; label: string; group: string; remaining: number };

type InterestPickerProps = {
  selectedId: string | null;
  rows: readonly Interest[];
  onChange: (id: string) => void;
};

export function InterestPicker({ selectedId, rows, onChange }: InterestPickerProps) {
  const [open, setOpen] = useState(false);
  const focusChoice = useCallback((button: HTMLButtonElement | null) => { button?.focus(); }, []);
  const selected = rows.find(({ id }) => id === selectedId);
  if (!selected) return null;

  return (
    <Sheet
      trigger={<Button variant="quiet">
        <span className={styles.label}>{selected.label}</span>
        <span className={styles.chevron} aria-hidden="true">▾</span>
      </Button>}
      title="Today's interests"
      open={open}
      onOpenChange={setOpen}
    >
      <Stack gap="4">
        {rows.map(({ id, label, group, remaining }, index) => (
          <Fragment key={id}>
            {group && group !== rows[index - 1]?.group && <h3>{group}</h3>}
            <Button
              ref={id === selectedId ? focusChoice : undefined}
              variant={id === selectedId ? 'secondary' : 'quiet'}
              aria-current={id === selectedId}
              onClick={() => { setOpen(false); onChange(id); }}
            >
              <span>{label} ({remaining === 0 ? 'Done' : `${String(remaining)} left`})</span>
            </Button>
          </Fragment>
        ))}
        <Button variant="quiet" onClick={() => { setOpen(false); }}>Done</Button>
      </Stack>
    </Sheet>
  );
}
