import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import baseline from '../../docs/parity/classic-baseline.json' with { type: 'json' };
import { hrefFor, type Route } from '../../src/app/routes';
import { isRecord } from '../../src/data/json';
import { scoutServer } from './scout-server';

const paper = 'example-paper-amber';
const upload = 'up-0123456789ab';
const files = { 'papers_database.csv': `id,title,authors\n${paper},Folding paper moons,Mira Example\n` };
const productionBuild = { identity: 'production', dir: '.tmp/w45-production' } as const;

for (const [build, base, name] of [
  [{ identity: 'preview', dir: '.tmp/w45-preview' }, '/scout-next/', 'Scout Preview'],
  [productionBuild, '/scholar-dashboard/', 'Scout'],
] as const) {
  const { identity, dir } = build;
  test(`${identity} cold share boots from the emitted 404 with its own identity`, async ({ context, page }) => {
    const server = await scoutServer(context, files);
    try {
      server.serveBuild(build);
      const root = `${server.origin}${base}`;
      const route: Route = { kind: 'paper', id: paper, view: 'paper' };
      const href = hrefFor(route, base, true);
      expect(href).toBe(`${base}p/${paper}/#paper/${paper}/read`);
      const share = new URL(href, server.origin);
      const cold = share.origin + share.pathname;
      const fonts: string[] = [];
      page.on('response', response => {
        if (response.request().resourceType() === 'font') fonts.push(response.url());
      });
      const fallback = await page.goto(cold);
      expect(fallback?.status()).toBe(404);
      expect(fallback?.fromServiceWorker()).toBe(false);
      expect(fallback?.headers()['content-type']).toContain('text/html');
      const fallbackBody = await fallback?.body();
      expect(fallbackBody).toEqual(await readFile(`${dir}/404.html`));
      await expect(page.locator('#root').getByRole('main')).toBeAttached();
      await expect(page).toHaveURL(cold);

      const resources = await page.evaluate(async () => {
        const worker = await navigator.serviceWorker.ready;
        await document.fonts.load('16px "Inter Variable"');
        return {
          js: Array.from(document.querySelectorAll<HTMLScriptElement>('script[type=module]'), script => script.src),
          css: Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]'), link => link.href),
          manifest: document.querySelector<HTMLLinkElement>('link[rel=manifest]')?.href,
          scope: worker.scope,
          worker: worker.active?.scriptURL,
        };
      });
      expect(resources.manifest).toBe(`${root}manifest.webmanifest`);
      expect(resources.scope).toBe(root);
      expect(resources.worker).toBe(`${root}sw.js`);
      expect(resources.js.length).toBeGreaterThan(0);
      expect(resources.css.length).toBeGreaterThan(0);
      await expect.poll(() => fonts.length).toBeGreaterThan(0);

      for (const url of [root, ...resources.js, ...resources.css, ...fonts, resources.manifest, resources.worker]) {
        if (!url) throw new Error('The built page is missing a resource');
        expect(url.startsWith(root), url).toBe(true);
        const response = await context.request.get(url);
        expect(response.status(), url).toBe(200);
        expect(await response.body()).toEqual(await readFile(`${dir}/${url.slice(root.length) || 'index.html'}`));
      }

      const manifest: unknown = await (await context.request.get(`${root}manifest.webmanifest`)).json();
      if (!isRecord(manifest) || typeof manifest.start_url !== 'string' || !Array.isArray(manifest.icons)) {
        throw new Error('Invalid app manifest');
      }
      expect(manifest.name).toBe(name);
      expect(new URL(manifest.start_url, resources.manifest).href).toBe(`${root}#all`);
      const icons: unknown[] = manifest.icons;
      expect(icons).toHaveLength(3);
      for (const icon of icons) {
        if (!isRecord(icon) || typeof icon.src !== 'string') throw new Error('Invalid app manifest icon');
        const url = new URL(icon.src, resources.manifest).href;
        expect(url.startsWith(root)).toBe(true);
        expect((await context.request.get(url)).status()).toBe(200);
      }
      const seed = await page.evaluate(async (base): Promise<unknown> => (await fetch(`${base}fixtures/library.json`)).json(), base);
      expect(seed).toEqual(files);

      const missing = await context.request.get(`${root}assets/missing.js`, { headers: { accept: 'text/html' } });
      expect(missing.status()).toBe(404);
      expect(await missing.body()).toHaveLength(0);
      const unknown = await context.request.get(`${root}unknown/document`);
      expect(unknown.status()).toBe(404);
      expect(await unknown.body()).toEqual(fallbackBody);

      share.pathname += 'read/';
      share.search = '?from=share';
      expect((await page.goto(share.href))?.status()).toBe(404);
      await expect(page.locator('#root').getByRole('main')).toBeAttached();
      await expect(page).toHaveURL(share.href);
    } finally {
      await server.close();
    }
  });

  test(`${identity} serves private and upload hash links from the app root`, async ({ context, page }) => {
    const server = await scoutServer(context, {});
    try {
      server.serveBuild(build);
      for (const [id, sharePages] of [[paper, false], [upload, true]] as const) {
        const route: Route = { kind: 'paper', id, view: 'overview' };
        const href = hrefFor(route, base, sharePages);
        expect(href).toBe(`${base}#paper/${id}`);
        const url = `${server.origin}${href}`;
        const response = await page.goto(url);
        if (!sharePages) expect(response?.status()).toBe(200);
        await expect(page.locator('#root').getByRole('main')).toBeAttached();
        await expect(page).toHaveURL(url);
      }
    } finally {
      await server.close();
    }
  });
}

test('the same origin serves Classic, production Next, then Classic', async ({ context }) => {
  const server = await scoutServer(context, {});
  try {
    const url = `${server.origin}/scholar-dashboard/`;
    const classic = await context.request.get(url);
    expect(classic.status()).toBe(200);
    const classicBody = await classic.body();
    expect(createHash('sha256').update(classicBody).digest('hex')).toBe(baseline.index_sha256);
    for (const name of ['index.html', 'sw.js', 'brief_recipe.json', 'icon-192.png', 'icon-512.png', 'mycopy.js', 'mycopy-pdf.js']) {
      expect((await context.request.get(url + name)).status(), name).toBe(200);
    }
    expect((await context.request.get(`${server.origin}/scout-next/`)).status()).toBe(200);
    server.serveBuild(productionBuild);
    expect(await (await context.request.get(url)).body()).toEqual(await readFile(`${productionBuild.dir}/index.html`));
    expect((await context.request.get(url + 'mycopy.js')).status()).toBe(404);
    expect((await context.request.get(url + '..%2fw45-preview%2fmanifest.webmanifest')).status()).toBe(404);
    server.serveBuild('classic');
    expect(await (await context.request.get(url)).body()).toEqual(classicBody);
  } finally {
    await server.close();
  }
});

test('rejects a PapaParse file with the wrong digest', async ({ context }) => {
  const original = process.env.CLASSIC_PAPA;
  process.env.CLASSIC_PAPA = fileURLToPath(import.meta.url);
  try {
    await expect(scoutServer(context, {}).then(server => server.close())).rejects.toThrow('CLASSIC_PAPA does not match');
  } finally {
    if (original === undefined) delete process.env.CLASSIC_PAPA;
    else process.env.CLASSIC_PAPA = original;
  }
});
