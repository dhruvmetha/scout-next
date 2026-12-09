import type { ReactNode } from 'react';
import { Disclosure } from './Disclosure';
import styles from './PaperSection.module.css';

export function PaperSection({ heading, children, foldable }: {
  heading: string;
  children: ReactNode;
  foldable?: boolean;
}) {
  const prose = <div className={styles.prose}>{children}</div>;

  return (
    <section className={styles.section} aria-label={heading}>
      {foldable ? <Disclosure label={heading}>{prose}</Disclosure> : (
        <>
          <h2 className={styles.heading}>{heading}</h2>
          {prose}
        </>
      )}
    </section>
  );
}
