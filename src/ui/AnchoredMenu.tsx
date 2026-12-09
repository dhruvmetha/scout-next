import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { useCallback, useState, type ReactElement } from 'react';
import { space } from '../tokens/space.json';
import styles from './Overlay.module.css';

type MenuItem = { id: string; label: string; checked?: boolean; disabled?: boolean };

type AnchoredMenuProps = {
  trigger: ReactElement;
  items: readonly MenuItem[];
  onSelect: (id: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export const overlayGap = space['4'].$value.value;

export function useOverlayPortal() {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const attach = useCallback((trigger: HTMLElement | null) => {
    setContainer(trigger?.closest<HTMLElement>('[data-theme]:not(:root)') ?? trigger?.ownerDocument.body ?? null);
  }, []);
  return { container, attach };
}

export function AnchoredMenu({ trigger, items, onSelect, open, onOpenChange }: AnchoredMenuProps) {
  const { container, attach } = useOverlayPortal();
  const [localOpen, setLocalOpen] = useState(false);
  const checkedItem = items.find((item) => item.checked && !item.disabled);
  const focusChecked = useCallback((item: HTMLDivElement | null) => { item?.focus(); }, []);

  function changeOpen(next: boolean) {
    if (open === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  }

  return (
    <DropdownMenu.Root open={open ?? localOpen} onOpenChange={changeOpen} modal={false}>
      <DropdownMenu.Trigger asChild ref={attach}>{trigger}</DropdownMenu.Trigger>
      {container && (
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content className={styles.menu} align="start" sideOffset={overlayGap} collisionPadding={overlayGap}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                event.preventDefault();
                changeOpen(false);
              }
            }}>
            {items.map(({ id, label, checked, disabled = false }) => {
              const props = { className: styles.item, disabled, onSelect: () => { onSelect(id); } };
              return checked === undefined ? (
                <DropdownMenu.Item key={id} {...props}>{label}</DropdownMenu.Item>
              ) : (
                <DropdownMenu.CheckboxItem key={id} {...props} checked={checked}
                  ref={id === checkedItem?.id ? focusChecked : undefined}>
                  {label}
                  <DropdownMenu.ItemIndicator aria-hidden="true">✓</DropdownMenu.ItemIndicator>
                </DropdownMenu.CheckboxItem>
              );
            })}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      )}
    </DropdownMenu.Root>
  );
}
