import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '../../src/tokens/build/tokens.css';
import '../../src/ui/global.css';
import styles from '../../src/ui/ReaderSpike.module.css';
import { ReaderController } from '../../src/platform/reader/controller';
import fixture from '../../tests/spike/fixture.pdf?url&no-inline';

declare global {
  interface Window { reader?: ReaderController }
}

function Reader() {
  const host = useRef<HTMLElement>(null);
  const [reader, setReader] = useState<ReaderController>();
  const [zoom, setZoom] = useState(1);
  const [ink, setInk] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!host.current) return;
    const controller = new ReaderController(host.current);
    window.reader = controller;
    const pdf = new URLSearchParams(location.search).get('pdf') || fixture;
    void controller.load(pdf).then(() => {
      setReader(controller);
    }, () => {
      setError('Could not open the PDF.');
    });
    return () => {
      controller.destroy();
      delete window.reader;
    };
  }, []);

  return <div className={styles.viewport}>
    <div role="group" aria-label="Reader controls">
      <button type="button" disabled={!reader} onPointerDown={(event) => { event.preventDefault(); }}
        onClick={() => { reader?.highlightSelection(); }}>Highlight</button>
      <button type="button" disabled={!reader} aria-pressed={ink} onClick={() => {
        reader?.setInk(!ink);
        setInk(!ink);
      }}>Ink</button>
      {[1, 1.5, 2, 3].map((scale) => <button key={scale} type="button" disabled={!reader}
        aria-pressed={scale === zoom} onClick={() => {
          setZoom(scale);
          void reader?.setZoom(scale).catch(() => { setError('Could not zoom the PDF.'); });
        }}>{scale * 100}%</button>)}
    </div>
    {error && <p role="alert">{error}</p>}
    <main ref={host} aria-label="PDF" />
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('The reader root is missing');
createRoot(root).render(<Reader />);
