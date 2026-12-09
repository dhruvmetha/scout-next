import type { ComponentProps } from 'react';
import { ActionRow } from './ActionRow';
import { PaperMedia } from './PaperMedia';
import styles from './PaperPost.module.css';

type PaperPostProps = {
  paperId: string;
  takeaway: string;
  title: string;
  authors: string;
  overviewHref: string;
  media?: ComponentProps<typeof PaperMedia>;
  actions: Omit<ComponentProps<typeof ActionRow>, 'paperId' | 'children'>;
};

export function PaperPost({ paperId, takeaway, title, authors, overviewHref, media, actions }: PaperPostProps) {
  return (
    <article className={styles.post}>
      <a className={styles.overview} href={overviewHref} draggable={false}>
        <p className={styles.takeaway}>{takeaway}</p>
        <h2 className={styles.title}>{title}</h2>
        <p className={styles.authors}>{authors}</p>
      </a>
      <PaperMedia {...media} />
      <ActionRow {...actions} paperId={paperId} />
    </article>
  );
}
