import { gitBlobSha } from './git-blob';
import { isRecord } from './json';
import type { captureLibraryCache } from './library-cache';

export type GitHubRequest = (url: string, init?: RequestInit) => Promise<Response>;
export type GitHubFile = { bytes: Uint8Array<ArrayBuffer>; sha: string; text?: string };
export type FileCache = Pick<NonNullable<Awaited<ReturnType<typeof captureLibraryCache>>>, 'getFile' | 'putFile'>;

export function isFixtureTarget(repo: string, branch: string) {
  return branch === 'main' && (repo === 'example-owner/fixture-library' || repo === 'synthetic/private-papers');
}

export class GitHubReadError extends Error {
  constructor(
    readonly status: number,
    readonly outcome: 'refused' | 'retry' | 'invalid',
    message = `GitHub read failed (${String(status)})`,
  ) {
    super(message);
  }
}

export class GitHubCreateConflict extends Error {
  constructor() {
    super('A different file already exists at this path');
  }
}

export const mediaRepository = 'dhruvmetha/scholar-dashboard-media';
export function isMediaAssetPath(value: unknown): value is string {
  return typeof value === 'string' && /^thumbs\/[0-9a-f]{64}\.webp$/.test(value);
}

export function isMediaPaperId(value: string): boolean {
  return /^[\w-][\w.-]*$/.test(value) && !value.startsWith('up-') && !value.includes('..');
}

const MiB = 1024 * 1024;
const fileCaps = new Map([
  ['papers_database.csv', 16 * MiB], ['interests_database.csv', 2 * MiB], ['groups_database.csv', 2 * MiB],
  ['papers_state.csv', 4 * MiB], ['people_database.csv', 256 * 1024], ['reading_lists.json', 512 * 1024],
  ['daily/current.json', MiB], ['daily_handled.json', 4 * MiB],
  ['briefs/_index.json', 2 * MiB], ['taste.json', 4 * MiB], ['activity.json', 64 * 1024],
  ['media/index.json', 4 * MiB],
]);
const shaPattern = /^[0-9a-f]{40}$/;
const blobRoute = /^\/git\/blobs\/[0-9a-f]{40}$/;
const commitRoute = /^\/git\/commits\/[0-9a-f]{40}$/;
const contentsRoute = /^\/contents\/([^?]+)\?ref=[0-9a-f]{40}$/;
const jsonMedia = 'application/vnd.github+json';
const rawMedia = 'application/vnd.github.raw+json';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const limitMessage = /rate limit|abuse|too many requests|try again later/i;
const refusalMessage = /resource not accessible by|must have (?:admin|push|write|maintain|triage|read|pull)[\w ]* (?:access|rights|permission)|write access to (?:the |this )?repository not granted|permission to \S+ denied|protected by organization saml enforcement|enabled oauth app access restrictions|forbids access via a fine-grained personal access token|repository access blocked|repository has been disabled|account (?:is|has been|was) suspended/i;

function fileCap(path: string): number | undefined {
  if (path.includes('..')) return;
  const mediaPaper = /^media\/papers\/(.+)\.json$/.exec(path)?.[1];
  if (mediaPaper !== undefined && isMediaPaperId(mediaPaper)) return MiB;
  if (/^annotations\/chats\/[0-9a-f]{32}\/[A-Za-z0-9][A-Za-z0-9._-]{0,199}\/(?:catalog\.json|catalog\/[0-9a-f]{2}\.json|turns\/[0-9a-f]{32}\.json)$/.test(path)) {
    return path.includes('/turns/') ? MiB : 256 * 1024;
  }
  if (/^annotations\/uploads\/[0-9a-f]{32}\/up-[0-9a-f]{12}\/(?:manifest\.json|[0-9a-f]{32}\.bin)$/.test(path)) {
    return path.endsWith('.bin') ? 16 * MiB + 28 : 256 * 1024;
  }
  if (/^annotations\/(?:_vault|_index|[A-Za-z0-9][A-Za-z0-9._-]{0,199})\.json$/.test(path)) return 4 * MiB;
  if (/^briefs\/[a-z0-9][a-z0-9-]{0,199}\.json$/.test(path) && !path.startsWith('briefs/up-')) return Infinity;
  return fileCaps.get(path);
}

async function readBytes(response: Response, cap: number, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing GitHub response body');

  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > cap) throw new Error('GitHub response exceeds its size limit');
      chunks.push(value);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function readResponse(response: Response, cap: number, signal: AbortSignal) {
  const { status, headers } = response;
  if (status === 200) return readBytes(response, cap, signal);
  let refused = status === 401 || status === 404;
  if (status === 403 && !headers.get('Retry-After') && headers.get('X-RateLimit-Remaining') !== '0') {
    // A bare or unreadable 403 can be a rate limit.
    try {
      const bytes = await readBytes(response, 4096, AbortSignal.any([signal, AbortSignal.timeout(2000)]));
      const body: unknown = JSON.parse(decoder.decode(bytes));
      const message = isRecord(body) && typeof body.message === 'string' ? body.message : '';
      refused = !limitMessage.test(message) && refusalMessage.test(message);
    } catch {
      signal.throwIfAborted();
    }
  } else {
    void response.body?.cancel().catch(() => undefined);
  }
  throw new GitHubReadError(status, refused ? 'refused' : 'retry');
}

export function githubReader(send: GitHubRequest, repo: string, branch: string, signal: AbortSignal, token?: string) {
  const base = `https://api.github.com/repos/${repo}`;
  const ref = `refs/heads/${branch}`;
  const refUrl = `${base}/git/ref/heads/${branch}`;

  async function request(url: string, init?: RequestInit) {
    const requestSignal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal;
    requestSignal.throwIfAborted();
    if (typeof url !== 'string') throw new Error('Inspection request denied');
    const route = url.startsWith(`${base}/`) ? url.slice(base.length) : '';
    const media = repo === mediaRepository && route.startsWith('/contents/') && isMediaAssetPath(route.slice(10));
    const raw = media || blobRoute.test(route);
    if (token !== undefined) {
      const path = contentsRoute.exec(route)?.[1];
      if ((init?.method ?? 'GET') !== 'GET' || (
        url !== base && url !== refUrl && !raw && !commitRoute.test(route) &&
        (path === undefined || fileCap(path) === undefined)
      )) throw new Error('Inspection request denied');

      init = {
        method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, Accept: raw ? rawMedia : jsonMedia },
      };
    }
    const response = await send(url, { ...init, signal: requestSignal });
    requestSignal.throwIfAborted();
    if (response.redirected || (response.url && response.url !== url)) throw new Error('Unexpected GitHub response');
    return response;
  }

  async function readJson(response: Response, cap: number): Promise<unknown> {
    const bytes = await readResponse(response, cap, signal);
    signal.throwIfAborted();
    return JSON.parse(decoder.decode(bytes));
  }

  async function verifyRepository() {
    const info = await readJson(await request(base), 256 * 1024);
    if (!isRecord(info) || typeof info.full_name !== 'string' ||
      info.full_name.toLowerCase() !== repo.toLowerCase() || info.private !== true) {
      throw new Error('Unexpected GitHub repository');
    }
  }

  async function head() {
    if (token !== undefined) await verifyRepository();
    const info = await readJson(await request(refUrl), 64 * 1024);
    signal.throwIfAborted();
    const commit = isRecord(info) && info.ref === ref ? info.object : undefined;
    if (!isRecord(commit) || commit.type !== 'commit' ||
      typeof commit.sha !== 'string' || !shaPattern.test(commit.sha)) {
      throw new Error('Invalid GitHub branch reference');
    }
    return commit.sha;
  }

  async function readAt(head: string, path: string, options?: {
    cache?: FileCache; maxBytes?: number; expectedSize?: number; raw?: boolean;
  }): Promise<GitHubFile | null> {
    const { cache, maxBytes, expectedSize, raw } = options ?? {};
    const limit = fileCap(path) ?? (token === undefined && isFixtureTarget(repo, branch) ? maxBytes : undefined);
    if (limit === undefined || path.includes('..') || !shaPattern.test(head)) {
      throw new Error('Invalid GitHub file path or commit');
    }
    const cap = Math.min(limit, maxBytes ?? limit);
    if (!(cap >= 0)) throw new Error('Invalid GitHub file size limit');
    const response = await request(`${base}/contents/${path}?ref=${head}`);
    if (response.status === 404) {
      void response.body?.cancel().catch(() => undefined);
      if (path === 'papers_database.csv' || path === 'interests_database.csv') {
        throw new GitHubReadError(404, 'refused', 'GitHub required file was not found');
      }
      await verifyRepository();
      // Metadata access can survive loss of Contents permission.
      const commit = await readJson(await request(`${base}/git/commits/${head}`), MiB);
      signal.throwIfAborted();
      if (!isRecord(commit) || commit.sha !== head) {
        throw new Error('Unexpected GitHub commit');
      }
      return null;
    }
    const info = await readJson(response, Math.ceil(Math.min(cap, MiB) * 1.5) + 256 * 1024);
    if (!isRecord(info) || info.type !== 'file' || info.path !== path ||
      typeof info.sha !== 'string' || !shaPattern.test(info.sha) || typeof info.size !== 'number' ||
      !Number.isSafeInteger(info.size) || info.size < 0) {
      throw new Error('Invalid GitHub Contents metadata');
    }
    const { sha, size } = info;
    if (expectedSize !== undefined && size !== expectedSize) throw new GitHubCreateConflict();
    if (size > cap) throw new GitHubReadError(200, 'invalid', 'GitHub Contents metadata exceeds its size limit');
    const cached = cache ? await cache.getFile(path, { sha, size }).catch(() => null) : null;
    signal.throwIfAborted();
    let bytes = cached;
    if (!bytes) {
      const blob = await request(`${base}/git/blobs/${sha}`, { headers: { Accept: rawMedia } });
      bytes = await readResponse(blob, size, signal);
      if (bytes.length !== size) throw new Error('GitHub blob size mismatch');
      const actualSha = await gitBlobSha(bytes);
      signal.throwIfAborted();
      if (actualSha !== sha) throw new Error('GitHub blob SHA mismatch');
    }
    const file = raw || path.endsWith('.bin') || path === 'taste.json' || path === 'activity.json' || path.startsWith('media/')
      ? { bytes, sha } : { bytes, sha, text: decoder.decode(bytes) };
    if (!cached && cache) void cache.putFile(path, sha, bytes).catch(() => undefined);
    return file;
  }

  async function readMediaBytes(path: string) {
    if (repo !== mediaRepository || token === undefined || !isMediaAssetPath(path)) {
      throw new Error('Invalid private media read');
    }
    return readResponse(await request(`${base}/contents/${path}`), MiB, signal);
  }

  return { head, readAt, request, readMediaBytes };
}
