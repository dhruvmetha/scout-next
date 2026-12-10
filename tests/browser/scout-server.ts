import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { build } from 'vite';
import baseline from '../../docs/parity/classic-baseline.json' with { type: 'json' };
import { fixtureGit } from '../../src/data/fixture-git';
import { checkFixtureWrites } from './fixture-writes';
import { isRecord } from '../../src/data/json';

const classicPath = '/scholar-dashboard/';
const nextPath = '/scout-next/';
const gitRelay = '/__test__/git/repos/';
export const fixtureApi = 'https://api.github.com/repos/synthetic/private-papers';
const nextFixtureApi = 'https://api.github.com/repos/example-owner/fixture-library';
const papaURL = 'https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js';
const pdfAssets = {
  'pdf.min.mjs': '27fc2a057a00f92a4334ad06e17dbd7259912954e9fb7f76400bcca5fd190a9c',
  'pdf.worker.min.mjs': '1baa1844c89c80a5b2797c916e75ab29254be46d8e9cb53cb6364d7aad84be36',
};
const contentTypes = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.mjs', 'text/javascript'], ['.css', 'text/css'],
  ['.json', 'application/json'], ['.webmanifest', 'application/manifest+json'],
  ['.woff2', 'font/woff2'], ['.png', 'image/png'], ['.svg', 'image/svg+xml'],
]);

const sha256 = (body: Buffer) => createHash('sha256').update(body).digest('hex');

async function readBuildFile(dir: string, name: string) {
  const file = resolve(dir, name);
  if (!file.startsWith(dir + sep)) return;
  const actual = await realpath(file).catch(() => undefined);
  if (actual?.startsWith(dir + sep)) return readFile(actual).catch(() => undefined);
}

const modules = {
  ScoutDatabase: 'src/platform/database.ts',
  ScoutStorage: 'src/platform/storage.ts',
  ScoutLibrary: 'src/data/library.ts',
  ScoutVault: 'src/data/vault.ts',
  ScoutWriter: 'src/data/pinned-write.ts',
  ScoutPapers: 'src/data/formats/papers.ts',
  ScoutNotes: 'src/data/formats/notes.ts',
};

type ScoutBuild = { identity: 'preview' | 'production'; dir: string; bootstrap?: string };

export async function buildScout(identity: ScoutBuild['identity']): Promise<ScoutBuild> {
  const dir = await mkdtemp('.tmp/scout-' + identity + '-');
  const previous = process.env.SCOUT_BUILD_IDENTITY;
  process.env.SCOUT_BUILD_IDENTITY = identity;
  try {
    await build({
      logLevel: 'error',
      build: {
        outDir: dir, manifest: true,
        rolldownOptions: { input: Object.values(modules).map(p => resolve(p)), preserveEntrySignatures: 'strict' },
      },
    });
    const manifest: unknown = JSON.parse(await readFile(resolve(dir, '.vite/manifest.json'), 'utf8'));
    if (!isRecord(manifest)) throw new Error('Missing build manifest');
    const imports = Object.entries(modules).map(([name, input]) => {
      const entry = manifest[input];
      if (!isRecord(entry) || typeof entry.file !== 'string') throw new Error('Missing built module ' + input);
      return `import * as ${name} from './${entry.file}';`;
    });
    return { identity, dir, bootstrap: imports.join('\n') + '\nObject.assign(globalThis, { ' + Object.keys(modules).join(', ') + ' });' };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  } finally {
    if (previous === undefined) delete process.env.SCOUT_BUILD_IDENTITY;
    else process.env.SCOUT_BUILD_IDENTITY = previous;
  }
}

type GitRequest = { client: Page | null; path: string; method: string; ref: string | null; body: unknown; status: number };

type Fault = (request: Omit<GitRequest, 'status'>, apply: () => Promise<Response>) => Promise<Response>;

export async function scoutServer(
  context: BrowserContext, files: Record<string, string | Uint8Array>, { sharedHistory = false }: { sharedHistory?: boolean } = {},
) {
  const classicRoot = process.env.CLASSIC_ROOT;
  const papaPath = process.env.CLASSIC_PAPA;
  if (!classicRoot) throw new Error('Set CLASSIC_ROOT to the frozen r49 Classic checkout');
  if (!papaPath) throw new Error('Set CLASSIC_PAPA to the frozen PapaParse 5.4.1 file');
  const papa = await readFile(papaPath);
  if (sha256(papa) !== 'b8e870c5d2b29772f10c9fa9a693c8b896aac8540ed6701e3cc6304c683febdb') {
    throw new Error('CLASSIC_PAPA does not match the frozen PapaParse digest');
  }
  const gitOptions = { cwd: classicRoot, env: { ...process.env, GIT_ALLOW_PROTOCOL: '' }, maxBuffer: 4 * 1024 * 1024 };
  const pinned = spawnSync('git', ['cat-file', '-e', `${baseline.pages_commit}^{commit}`], gitOptions).status === 0;
  // The local Classic source checkout can have the r49 files without the Pages commit.
  const classicFile = (name: string) => pinned
    ? execFileSync('git', ['show', `${baseline.pages_commit}:${name}`], gitOptions)
    : readFile(resolve(classicRoot, name));
  const index = await classicFile('index.html');
  if (sha256(index) !== baseline.index_sha256) {
    throw new Error(`CLASSIC_ROOT/index.html does not match the frozen r49 baseline (${baseline.pages_commit})`);
  }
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
    [classicPath + 'index.html', { body: index, type: 'text/html' }],
    ...await Promise.all(Object.entries({
      'scholar_config.js': 'text/javascript', 'sw.js': 'text/javascript', 'manifest.webmanifest': 'application/manifest+json',
      'icon.svg': 'image/svg+xml', 'apple-touch-icon.png': 'image/png', 'icon-192.png': 'image/png', 'icon-512.png': 'image/png',
      'mycopy.js': 'text/javascript', 'mycopy-pdf.js': 'text/javascript', 'brief_recipe.json': 'application/json',
    }).map(async ([name, type]) =>
      [classicPath + name, { body: await classicFile(name), type }] as const)),
    ...Object.entries({
      'instance.json': { schema: 2, data_repo: 'synthetic/private-papers', branch: 'main',
        site: 'https://synthetic.example/scholar-dashboard/', public_read: false, auth: 'pat',
        share_pages: false, bridge_origins: ['https://synthetic.example'] },
      'scholar.config.json': { schema: 1, owner: { name: 'Synthetic Owner', homepage: 'https://synthetic.example/' },
        focus: 'Paper models.', group_aliases: {}, venues: [] },
    }).map(([name, config]) => [classicPath + name, { body: Buffer.from(JSON.stringify(config)), type: 'application/json' }] as const),
  ]);
  assets.set('/__test__/', { body: Buffer.from('<title>Scout fixtures</title>'), type: 'text/html' });
  assets.set('/__test__/papa.js', { body: papa, type: 'text/javascript' });
  assets.set('/__test__/paper.pdf', { body: await readFile('tests/spike/fixture.pdf'), type: 'application/pdf' });
  const seed = Object.fromEntries(Object.entries(files).filter(([, value]) => typeof value === 'string'));
  const builds = new Map<string, ScoutBuild>([[nextPath, { identity: 'preview', dir: '.tmp/w45-preview' }]]);
  const relayClients: Page[] = [];
  let fault: Fault | undefined;
  let offline = false;
  const api = (path: string) => fixtureApi + path;
  const http = createServer();
  http.on('request', (req, res) => {
    void (async () => {
      if (offline) { res.destroy(); return; }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const { pathname: path } = url;
      if (path.startsWith(gitRelay)) {
        const target = 'https://api.github.com/repos/' + path.slice(gitRelay.length) + url.search;
        if (![fixtureApi, nextFixtureApi].some(api => target === api || target.startsWith(api + '/'))) {
          res.writeHead(404).end();
          return;
        }
        const method = req.method ?? 'GET';
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          if (!Buffer.isBuffer(chunk)) throw new Error('Invalid fixture request chunk');
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        const client = req.headers['x-scout-fixture-page'];
        const response = await server.request(new Request(target, {
          method, headers: req.headers.accept ? { accept: req.headers.accept } : {},
          ...(body.length && { body: new Uint8Array(body) }),
        }), typeof client === 'string' ? relayClients[Number(client)] : null).catch(() => null);
        if (!response) { res.destroy(); return; }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      if (req.method !== 'GET') return res.writeHead(404).end();
      for (const [name, digest] of Object.entries(pdfAssets)) {
        if (path !== '/__test__/pdfjs/' + name) continue;
        const body = await readFile(resolve(classicRoot, 'tests/fixtures/vendor/pdfjs-dist-4.10.38/package/build', name));
        if (sha256(body) !== digest) throw new Error('Classic PDF.js digest mismatch for ' + name);
        return res.writeHead(200, { 'content-type': 'text/javascript' }).end(body);
      }
      res.setHeader('cache-control', 'no-cache');
      const base = [classicPath, nextPath].find(base => path.startsWith(base));
      const selected = base ? builds.get(base) : undefined;
      if (base && selected) {
        const name = decodeURIComponent(path.slice(base.length)).replace(/(^|\/)$/, '$1index.html');
        if (name === 'test-modules.js' && selected.bootstrap !== undefined) {
          return res.writeHead(200, { 'content-type': 'text/javascript' }).end(selected.bootstrap);
        }
        if (name === 'fixtures/library.json') {
          if (sharedHistory) res.setHeader('x-scout-fixture-git', '1');
          if (Object.keys(seed).length) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(seed));
        }
        const dir = await realpath(selected.dir);
        const extension = extname(name);
        const body = await readBuildFile(dir, name);
        if (body) {
          return res.writeHead(200, { 'content-type': contentTypes.get(extension) ?? 'application/octet-stream' }).end(body);
        }
        if (!name.startsWith('assets/') && !name.startsWith('fixtures/') && (!extension || extension === '.html')) {
          const fallback = await readBuildFile(dir, '404.html');
          if (fallback) return res.writeHead(404, { 'content-type': 'text/html' }).end(fallback);
        }
        return res.writeHead(404).end();
      }
      const asset = assets.get(path);
      return asset ? res.writeHead(200, { 'content-type': asset.type }).end(asset.body) : res.writeHead(404).end();
    })().catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(404).end();
    });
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
    setOffline(value: boolean) {
      offline = value;
    },
    serveBuild(build: ScoutBuild | 'classic') {
      if (build === 'classic') builds.delete(classicPath);
      else builds.set(build.identity === 'production' ? classicPath : nextPath, build);
    },
    inject(hook: Fault) {
      fault = hook;
    },
    async request(request: Request, client: Page | null = null): Promise<Response> {
      const url = new URL(request.url);
      const body: unknown = request.body ? await request.clone().json() : null;
      const entry = { client, path: decodeURIComponent(url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')),
        method: request.method, ref: url.searchParams.get('ref'), body };
      try {
        const response = await (client && fault ? fault(entry, () => git(request)) : git(request));
        requests.push({ ...entry, status: response.status });
        return response;
      } catch (error) {
        requests.push({ ...entry, status: 0 });
        throw error;
      }
    },
    async head() {
      const ref: unknown = await (await server.request(new Request(api('/git/ref/heads/main')))).json();
      if (!isRecord(ref) || !isRecord(ref.object) || typeof ref.object.sha !== 'string') throw new Error('Missing fixture branch');
      return ref.object.sha;
    },
    async advance(changes: Record<string, string | null>) {
      const parent = await server.head();
      const commit: unknown = await (await server.request(new Request(api('/git/commits/' + parent)))).json();
      if (!isRecord(commit) || !isRecord(commit.tree)) throw new Error('Missing fixture base tree');
      const tree = Object.entries(changes).map(([path, content]) => ({
        path, type: 'blob', mode: '100644', ...(content === null ? { sha: null } : { content }),
      }));
      let response = await server.request(new Request(api('/git/trees'), {
        method: 'POST', body: JSON.stringify({ base_tree: commit.tree.sha, tree }),
      }));
      const treeResult: unknown = await response.json();
      if (!response.ok || !isRecord(treeResult)) throw new Error('Worker tree rejected');
      response = await server.request(new Request(api('/git/commits'), {
        method: 'POST', body: JSON.stringify({ tree: treeResult.sha, parents: [parent], message: 'Fixture worker update' }),
      }));
      const result: unknown = await response.json();
      if (!response.ok || !isRecord(result) || typeof result.sha !== 'string') throw new Error('Worker commit rejected');
      response = await server.request(new Request(api('/git/refs/heads/main'), {
        method: 'PATCH', body: JSON.stringify({ sha: result.sha, force: false }),
      }));
      if (!response.ok) throw new Error('Worker ref update rejected');
      return result.sha;
    },
    async files(head: string) {
      const files: Record<string, string> = {};
      async function visit(path: string) {
        const response = await server.request(new Request(api('/contents/' + path + '?ref=' + head)));
        const entries: unknown = await response.json();
        if (!response.ok || !Array.isArray(entries)) throw new Error('Missing fixture directory ' + path);
        for (const entry of entries as unknown[]) {
          if (!isRecord(entry) || typeof entry.path !== 'string' || typeof entry.sha !== 'string' && entry.type !== 'dir') {
            throw new Error('Invalid fixture tree entry');
          }
          if (entry.type === 'dir') await visit(entry.path);
          else if (typeof entry.sha === 'string') {
            const blob = await server.request(new Request(api('/git/blobs/' + entry.sha), {
              headers: { accept: 'application/vnd.github.raw+json' },
            }));
            if (!blob.ok) throw new Error('Missing fixture blob');
            files[entry.path] = await blob.text();
          }
        }
      }
      await visit('');
      return files;
    },
    expectEncryptedWrites(paths: readonly (string | RegExp)[], ...secrets: string[]) {
      return checkFixtureWrites(requests, paths, secrets, async sha => {
        const blob = await git(api('/git/blobs/' + sha), { headers: { Accept: 'application/vnd.github.raw+json' } });
        if (!blob.ok) throw new Error('Missing fixture blob ' + sha);
        return blob.text();
      });
    },
    async close() {
      await new Promise<void>((resolve, reject) => {
        http.close((error) => { if (error) reject(error); else resolve(); });
        http.closeAllConnections();
      });
    },
  };

  await context.route(url => url.origin === origin && url.pathname.startsWith(gitRelay), async route => {
    const request = route.request();
    if (request.serviceWorker()) return route.abort();
    const page = request.frame().page();
    let index = relayClients.indexOf(page);
    if (index === -1) index = relayClients.push(page) - 1;
    // The HTTP handler needs the originating page to run its fault hook.
    return route.continue({ headers: { ...await request.allHeaders(), 'x-scout-fixture-page': String(index) } });
  });
  await context.route(url => url.origin !== origin, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, PATCH, PUT, OPTIONS' };
    if (offline) return route.abort('internetdisconnected');
    if (url.href === papaURL) return route.fulfill({ body: papa, contentType: 'text/javascript', headers: cors });
    if ([fixtureApi, nextFixtureApi].some(api => url.href === api || url.href.startsWith(api + '/'))) {
      const method = request.method();
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = request.postDataBuffer();
      if (request.serviceWorker()) return route.abort();
      const response = await server.request(new Request(url, {
        method, headers: request.headers(), ...(body ? { body: new Uint8Array(body) } : {}),
      }), request.frame().page()).catch(() => null);
      if (!response) return route.abort('internetdisconnected');
      return route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()),
        headers: { ...Object.fromEntries(response.headers), ...cors } });
    }
    return route.abort();
  });
  return server;
}
