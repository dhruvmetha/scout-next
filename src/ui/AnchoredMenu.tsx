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

export function AnchoredMenu({ trigger, items, onSelect, ...openState }: AnchoredMenuProps) {
  const { container, attach } = useOverlayPortal();

  return (
    <DropdownMenu.Root {...openState} modal={false}>
      <DropdownMenu.Trigger asChild ref={attach}>{trigger}</DropdownMenu.Trigger>
      {container && (
        <DropdownMenu.Portal container={container}>
          <DropdownMenu.Content className={styles.menu} align="start" sideOffset={overlayGap} collisionPadding={overlayGap}>
            {items.map(({ id, label, checked, disabled = false }) => {
              const props = { className: styles.item, disabled, onSelect: () => { onSelect(id); } };
              return checked === undefined ? (
                <DropdownMenu.Item key={id} {...props}>{label}</DropdownMenu.Item>
              ) : (
                <DropdownMenu.CheckboxItem key={id} {...props} checked={checked}>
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
