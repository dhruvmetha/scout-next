import { AnchoredMenu } from './AnchoredMenu';
import { Button } from './Button';

const options = [
  { id: 'best', label: 'Best' },
  { id: 'latest', label: 'Latest' },
  { id: 'new', label: 'Recently added' },
] as const;

type Sort = (typeof options)[number]['id'];

export function SortMenu({ value, onChange }: { value: Sort; onChange: (value: Sort) => void }) {
  const label = options.find(({ id }) => id === value)?.label ?? '';

  return (
    <AnchoredMenu
      trigger={<Button variant="secondary" aria-label={`Sort: ${label}`}>
        <span>{label} <span aria-hidden="true">▾</span></span>
      </Button>}
      items={options.map((option) => ({ ...option, checked: option.id === value }))}
      onSelect={(id) => {
        const option = options.find((option) => option.id === id);
        if (option) onChange(option.id);
      }}
    />
  );
}
