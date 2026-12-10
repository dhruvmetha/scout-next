import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { useId, type ReactElement, type ReactNode } from 'react';
import { overlayGap, useOverlayPortal } from './AnchoredMenu';
import styles from './Overlay.module.css';
import { useTwoPane } from './useTwoPane';

type SheetProps = {
  trigger: ReactElement;
  title: string;
  open: boolean;
  fullHeight?: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

export function Sheet({ trigger, title, open, fullHeight, onOpenChange, children }: SheetProps) {
  const { container, attach } = useOverlayPortal();
  const wide = useTwoPane();
  const titleId = useId();

  if (wide) {
    return (
      <Popover.Root open={open} onOpenChange={onOpenChange}>
        <Popover.Trigger asChild ref={attach}>{trigger}</Popover.Trigger>
        {container && (
          <Popover.Portal container={container}>
            <Popover.Content className={styles.popover} aria-labelledby={titleId} align="start"
              sideOffset={overlayGap} collisionPadding={overlayGap}>
              <h2 id={titleId} className={styles.title}>{title}</h2>
              {children}
            </Popover.Content>
          </Popover.Portal>
        )}
      </Popover.Root>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild ref={attach}>{trigger}</Dialog.Trigger>
      {container && (
        <Dialog.Portal container={container}>
          <Dialog.Overlay className={styles.scrim} />
          <Dialog.Content className={styles.sheet} data-full-height={fullHeight} aria-describedby={undefined}>
            <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            {children}
          </Dialog.Content>
        </Dialog.Portal>
      )}
    </Dialog.Root>
  );
}
