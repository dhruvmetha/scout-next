import * as Dialog from '@radix-ui/react-dialog';
import { useEffect, useId, useRef, useState } from 'react';
import { useOverlayPortal } from './AnchoredMenu';
import { Button } from './Button';
import { IconButton } from './IconButton';
import styles from './PaperMedia.module.css';

type Figure = { src: string; caption: string; n: number } & (
  | { thumb: string; w: number; h: number }
  | { thumb?: never; w?: never; h?: never }
);

type Video = { kind: 'file' | 'youtube'; src: string; poster: string; page: string };

type PaperMediaProps = {
  figure?: Figure;
  video?: Video;
  previewUrl?: string | undefined;
};

export function PaperMedia({ figure, video, previewUrl }: PaperMediaProps) {
  if (video) return <VideoMedia key={video.src} video={video} previewUrl={previewUrl} />;
  if (figure) return <FigureMedia key={figure.src} figure={figure} previewUrl={previewUrl} />;
  return null;
}

function FigureMedia({ figure, previewUrl }: { figure: Figure; previewUrl: string | undefined }) {
  const { container, attach } = useOverlayPortal();
  const [failedPreview, setFailedPreview] = useState<string>();
  const [fullUnavailable, setFullUnavailable] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const caption = useRef<HTMLParagraphElement>(null);
  const captionId = useId();
  const individual = figure.thumb === undefined;
  const preview = individual ? figure.src : previewUrl;
  const label = `Figure ${String(figure.n)}`;
  const unavailable = <p className={styles.message} role="status">Figure unavailable.</p>;

  useEffect(() => {
    const element = caption.current;
    if (!element || expanded) return;

    const observer = new ResizeObserver(() => {
      setOverflows(element.scrollHeight > element.clientHeight);
    });
    observer.observe(element);
    return () => { observer.disconnect(); };
  }, [expanded, figure.caption, individual]);

  return (
    <figure className={styles.figure}>
      {!preview || failedPreview === preview ? unavailable : (
        <Dialog.Root onOpenChange={(open) => { if (!open) setFullUnavailable(false); }}>
          <Dialog.Trigger asChild ref={attach}>
            <button type="button" className={styles.figureButton} aria-label={`Open figure ${String(figure.n)}`}>
              <img src={preview} alt={figure.caption || label} width={figure.w} height={figure.h}
                onError={() => { setFailedPreview(preview); }} />
            </button>
          </Dialog.Trigger>
          {container && (
            <Dialog.Portal container={container}>
              <Dialog.Overlay />
              <Dialog.Content className={styles.dialog} aria-describedby={undefined}>
                <header className={styles.dialogHeader}>
                  <Dialog.Title className={styles.title}>{label}</Dialog.Title>
                  <Dialog.Close asChild><IconButton label="Close figure" icon="×" /></Dialog.Close>
                </header>
                {fullUnavailable ? unavailable : (
                  <img className={styles.fullFigure} src={figure.src} alt={figure.caption || label}
                    onError={() => { setFullUnavailable(true); }} />
                )}
              </Dialog.Content>
            </Dialog.Portal>
          )}
        </Dialog.Root>
      )}
      {individual && figure.caption && (
        <figcaption className={styles.caption}>
          <p className={expanded ? styles.message : styles.clamped} id={captionId} ref={caption}>{figure.caption}</p>
          {overflows && (
            <Button variant="quiet" aria-controls={captionId} aria-expanded={expanded}
              onClick={() => { setExpanded(!expanded); }}>
              {expanded ? 'Show less' : 'Show full caption'}
            </Button>
          )}
        </figcaption>
      )}
    </figure>
  );
}

function VideoMedia({ video, previewUrl }: { video: Video; previewUrl: string | undefined }) {
  const [state, setState] = useState<'poster' | 'playing' | 'unavailable'>('poster');
  const focusPlayer = (player: HTMLElement | null) => { player?.focus(); };

  if (state === 'unavailable') {
    return (
      <div className={styles.message}>
        <p role="status">Video unavailable.</p>
        <a href={video.page}>Open project page</a>
      </div>
    );
  }

  if (state === 'poster') {
    return (
      <button type="button" className={styles.poster} aria-label="Play video" onClick={() => { setState('playing'); }}>
        {previewUrl && <img alt="" src={previewUrl} />}
        <span className={styles.playMark} aria-hidden="true">▶</span>
      </button>
    );
  }

  if (video.kind === 'file') {
    return (
      <video className={styles.player} ref={focusPlayer} src={video.src} aria-label="Video player"
        controls muted playsInline autoPlay onError={() => { setState('unavailable'); }} />
    );
  }

  const url = new URL(video.src);
  url.searchParams.set('autoplay', '1');
  url.searchParams.set('mute', '1');
  url.searchParams.set('playsinline', '1');
  return <iframe className={styles.player} ref={focusPlayer} src={url.href} title="Video player" allow="autoplay; fullscreen" />;
}
