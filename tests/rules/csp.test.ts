import { resolve } from 'node:path';
import { build, type Rolldown } from 'vite';
import { beforeAll, expect, test } from 'vitest';

let files: (Rolldown.OutputAsset | Rolldown.OutputChunk)[];
beforeAll(async () => {
  const result = await build({ logLevel: 'silent', build: { write: false } });
  const outputs = Array.isArray(result) ? result : [result];
  files = outputs.flatMap((output) => 'output' in output ? output.output : []);
}, 30_000);

test('Both built pages enforce their content security policy', () => {
  for (const [path, network] of [
    ['index.html', [
      "connect-src 'self' https://api.github.com",
      "img-src 'self' blob: https://arxiv.org https://export.arxiv.org",
      "media-src 'self' https://sites.google.com https://*.github.io",
      "frame-src https://www.youtube-nocookie.com",
      "manifest-src 'self'",
      "worker-src 'self'",
    ]],
    ['spikes/reader/index.html', ["connect-src 'self' https://arxiv.org", "img-src blob:", "worker-src 'self'"]],
  ] as const) {
    const html = files.find((file) => file.type === 'asset' && file.fileName === path);
    if (html?.type !== 'asset' || typeof html.source !== 'string') {
      throw new Error(`The build did not produce ${path}`);
    }
    const policy = html.source.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1];
    expect(policy?.replaceAll('&#39;', "'").split(';').map((directive) => directive.trim()).sort(), path).toEqual([
      "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "base-uri 'none'", ...network,
    ].sort());
    expect(html.source).toMatch(/src="\/[^/]+\/assets\//);
    expect(html.source).not.toMatch(/(?:src|href)="(?:https?:)?\/\//i);
  }
  expect(files.some(({ fileName }) => fileName.startsWith('assets/inter-') && fileName.endsWith('.woff2'))).toBe(true);
  const html = files.find((file) => file.type === 'asset' && file.fileName === 'index.html');
  const fallback = files.find((file) => file.type === 'asset' && file.fileName === '404.html');
  if (fallback?.type !== 'asset' || html?.type !== 'asset') throw new Error('Missing app HTML or fallback');
  expect(fallback.source).toEqual(html.source);
});

test('shipped inputs are app and reader spike only', () => {
  const entries = files.flatMap(file => file.type === 'chunk' && file.isEntry ? [file.facadeModuleId] : []);
  expect(entries.sort()).toEqual([resolve('index.html'), resolve('spikes/reader/index.html')]);
  expect(files.some(file => file.fileName === '.vite/manifest.json')).toBe(false);
});
