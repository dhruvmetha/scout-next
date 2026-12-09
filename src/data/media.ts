type ReadDataAt = (path: string, head: string) => Promise<Uint8Array | null>;
type PaperFigure = { n: number; caption: string; src: string };
type MediaEntry = {
  figure?: PaperFigure & { thumb: string; w: number; h: number };
  video?: { kind: 'file' | 'youtube'; src: string; poster: string; page: string };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isPaperId(value: string): boolean {
  return /^[\w-][\w.-]*$/.test(value) && !value.startsWith('up-');
}

function isAssetPath(value: unknown): value is string {
  return typeof value === 'string' && /^thumbs\/[0-9a-f]{64}\.webp$/.test(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]/i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

function isPaperFigure(value: unknown): value is Record<string, unknown> & PaperFigure {
  return isRecord(value) && isPositiveInteger(value.n)
    && typeof value.caption === 'string' && isSourceUrl(value.src);
}

async function readJson(readDataAt: ReadDataAt, path: string, head: string): Promise<unknown> {
  // Transport errors must reach the caller so revocation cannot look like missing media.
  const bytes = await readDataAt(path, head);
  if (bytes === null) return null;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
}

export async function readMediaIndex(readDataAt: ReadDataAt, head: string): Promise<Record<string, MediaEntry>> {
  const value = await readJson(readDataAt, 'media/index.json', head);
  const papers: Record<string, MediaEntry> = {};
  Object.setPrototypeOf(papers, null);
  if (!isRecord(value) || value.schema !== 1 || !isRecord(value.papers)) return papers;

  for (const [id, entry] of Object.entries(value.papers)) {
    if (!isPaperId(id) || !isRecord(entry)) continue;
    const { figure, video } = entry;
    const media: MediaEntry = {};

    if (figure !== undefined) {
      if (!isPaperFigure(figure)) continue;
      const { n, caption, src, thumb, w, h } = figure;
      if (!isAssetPath(thumb) || !isPositiveInteger(w) || !isPositiveInteger(h)) continue;
      media.figure = { n, caption, src, thumb, w, h };
    }

    if (video !== undefined) {
      if (!isRecord(video)) continue;
      const { kind, src, poster, page } = video;
      if ((kind !== 'file' && kind !== 'youtube') || !isAssetPath(poster)
        || !isSourceUrl(src) || !isSourceUrl(page)) continue;
      // The worker writes every YouTube video as its no-cookie embed address.
      if (kind === 'youtube' && !/^https:\/\/www\.youtube-nocookie\.com\/embed\/[\w-]{11}$/.test(src)) continue;

      media.video = { kind, src, poster, page };
    }

    papers[id] = media;
  }
  return papers;
}

export async function readPaperFigures(readDataAt: ReadDataAt, head: string, paperId: string): Promise<PaperFigure[]> {
  if (!isPaperId(paperId)) return [];
  const value = await readJson(readDataAt, `media/papers/${paperId}.json`, head);
  if (!isRecord(value) || value.schema !== 1 || !Array.isArray(value.figures)) return [];

  return value.figures.filter(isPaperFigure).map(({ n, caption, src }) => ({ n, caption, src }));
}
