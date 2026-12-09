import type { ComponentPropsWithRef } from 'react';
import styles from './Controls.module.css';

export type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'className' | 'style' | 'color'> & {
  variant: 'primary' | 'secondary' | 'quiet' | 'danger';
};

export function Button({ variant, type = 'button', ...props }: ButtonProps) {
  return <button {...props} type={type} className={[styles.button, styles[variant]].join(' ')} />;
}
