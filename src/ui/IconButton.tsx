import type { ReactNode } from 'react';
import type { ButtonProps } from './Button';
import styles from './Controls.module.css';

type IconButtonProps = Omit<ButtonProps, 'variant' | 'children' | 'aria-label' | 'aria-labelledby'> & {
  label: string;
  icon: ReactNode;
};

export function IconButton({ label, icon, type = 'button', ...props }: IconButtonProps) {
  return (
    <button {...props} type={type} aria-label={label} className={[styles.button, styles.icon].join(' ')}>
      <span aria-hidden="true">{icon}</span>
    </button>
  );
}
