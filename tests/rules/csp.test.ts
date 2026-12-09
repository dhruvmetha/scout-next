import { build } from 'vite';
import { expect, test } from 'vitest';

test('The built page restricts scripts, connections and fonts', { timeout: 30_000 }, async () => {
  const result = await build({ logLevel: 'silent', build: { write: false } });
  const outputs = Array.isArray(result) ? result : [result];
  const files = outputs.flatMap((output) => 'output' in output ? output.output : []);
  const html = files.find((file) => file.type === 'asset' && file.fileName === 'index.html');
  if (html?.type !== 'asset' || typeof html.source !== 'string') {
    throw new Error('The build did not produce index.html');
  }
  const policy = html.source.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i)?.[1];
  expect(policy?.replaceAll('&#39;', "'").split(';').map((directive) => directive.trim())).toEqual(expect.arrayContaining([
    "script-src 'self'",
    "connect-src 'none'",
    "font-src 'self'",
    "default-src 'none'",
  ]));
  expect(files.some(({ fileName }) => fileName.startsWith('assets/inter-') && fileName.endsWith('.woff2'))).toBe(true);
  expect(html.source).toContain('src="/scout-next/assets/');
  expect(html.source).not.toMatch(/(?:src|href)="(?:https?:)?\/\//i);
});
