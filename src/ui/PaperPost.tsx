import type { ComponentProps, ReactNode } from 'react';
import { ActionRow } from './ActionRow';
import { PaperMedia } from './PaperMedia';
import styles from './PaperPost.module.css';

type PaperPostProps = {
  paperId: string;
  takeaway?: ReactNode;
  title: ReactNode;
  authors: ReactNode;
  isNew?: boolean;
  overviewHref: string;
  media?: ComponentProps<typeof PaperMedia>;
  actions: Omit<ComponentProps<typeof ActionRow>, 'paperId' | 'children'>;
};

export function PaperPost({ paperId, takeaway, title, authors, isNew, overviewHref, media, actions }: PaperPostProps) {
  const hasTakeaway = Boolean(typeof takeaway === 'string' ? takeaway.trim() : takeaway);

  return (
    <article className={styles.post}>
      <a className={styles.overview} href={overviewHref} draggable={false}>
        {isNew && <span className={styles.newBadge}>New</span>}
        {hasTakeaway && <p className={styles.takeaway}>{takeaway}</p>}
        <h2 className={hasTakeaway ? styles.title : styles.takeaway}>{title}</h2>
        <p className={styles.authors}>{authors}</p>
      </a>
      <PaperMedia {...media} />
      <ActionRow {...actions} paperId={paperId} />
    </article>
  );
}
