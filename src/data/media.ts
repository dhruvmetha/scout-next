import { readCachedMedia, type MediaCacheSession } from '../platform/media-cache';
import { githubReader, isMediaAssetPath, mediaRepository, type GitHubRequest } from './github';
import { hex } from './git-blob';
import { isRecord } from './json';

type ReadDataAt = (path: string, head: string) => Promise<Uint8Array | null>;
type PaperFigure = { n: number; caption: string; src: string };
type MediaEntry = {
  figure?: PaperFigure & { thumb: string; w: number; h: number };
  video?: { kind: 'file' | 'youtube'; src: string; poster: string; page: string };
};

function isPaperId(value: string): boolean {
  return /^[\w-][\w.-]*$/.test(value) && !value.startsWith('up-');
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
      if (!isMediaAssetPath(thumb) || !isPositiveInteger(w) || !isPositiveInteger(h)) continue;
      media.figure = { n, caption, src, thumb, w, h };
    }

    if (video !== undefined) {
      if (!isRecord(video)) continue;
      const { kind, src, poster, page } = video;
      if ((kind !== 'file' && kind !== 'youtube') || !isMediaAssetPath(poster)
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

type MediaAssetSession = Readonly<MediaCacheSession & { owner: string; send: GitHubRequest; token: string }>;

export function readMediaAsset(path: string, session: MediaAssetSession): Promise<Blob | null> {
  if (!isMediaAssetPath(path) || !session.owner || !session.token.trim()) return Promise.resolve(null);
  const expected = path.slice('thumbs/'.length, -'.webp'.length);
  const reader = githubReader(session.send, mediaRepository, 'main', session.fence.signal, session.token);
  return readCachedMedia([session.owner, mediaRepository, path], session, () => reader.readMediaBytes(path), async bytes => {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    if (hex(new Uint8Array(digest)) !== expected || bytes.byteLength < 12) return null;
    const header = new DataView(bytes);
    // Decoders can sniff another format even when the Blob claims to be WebP.
    if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57454250
      || header.getUint32(4, true) !== bytes.byteLength - 8) return null;
    const blob = new Blob([bytes], { type: 'image/webp' });
    const image = await createImageBitmap(blob).catch(() => null);
    if (!image) return null;
    image.close();
    return blob;
  });
}
