import styles from './DirectoryRow.module.css';

export function DirectoryRow({ label, destination }: { label: string; destination: string }) {
  return <a className={styles.row} href={destination}>{label}</a>;
}
