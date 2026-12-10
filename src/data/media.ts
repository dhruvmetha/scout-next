import { captureCacheFence } from '../platform/database';
import { readCachedMedia, type MediaCacheSession } from '../platform/media-cache';
import { githubReader, isMediaAssetPath, isMediaPaperId, mediaRepository, type GitHubRequest } from './github';
import { hex } from './git-blob';
import { isRecord } from './json';

type ReadDataAt = (path: string, head: string) => Promise<Uint8Array | null>;
type PaperFigure = { n: number; caption: string; src: string };
type MediaEntry = {
  figure?: PaperFigure & { thumb: string; w: number; h: number };
  video?: { kind: 'file' | 'youtube'; src: string; poster: string; page: string };
};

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
    if (!isMediaPaperId(id) || !isRecord(entry)) continue;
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
  if (!isMediaPaperId(paperId)) return [];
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

const fixtureAssets = new Map([
  ['thumbs/752c1e09c1004c0d8b032d97c02831f4cf24cd8d76ea599af2ab7dc3dee51894.webp', 'figure-thumb.webp'],
  ['thumbs/4f59ca3d7ee50c416d8722c9e208f5c4fbb1605adda9d0dfa7164fc9aaaccae6.webp', 'poster.webp'],
]);
const fixtureSources = new Map([
  ['https://figures.example.invalid/amber/3.png', 'figure.webp'],
  ['https://figures.example.invalid/amber/1.png', 'figure.webp'],
  ['https://projects.example.invalid/amber/demo.mp4', 'demo.webm'],
]);
const fixtureBase = `${import.meta.env.BASE_URL}fixtures/media/`;

export async function loadPaperMedia(
  reader: Pick<ReturnType<typeof githubReader>, 'readAt'> & { readonly signal: AbortSignal },
  head: string,
  mode: 'fixture' | 'inspection',
) {
  const readDataAt: ReadDataAt = (path, head) => reader.readAt(head, path).then(file => file?.bytes ?? null);
  const index = await readMediaIndex(readDataAt, head);
  reader.signal.throwIfAborted();

  function source(src: string): string {
    const fixture = mode === 'fixture' ? fixtureSources.get(src) : undefined;
    return fixture ? fixtureBase + fixture : src;
  }

  return {
    lead(paperId: string): MediaEntry | undefined {
      const entry = reader.signal.aborted ? undefined : index[paperId];
      if (!entry) return;
      const { figure, video } = entry;
      return {
        ...(figure && { figure: { ...figure, src: source(figure.src) } }),
        ...(video && { video: { ...video, src: source(video.src) } }),
      };
    },
    async readFigures(paperId: string, view: AbortSignal) {
      const signal = AbortSignal.any([view, reader.signal]);
      signal.throwIfAborted();
      const figures = await readPaperFigures(readDataAt, head, paperId);
      signal.throwIfAborted();
      return figures.map(figure => ({ ...figure, src: source(figure.src) }));
    },
    async readPreviewUrl(paperId: string, view: AbortSignal) {
      if (mode !== 'fixture' || view.aborted || reader.signal.aborted) return null;
      const entry = index[paperId];
      const path = entry?.video?.poster ?? entry?.figure?.thumb;
      const file = path && fixtureAssets.get(path);
      if (!path || !file) return null;
      const signal = AbortSignal.any([view, reader.signal]);
      const fence = await captureCacheFence(signal);
      if (!fence) return null;
      const blob = await readMediaAsset(path, {
        owner: 'fixture-owner', token: 'synthetic-media-token', authorization: () => 'verified', fence,
        async send(url, init) {
          if (url !== `https://api.github.com/repos/${mediaRepository}/contents/${path}`) return new Response(null, { status: 404 });
          const response = await fetch(fixtureBase + file, { signal: init?.signal ?? null, credentials: 'omit', redirect: 'error' });
          return new Response(response.body, { status: response.status });
        },
      });
      if (!blob || signal.aborted) return null;
      const url = URL.createObjectURL(blob);
      signal.addEventListener('abort', () => { URL.revokeObjectURL(url); }, { once: true });
      return url;
    },
  };
}
