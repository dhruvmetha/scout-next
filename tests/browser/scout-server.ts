import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { fixtureGit } from '../../src/data/fixture-git';

const classicPath = '/scholar-dashboard/';
const nextPath = '/scout-next/';
export const notesModulePath = '/__test__/library.js';
export const fixtureApi = 'https://api.github.com/repos/synthetic/private-papers';
const papaURL = 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js';

type GitRequest = { client: Page | null; path: string; method: string; ref: string | null; body: unknown; status: number };

export async function scoutServer(context: BrowserContext, files: Record<string, string | Uint8Array>, notesModule?: Buffer) {
  const classicRoot = process.env.CLASSIC_ROOT;
  if (!classicRoot) throw new Error('Set CLASSIC_ROOT to the frozen r49 Classic checkout');
  const baseline: unknown = JSON.parse(await readFile('docs/parity/classic-baseline.json', 'utf8'));
  const index = await readFile(resolve(classicRoot, 'index.html'));
  if (!baseline || typeof baseline !== 'object' || !('index_sha256' in baseline)
    || createHash('sha256').update(index).digest('hex') !== baseline.index_sha256) {
    throw new Error('CLASSIC_ROOT/index.html does not match the frozen r49 baseline');
  }
  const papa = await readFile(resolve(classicRoot, 'tests/fixtures/vendor/papaparse-5.4.1/package/papaparse.min.js'));
  const git = fixtureGit({
    'papers_database.csv': 'id,title,authors,relevance_tier,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n'
      + 'example-paper-amber,Folding paper moons,Mira Example,probably,,,,,,\n'
      + 'example-paper-blue,Folding paper stars,Mira Example,probably,,,,,,\n',
    'papers_state.csv': 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed\n',
    'interests_database.csv': 'interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases\n',
    'groups_database.csv': 'group_name|status|description|display_order|date_added|notes\n',
    ...files,
  });
  const assets = new Map<string, { body: Buffer; type: string }>([
    [classicPath, { body: index, type: 'text/html' }],
    ...await Promise.all(Object.entries({
      'scholar_config.js': 'text/javascript', 'manifest.webmanifest': 'application/manifest+json',
      'icon.svg': 'image/svg+xml', 'apple-touch-icon.png': 'image/png',
    }).map(async ([name, type]) =>
      [classicPath + name, { body: await readFile(resolve(classicRoot, name)), type }] as const)),
    ...Object.entries({
      'instance.json': { schema: 2, data_repo: 'synthetic/private-papers', branch: 'main',
        site: 'https://synthetic.example/scholar-dashboard/', public_read: false, auth: 'pat',
        share_pages: false, bridge_origins: ['https://synthetic.example'] },
      'scholar.config.json': { schema: 1, owner: { name: 'Synthetic Owner', homepage: 'https://synthetic.example/' },
        focus: 'Paper models.', group_aliases: {}, venues: [] },
    }).map(([name, config]) => [classicPath + name, { body: Buffer.from(JSON.stringify(config)), type: 'application/json' }] as const),
  ]);
  if (notesModule) assets.set(notesModulePath, { body: notesModule, type: 'text/javascript' });
  const http = createServer();
  http.on('request', (req, res) => {
    void (async () => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const asset = assets.get(path);
      if (req.method === 'GET' && asset) {
        res.writeHead(200, { 'content-type': asset.type });
        res.end(asset.body);
        return;
      }
      const next = path === nextPath ? 'index.html' : /^\/scout-next\/(assets\/[\w.-]+)$/.exec(path)?.[1];
      if (req.method === 'GET' && next) {
        const type = next.endsWith('.html') ? 'text/html' : next.endsWith('.js') ? 'text/javascript'
          : next.endsWith('.css') ? 'text/css' : 'application/octet-stream';
        const body = await readFile(resolve('dist', next));
        res.writeHead(200, { 'content-type': type });
        res.end(body);
        return;
      }
      res.writeHead(404).end();
    })().catch(() => res.writeHead(404).end());
  });
  const listening = once(http, 'listening');
  http.listen(0, '127.0.0.1');
  await listening;
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No loopback address for Scout test server');
  const origin = `http://127.0.0.1:${String(address.port)}`;
  const requests: GitRequest[] = [];
  const server = {
    origin, requests,
    async request(request: Request, client: Page | null = null) {
      const url = new URL(request.url);
      const body: unknown = request.body ? await request.clone().json() : null;
      const response = await git(request);
      requests.push({ client, path: decodeURIComponent(url.pathname.slice(new URL(fixtureApi).pathname.length)),
        method: request.method, ref: url.searchParams.get('ref'), body, status: response.status });
      return response;
    },
    async head() {
      const ref: unknown = await (await server.request(new Request(fixtureApi + '/git/ref/heads/main'))).json();
      if (!ref || typeof ref !== 'object' || !('object' in ref) || !ref.object || typeof ref.object !== 'object'
        || !('sha' in ref.object) || typeof ref.object.sha !== 'string') throw new Error('Missing fixture branch');
      return ref.object.sha;
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        http.close((error) => { if (error) reject(error); else resolve(); });
      });
    },
  };

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    const cors = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PATCH, PUT, OPTIONS' };
    if (url.href === papaURL) return route.fulfill({ body: papa, contentType: 'text/javascript', headers: cors });
    if (url.href === fixtureApi || url.href.startsWith(fixtureApi + '/')) {
      const method = request.method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = request.postDataBuffer();
      const response = await server.request(new Request(url, {
        method, headers: request.headers(), ...(body ? { body: new Uint8Array(body) } : {}),
      }), request.frame().page());
      return route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()),
        headers: { ...Object.fromEntries(response.headers), ...cors } });
    }
    return route.abort();
  });
  return server;
}
