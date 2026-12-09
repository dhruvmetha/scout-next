import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';

const webp = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAgA0JaQAA3AA/vuUAAA=';
const otherWebp = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoCAAIAAgA0JaQAA3AA/vv9UAA=';
const invalidWebp = 'UklGRgQAAABXRUJQ';
const assetPath = (body: string) => 'thumbs/' + createHash('sha256').update(Buffer.from(body, 'base64')).digest('hex') + '.webp';
const path = assetPath(webp);
type ReadOptions = { path: string; owner?: string; authorization?: 'verified' | 'offline' | null; status?: number; body?: string; pause?: boolean };
declare const Media: typeof import('../../src/data/media');
declare const Database: typeof import('../../src/platform/database');
declare const readImage: (options: ReadOptions) => Promise<{ body: string | null; requests: unknown[] }>;
declare const resumeImage: () => void;
declare const imageRequested: () => Promise<void>;

const assets = new Map<string, string>();
test.beforeAll(async () => {
  const output = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: {
        entry: { media: 'src/data/media.ts', database: 'src/platform/database.ts' },
        formats: ['es'],
        fileName: (_format, entry) => entry + '.js',
      },
    },
  });
  for (const bundle of [output].flat()) {
    if (!('output' in bundle)) throw new Error('Expected built cache modules');
    for (const chunk of bundle.output) {
      if (chunk.type === 'chunk') assets.set(chunk.fileName, chunk.code);
    }
  }
});

test.beforeEach(async ({ context, page }) => {
  await context.route('**/media-cache-test/**', (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    const code = assets.get(file);
    return code === undefined
      ? route.fulfill({ contentType: 'text/html', body: `<script type="module">
          import * as Media from './media.js';
          import * as Database from './database.js';
          Object.assign(globalThis, { Media, Database });
        </script>` })
      : route.fulfill({ contentType: 'text/javascript', body: code });
  });
  await page.goto('/media-cache-test/');
});

async function prepare(page: Page) {
  await page.evaluate(() => {
    Object.assign(globalThis, {
      async readImage(options: ReadOptions) {
        const requests: unknown[] = [];
        const signal = new AbortController().signal;
        const fence = await Database.captureCacheFence(signal);
        if (!fence) throw new Error('Missing fixture fence');
        const image = await Media.readMediaAsset(options.path, {
          owner: options.owner ?? 'fixture-owner',
          fence,
          authorization: () => options.authorization === undefined ? 'verified' : options.authorization,
          token: 'synthetic-media-token',
          async send(url, init) {
            requests.push({ url, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)),
              cache: init?.cache, redirect: init?.redirect });
            if (options.pause) {
              const response = Promise.withResolvers<undefined>();
              Object.assign(globalThis, { resumeImage: () => { response.resolve(undefined); } });
              await imageRequested();
              await response.promise;
            }
            const bytes = options.body ? Uint8Array.from(atob(options.body), char => char.charCodeAt(0)) : null;
            return new Response(bytes, { status: options.status ?? 200 });
          },
        });
        return { body: image && btoa(String.fromCharCode(...new Uint8Array(await image.arrayBuffer()))), requests };
      },
    });
  });
  return (options: ReadOptions) => page.evaluate(read => readImage(read), options);
}

test('authenticates one exact asset read and reuses the same bytes after reload', async ({ page }) => {
  const read = await prepare(page);
  expect(await read({ path, body: webp })).toEqual({
    body: webp,
    requests: [{
      url: 'https://api.github.com/repos/dhruvmetha/scholar-dashboard-media/contents/' + path,
      method: 'GET',
      headers: { accept: 'application/vnd.github.raw+json', authorization: 'Bearer synthetic-media-token' },
      cache: 'no-store',
      redirect: 'error',
    }],
  });
  await page.reload();
  await prepare(page);
  expect(await read({ path, authorization: 'offline' })).toEqual({ body: webp, requests: [] });
});

for (const [label, badPath, body] of [
  ['wrong digest', path, otherWebp],
  ['invalid WebP', assetPath(invalidWebp), invalidWebp],
] as const) {
  test(`does not reuse bytes with ${label}`, async ({ page }) => {
    const read = await prepare(page);
    expect((await read({ path: badPath, body })).body).toBeNull();
    expect(await read({ path: badPath, authorization: 'offline' }))
      .toEqual({ body: null, requests: [] });
  });
}

test('denied authorization cannot use a saved asset', async ({ page }) => {
  const read = await prepare(page);
  expect((await read({ path, body: webp })).body).toBe(webp);
  expect(await read({ path, authorization: null })).toEqual({ body: null, requests: [] });
});

test('another owner cannot reuse a saved asset', async ({ page }) => {
  const read = await prepare(page);
  expect((await read({ path, body: webp })).body).toBe(webp);
  expect((await read({ path, owner: 'another-owner', status: 404 })).body).toBeNull();
});

test('sign-out in another tab erases preview media and fences out an arriving response', async ({ context, page }) => {
  const eraser = await context.newPage();
  await eraser.goto('/media-cache-test/');
  const read = await prepare(page);
  expect((await read({ path, body: webp, owner: 'previous-owner' })).body).toBe(webp);
  await eraser.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('scholar_library_cache');
      request.onupgradeneeded = () => request.result.createObjectStore('entries').put('classic offline fixture', 'file:papers_state.csv');
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => { reject(request.error ?? new Error('Could not seed Classic cache')); };
    });
  });

  const started = Promise.withResolvers<undefined>();
  await page.exposeFunction('imageRequested', () => { started.resolve(undefined); });
  const pending = read({ path, body: webp, pause: true });
  await Promise.race([started.promise, pending]);
  await eraser.evaluate(() => Database.signOutStorage(new AbortController()));
  await page.evaluate(() => { resumeImage(); });
  expect((await pending).body).toBeNull();

  await page.reload();
  await prepare(page);
  for (const owner of ['fixture-owner', 'previous-owner', 'another-owner']) {
    expect(await read({ path, owner, authorization: 'offline' }))
      .toEqual({ body: null, requests: [] });
  }
  expect(await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('scholar_library_cache');
      request.onsuccess = () => { resolve(request.result); };
      request.onerror = () => { reject(request.error ?? new Error('Could not open Classic cache')); };
    });
    try {
      return await Database.databaseTransaction(db, ['entries'], 'readonly', tx => tx.objectStore('entries').get('file:papers_state.csv'));
    } finally {
      db.close();
    }
  })).toBe('classic offline fixture');
});
