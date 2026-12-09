import { build } from 'vite';
import { expect, test } from 'vitest';

test('Both built pages enforce their content security policy', { timeout: 30_000 }, async () => {
  const result = await build({ logLevel: 'silent', build: { write: false } });
  const outputs = Array.isArray(result) ? result : [result];
  const files = outputs.flatMap((output) => 'output' in output ? output.output : []);
  for (const [path, network] of [
    ['index.html', [
      "connect-src 'self' https://api.github.com",
      "img-src 'self'",
      "manifest-src 'self'",
      "worker-src 'self'",
    ]],
    ['spikes/reader/index.html', ["connect-src 'self' https://arxiv.org", "worker-src 'self'"]],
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
});
