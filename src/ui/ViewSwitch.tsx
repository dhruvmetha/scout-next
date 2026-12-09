import { Button } from './Button';
import styles from './ViewSwitch.module.css';

const tabs = [
  { view: 'overview', label: 'Overview' },
  { view: 'paper', label: 'Paper' },
] as const;

export type PaperView = (typeof tabs)[number]['view'];

type ViewSwitchProps = {
  value: PaperView;
  onChange: (view: PaperView, options: { replace: true }) => void;
};

export function ViewSwitch({ value, onChange }: ViewSwitchProps) {
  function select(view: PaperView) {
    if (view !== value) onChange(view, { replace: true });
  }

  return (
    <div className={styles.switch} role="tablist" aria-label="View">
      {tabs.map(({ view, label }) => (
        <Button
          key={view}
          variant="quiet"
          value={view}
          role="tab"
          aria-selected={view === value}
          tabIndex={view === value ? 0 : -1}
          onClick={() => { select(view); }}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

            let next: PaperView;
            switch (event.key) {
              case 'ArrowLeft':
              case 'ArrowRight':
                next = view === 'overview' ? 'paper' : 'overview';
                break;
              case 'Home':
                next = 'overview';
                break;
              case 'End':
                next = 'paper';
                break;
              default:
                return;
            }

            event.preventDefault();
            event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`button[value="${next}"]`)?.focus();
            select(next);
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
