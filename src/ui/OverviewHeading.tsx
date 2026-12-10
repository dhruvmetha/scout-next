import { Fragment, type ReactNode } from 'react';
import { Stack } from './Layout';
import styles from './OverviewHeading.module.css';
import { useTwoPane } from './useTwoPane';

type OverviewHeadingProps = {
  takeaway?: string;
  title: string;
  authors: readonly { name: string; href: string }[];
};

export function OverviewHeading({ takeaway, title, authors }: OverviewHeadingProps) {
  const wide = useTwoPane();
  const heading = takeaway?.trim() || title;

  return (
    <header className={styles.heading}>
      <Stack gap="4">
        <h1 className={wide ? styles.wideTakeaway : styles.takeaway}>{heading}</h1>
        {title.trim() !== heading.trim() && <p className={styles.title}>{title}</p>}
        {authors.length > 0 && (
          <p className={styles.authors}>
            {authors.map(({ name, href }, index) => (
              <Fragment key={href}>
                {index > 0 && ', '}<a href={href}>{name}</a>
              </Fragment>
            ))}
          </p>
        )}
      </Stack>
    </header>
  );
}

export function OverviewFacts({ facts }: { facts: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className={styles.facts}>
      {facts.map(({ label, value }) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}
