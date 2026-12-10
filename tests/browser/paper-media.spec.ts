import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { fixtureGit } from '../../src/data/fixture-git';
import example from '../media/example.json' with { type: 'json' };

const dataApi = 'https://api.github.com/repos/dhruvmetha/scholar-dashboard-data';
const paper = 'example-paper-amber';
const modulePath = '/scout-next/__media-test__/';
const scripts = new Map<string, string>();
declare const Library: typeof import('../../src/data/library');
declare const Media: typeof import('../../src/data/media');
declare const Identity: typeof import('../../src/platform/identity');

function external(url: URL) {
  return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname !== '127.0.0.1';
}

test.beforeAll(async () => {
  const result = await build({
    configFile: false, base: '/scout-next/', logLevel: 'error',
    build: { write: false, lib: {
      entry: { library: 'src/data/library.ts', media: 'src/data/media.ts', identity: 'src/platform/identity.ts' },
      formats: ['es'],
    } },
  });
  for (const output of [result].flat()) {
    if (!('output' in output)) throw new Error('Missing browser test modules');
    for (const file of output.output) if (file.type === 'chunk') scripts.set(file.fileName, file.code);
  }
});

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ context }) => {
  await context.route(`**${modulePath}*`, route => {
    const name = new URL(route.request().url()).pathname.slice(modulePath.length);
    const code = name === 'start.js'
      ? `import * as Library from './library.js'; import * as Media from './media.js';
         import * as Identity from './identity.js'; Object.assign(globalThis, { Library, Media, Identity });`
      : scripts.get(name);
    return code === undefined ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: code });
  });
});

async function loadTestModules(page: Page) {
  await page.goto('./');
  await page.addScriptTag({ type: 'module', url: `${modulePath}start.js` });
}

test('inspection reads pinned metadata under the built CSP and never accesses the media repo', async ({ context, page }) => {
  const git = fixtureGit({
    'papers_database.csv': `id,title\n${paper},Folding paper moons\n`,
    'media/index.json': JSON.stringify(example.index),
    [`media/papers/${paper}.json`]: JSON.stringify(example.detail),
  });
  const outbound: { url: string; authorization: string | undefined; method: string }[] = [];
  await context.route(external, async route => {
    const request = route.request();
    const url = request.url();
    const method = request.method();
    outbound.push({ url, method, authorization: request.headers().authorization });
    if (url !== dataApi && !url.startsWith(`${dataApi}/`)) return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const response = await git(url, { method, headers: request.headers() });
    return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
  });
  await loadTestModules(page);
  const result = await page.evaluate(async ({ paper }) => {
    const reader = Library.openInspection('invented-inspection-key', Identity.storageName);
    const head = await reader.head();
    await reader.readAt(head, 'papers_database.csv');
    const media = await Media.loadPaperMedia(reader, head, 'inspection');
    const lead = media.lead(paper);
    const preview = await media.readPreviewUrl(paper, reader.signal);
    const figures = await media.readFigures(paper, reader.signal);
    const retry = await media.readPreviewUrl(paper, reader.signal);
    await reader.lock();
    const locked = await media.readPreviewUrl(paper, reader.signal);
    const reopened = Library.openInspection(undefined, Identity.storageName);
    await reopened.signOut();
    return { head, lead, preview, figures, retry, locked, credential: localStorage.getItem(Identity.storageName('inspection-token')) };
  }, { paper });
  expect(result.lead).toEqual(example.index.papers[paper]);
  expect(result.figures).toEqual(example.detail.figures);
  expect([result.preview, result.retry, result.locked, result.credential]).toEqual([null, null, null, null]);
  const requests = outbound.filter(item => item.method !== 'OPTIONS');
  expect(requests.filter(item => item.url.includes('/contents/media/')).map(item => item.url)).toEqual([
    `${dataApi}/contents/media/index.json?ref=${result.head}`,
    `${dataApi}/contents/media/papers/${paper}.json?ref=${result.head}`,
  ]);
  expect(outbound.every(({ url }) => url === dataApi || url.startsWith(`${dataApi}/`))).toBe(true);
  expect(requests.every(({ method, authorization }) => method === 'GET' && authorization === 'Bearer invented-inspection-key')).toBe(true);
});

test('fixture mode delivers its verified poster and clip from the built base', async ({ context, page }) => {
  const video = example.index.papers[paper].video;
  const bytes = await readFile('public/fixtures/media/poster.webp');
  const poster = `thumbs/${createHash('sha256').update(bytes).digest('hex')}.webp`;
  await context.route('**/scout-next/fixtures/library.json', route => route.fulfill({ json: {
    'media/index.json': JSON.stringify({ schema: 1, papers: { [paper]: { video: { ...video, poster } } } }),
  } }));
  const outbound: string[] = [];
  await context.route(external, route => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await loadTestModules(page);
  const preview = await page.evaluate(async paper => {
    const reader = Library.openFixtureLibrary();
    const media = await Media.loadPaperMedia(reader, await reader.head(), 'fixture');
    const url = await media.readPreviewUrl(paper, reader.signal);
    const src = media.lead(paper)?.video?.src;
    if (!url || !src) throw new Error('Missing fixture media');
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return { width: image.naturalWidth, src };
    } finally {
      await reader.lock();
    }
  }, paper);
  expect(preview).toEqual({ width: 320, src: '/scout-next/fixtures/media/demo.webm' });
  const clip = await context.request.get(preview.src);
  expect(clip.ok()).toBe(true);
  expect(await clip.body()).toEqual(await readFile('public/fixtures/media/demo.webm'));
  const worker = await context.request.get('sw.js');
  expect(worker.ok()).toBe(true);
  expect(await worker.text()).not.toContain('fixtures/media/');
  expect(outbound).toEqual([]);
});

test('the built policy allows only the source hosts for public media', async ({ context, page }) => {
  const image = 'https://arxiv.org/html/0000.00000/figure.webp';
  const player = 'https://www.youtube-nocookie.com/embed/SCOUTdemo00';
  const blocked = 'https://unapproved.example.invalid/figure.webp';
  const body = await readFile('public/fixtures/media/figure.webp');
  const requested: string[] = [];
  await context.route(external, async route => {
    const url = route.request().url();
    requested.push(url);
    expect(route.request().headers().authorization).toBeUndefined();
    if (url === image) return route.fulfill({ contentType: 'image/webp', body });
    if (url === player) return route.fulfill({ contentType: 'text/html', body: '<p>Invented player</p>' });
    return route.abort();
  });
  await page.goto('./');
  expect(requested).toEqual([]);
  await page.evaluate(async ({ image, player, blocked }) => {
    const figure = new Image();
    figure.src = image;
    await figure.decode();
    const frame = document.createElement('iframe');
    frame.src = player;
    document.body.append(frame);
    const refused = new Image();
    refused.src = blocked;
    await refused.decode().catch(() => undefined);
  }, { image, player, blocked });
  await expect(page.frameLocator('iframe').getByText('Invented player')).toBeVisible();
  expect(requested).toEqual([image, player]);
});
