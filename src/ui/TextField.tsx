import { useId, type HTMLInputTypeAttribute } from 'react';
import styles from './Controls.module.css';

type TextFieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string;
  disabled?: boolean;
  type?: HTMLInputTypeAttribute;
};

export function TextField({ label, value, onChange, error, disabled, type = 'text' }: TextFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;

  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className={styles.input}
        type={type}
        value={value}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => { onChange(event.currentTarget.value); }}
      />
      {error && <span id={errorId} className={styles.error}>{error}</span>}
    </div>
  );
}
