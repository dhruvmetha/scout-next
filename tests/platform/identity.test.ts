import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import { expect, test, vi } from 'vitest';

const classicIdentity = { id: './', start_url: './#all', scope: './' };

test.each([
  ['/scout-next/', undefined, 'Scout Preview'],
  ['/scholar-dashboard/', 'production', 'Scout'],
] as const)('%s emits its own installable app', { timeout: 30_000 }, async (base, identity, name) => {
  const outDir = await mkdtemp(join(process.cwd(), '.tmp/identity-'));
  vi.stubEnv('SCOUT_BUILD_IDENTITY', identity);
  vi.stubEnv('NODE_ENV', 'production');
  try {
    await build({ logLevel: 'silent', build: { outDir } });

    const html = await readFile(join(outDir, 'index.html'), 'utf8');
    expect(html).toContain(`rel="manifest" href="${base}manifest.webmanifest"`);
    const manifest: unknown = JSON.parse(await readFile(join(outDir, 'manifest.webmanifest'), 'utf8'));
    expect(manifest).toMatchObject({ ...classicIdentity, name, short_name: name });
    const manifestUrl = new URL(`${base}manifest.webmanifest`, 'https://example.invalid');

    const icons = ['icon-192.png', 'icon-512.png', 'icon.svg'];
    expect(manifest).toMatchObject({ icons: icons.map((src) => ({ src })) });
    for (const icon of icons) {
      expect((await stat(join(outDir, icon))).size).toBeGreaterThan(0);
    }

    const script = html.match(/<script[^>]+src="([^"]+)"/)?.[1] ?? '';
    const stylesheet = html.match(/<link rel="stylesheet"[^>]+href="([^"]+)"/)?.[1] ?? '';
    for (const asset of [script, stylesheet]) {
      expect(asset.startsWith(`${base}assets/`)).toBe(true);
      expect((await stat(join(outDir, asset.slice(base.length)))).isFile()).toBe(true);
    }

    const app = await readFile(join(outDir, script.slice(base.length)), 'utf8');
    const registration = app.match(/\.register\(["'`]([^"'`]+)["'`],\{scope:["'`]([^"'`]+)["'`]\}\)/);
    expect(registration?.slice(1)).toEqual([`${base}sw.js`, base]);
    const worker = await readFile(join(outDir, 'sw.js'), 'utf8');
    const spikeHtml = await readFile(join(outDir, 'spikes/reader/index.html'), 'utf8');
    const spikeScript = spikeHtml.match(/<script[^>]+src="([^"]+)"/)?.[1] ?? '';
    expect(spikeScript.startsWith(`${base}assets/`)).toBe(true);
    expect(worker.includes(spikeScript.slice(base.length))).toBe(false);
    expect(worker.includes(script.slice(base.length))).toBe(true);
    expect(worker.includes(stylesheet.slice(base.length))).toBe(true);
    const otherBase = identity === 'production' ? '/scout-next/' : '/scholar-dashboard/';
    for (const emitted of [html, app, worker]) expect(emitted).not.toContain(otherBase);

    const names = new Set(identity === 'production' ? [] : ['scout-shell-v5', 'sx-preview-shell-v0']);
    const events = new EventTarget();
    const location = new URL('sw.js', manifestUrl);
    const caches = {
      open: (cache: string) => {
        names.add(cache);
        return Promise.resolve({ keys: () => Promise.resolve([]) });
      },
      keys: () => Promise.resolve([...names]),
      delete: (cache: string) => Promise.resolve(names.delete(cache)),
    };
    runInNewContext(worker, {
      self: { caches, registration: { scope: new URL('./', location).href }, addEventListener: events.addEventListener.bind(events) },
      caches, location, URL,
    });
    const activation: Promise<unknown>[] = [];
    events.dispatchEvent(Object.assign(new Event('activate'), {
      waitUntil: (promise: Promise<unknown>) => activation.push(promise),
    }));
    await Promise.all(activation);
    expect([...names].sort()).toEqual(identity === 'production'
      ? ['scout-app-shell-v1'] : ['scout-shell-v5', 'sx-preview-shell-v1']);
  } finally {
    vi.unstubAllEnvs();
    await rm(outDir, { recursive: true, force: true });
  }
});

test('the build rejects an unknown identity', async () => {
  vi.stubEnv('SCOUT_BUILD_IDENTITY', 'other');
  try {
    await expect(build({ logLevel: 'silent', build: { write: false } }).then(() => undefined))
      .rejects.toThrow('SCOUT_BUILD_IDENTITY');
  } finally {
    vi.unstubAllEnvs();
  }
});

test.each([
  ['preview', 'sx-preview-scout_example'],
  ['production', 'scout_example'],
] as const)('%s names its own browser storage', async (identity, name) => {
  vi.stubEnv('SCOUT_BUILD_IDENTITY', identity);
  vi.resetModules();
  try {
    const { storageName } = await import('../../src/platform/identity');
    expect(storageName('scout_example')).toBe(name);
  } finally {
    vi.unstubAllEnvs();
  }
});
