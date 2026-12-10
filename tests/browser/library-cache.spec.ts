import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'vite';
import { fixtureApi, scoutServer } from './scout-server';

const target = 'synthetic/private-papers@main';
const paper = 'papers_database.csv';
const ledgerPath = 'daily_handled.json';
const currentPath = 'daily/current.json';
const ledger = '{"schema":1, "operations":{}, "undone":[]}\n';
const csv = 'id,title,authors,relevance_tier,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n';
const original = csv + 'example-moon,Folding a moon,Mira Example,probably,,,,,,\n';
const changed = original.replace('Folding a moon', 'Folding a star');
const info = (text: string) => ({
  sha: createHash('sha1').update(`blob ${String(Buffer.byteLength(text))}\0`).update(text).digest('hex'),
  size: Buffer.byteLength(text),
});

declare const CacheModule: typeof import('../../src/data/library-cache');
declare const Daily: typeof import('../../src/data/daily-view');
declare const GitHub: typeof import('../../src/data/github');
declare const Database: typeof import('../../src/platform/database');
declare const fixtureSession: AbortController;
declare const fixtureCache: NonNullable<Awaited<ReturnType<typeof CacheModule.captureLibraryCache>>>;
declare const heldCache: IDBDatabase;
declare const Private: { state: string };
declare const Offline: { manifest: { at: number } | null };
declare function libCacheManifestGet(): Promise<{ at: number } | null>;
declare function offlineReadLibrary(): Promise<({ text?: string; unread?: boolean } | null)[]>;
declare function resumeCacheOpen(): void;
declare function cacheConnectionOpened(): Promise<undefined>;
declare function cacheDeletionStarted(): Promise<undefined>;

const assets = new Map<string, string>();
const bindingsModule = `
  import * as CacheModule from './cache.js';
  import * as Database from './database.js';
  import * as Daily from './daily.js';
  import * as GitHub from './github.js';
  Object.assign(globalThis, { CacheModule, Database, Daily, GitHub });
`;

test.beforeAll(async () => {
  for (const identity of ['production', 'preview']) {
    const output = await build({
      configFile: false,
      logLevel: 'error',
      define: { 'import.meta.env.SCOUT_BUILD_IDENTITY': JSON.stringify(identity) },
      build: {
        write: false,
        lib: {
          entry: {
            cache: 'src/data/library-cache.ts', database: 'src/platform/database.ts',
            daily: 'src/data/daily-view.ts', github: 'src/data/github.ts',
          },
          formats: ['es'],
          fileName: (_format, entry) => entry + '.js',
        },
      },
    });
    for (const bundle of [output].flat()) {
      if (!('output' in bundle)) throw new Error('Expected built cache modules');
      for (const chunk of bundle.output) {
        if (chunk.type === 'chunk') assets.set(`/scout-next/cache-test/${identity}/${chunk.fileName}`, chunk.code);
      }
    }
  }
});

async function loadCache(page: Page, origin: string, identity = 'production', servedPath?: string) {
  const path = `/scout-next/cache-test/${identity}/`;
  if (!servedPath) {
    await page.route(origin + path + '**', (route) => {
      const request = new URL(route.request().url()).pathname;
      const code = assets.get(request);
      if (code !== undefined) return route.fulfill({ contentType: 'text/javascript', body: code });
      if (request !== path) return route.abort();
      return route.fulfill({ contentType: 'text/html', body: `<script type="module">${bindingsModule}</script>` });
    });
  }
  await page.goto(origin + (servedPath ? '/scout-next/' : path));
  if (servedPath) await page.addScriptTag({ type: 'module', url: origin + servedPath + 'bindings.js' });
  await page.evaluate(async (target) => {
    const fixtureSession = new AbortController();
    const cache = await CacheModule.captureLibraryCache(target, 'main', {
      signal: fixtureSession.signal, authorization: () => 'verified',
    });
    if (!cache) throw new Error('Fixture cache could not capture the fences');
    Object.assign(globalThis, { fixtureCache: cache, fixtureSession });
  }, target);
}

test.use({ serviceWorkers: 'block' });

test('Classic and production share an encrypted snapshot and its original expiry', async ({ context, page }) => {
  const people = 'unavailable fixture';
  const server = await scoutServer(context, { [paper]: original, 'people_database.csv': people });
  try {
    const classic = await context.newPage();
    await classic.addInitScript((value) => {
      localStorage.setItem('scholar_target_v1', value);
      localStorage.setItem('gh_pat', 'synthetic-test-token');
      localStorage.setItem('scholar_library_cache_erasure', '0123456789abcdef');
    }, target);
    await classic.route(fixtureApi + '/git/blobs/' + info(people).sha, (route) => route.abort());
    await classic.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => classic.evaluate(async () => (await libCacheManifestGet())?.at)).toEqual(expect.any(Number));
    const timestamp = await classic.evaluate(async () => (await libCacheManifestGet())?.at);
    await classic.close();

    await loadCache(page, server.origin);
    const result = await page.evaluate(async ({ paper, old, fresh, original, changed }) => {
      const snapshot = await fixtureCache.readSnapshot();
      const bytes = new TextEncoder().encode(changed);
      return {
        snapshot,
        regular: new TextDecoder().decode((await fixtureCache.getFile(paper, old)) ?? undefined),
        stored: await fixtureCache.putFile(paper, fresh.sha, bytes),
        acknowledged: await fixtureCache.acknowledgeFile(paper, fresh.sha, bytes, { before: old.sha, base: old.sha }),
        stale: await fixtureCache.acknowledgeFile(paper, old.sha, new TextEncoder().encode(original), { before: old.sha, base: old.sha }),
      };
    }, { paper, old: info(original), fresh: info(changed), original, changed });
    expect(result.snapshot?.at).toBe(timestamp);
    expect(Object.keys(result.snapshot?.files ?? {}).sort()).toEqual([
      'groups_database.csv', 'interests_database.csv', 'papers_database.csv', 'papers_state.csv',
      'people_database.csv', 'reading_lists.json',
    ]);
    expect(result.snapshot?.files['people_database.csv']).toBe('unread');
    expect(result.snapshot?.files['reading_lists.json']).toBeNull();
    expect(result.regular).toBe(original);
    expect(result.stored).toBe(true);
    expect(result.acknowledged).toBe(true);
    expect(result.stale).toBe(false);

    const offline = await context.newPage();
    await offline.route(fixtureApi + '**', (route) => route.abort('internetdisconnected'));
    await offline.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => offline.evaluate(() => [Private.state, Offline.manifest?.at])).toEqual(['offline', timestamp]);
    const recovered = await offline.evaluate(async () => ({
      library: await offlineReadLibrary(), at: (await libCacheManifestGet())?.at,
    }));
    expect(recovered.library[0]?.text).toBe(changed);
    expect(recovered.library[4]).toEqual({ unread: true });
    expect(recovered.library[5]).toBeNull();
    expect(recovered.at).toBe(timestamp);
  } finally {
    await context.close();
    await server.close();
  }
});

test.describe('Daily with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('daily-read caches verified ledger bytes only in the encrypted regular record', async ({ context, page }) => {
    const bare = {
      blocked: [], day: '2001-02-03', generated_at: '2001-02-03T00:00:00Z',
      handled_sha256: '0'.repeat(64), library_commit: '1'.repeat(40), schema: 1, sections: [],
    };
    const manifest = {
      ...bare, generation: createHash('sha256').update(JSON.stringify(bare)).digest('hex'),
    };
    const current = JSON.stringify(manifest);
    const dir = await mkdtemp('.tmp/w45-preview/cache-test-');
    const server = await scoutServer(context, { [ledgerPath]: ledger, [currentPath]: current });
    try {
      // WebKit can send requests from controlled pages straight to the server.
      await Promise.all([writeFile(dir + '/bindings.js', bindingsModule),
        ...Array.from(assets).filter(([path]) => path.startsWith('/scout-next/cache-test/preview/'))
          .map(([path, code]) => writeFile(dir + '/' + basename(path), code))]);
      await page.goto(server.origin + '/scout-next/');
      await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      await loadCache(page, server.origin, 'preview', '/scout-next/' + basename(dir) + '/');
      const result = await page.evaluate(async ({ currentPath, ledgerPath, ledgerInfo, currentInfo, current }) => {
        const signal = fixtureSession.signal;
        const reader = GitHub.githubReader(async (url, init) => {
          const { pathname, search } = new URL(url);
          const response = await fetch('/__test__/git' + pathname + search, { ...init, cache: 'no-store' });
          return new Response(response.body, { status: response.status, headers: response.headers });
        }, 'synthetic/private-papers', 'main', signal);
        const head = await reader.head();
        let cacheWrite: Promise<boolean> | undefined;
        const cache = {
          getFile: fixtureCache.getFile.bind(fixtureCache),
          putFile(...args: Parameters<typeof fixtureCache.putFile>) {
            cacheWrite = fixtureCache.putFile(...args);
            return cacheWrite;
          },
        };
        const bundle = await Daily.readDailyAt({ ...reader, signal, cache },
          { head, papers: [], interests: [], people: [], lists: {} });
        if (!await cacheWrite) throw new Error('Daily ledger was not cached');
        const badWrite = await fixtureCache.putFile(ledgerPath, ledgerInfo.sha, new TextEncoder().encode('{}'));
        const manifestWrite = await fixtureCache.putFile(currentPath, currentInfo.sha, new TextEncoder().encode(current));
        const db = await Database.openDatabase('scholar_library_cache');
        try {
          const records = await Database.databaseTransaction(db, ['entries'], 'readonly',
            (tx) => tx.objectStore('entries').getAllKeys());
          const record: unknown = await Database.databaseTransaction(db, ['entries'], 'readonly',
            (tx) => tx.objectStore('entries').get('file:' + ledgerPath));
          const cacheUrls = (await Promise.all((await caches.keys()).map(async name => (await caches.open(name)).keys()))).flat();
          return {
            bundle, records, badWrite, manifestWrite,
            bytes: new TextDecoder().decode((await fixtureCache.getFile(ledgerPath, ledgerInfo)) ?? undefined),
            ciphertext: record && typeof record === 'object' && 'ct' in record && record.ct instanceof ArrayBuffer
              ? record.ct.byteLength : null,
            worker: navigator.serviceWorker.controller?.scriptURL,
            cachedDaily: cacheUrls.filter(request => [currentPath, ledgerPath, currentInfo.sha, ledgerInfo.sha]
              .some(value => request.url.includes(value))).map(request => request.url),
          };
        } finally {
          db.close();
        }
      }, { currentPath, ledgerPath, ledgerInfo: info(ledger), currentInfo: info(current), current });
      expect(result.bundle).toEqual({ current: manifest, ledger: { schema: 1, operations: {}, undone: [] } });
      expect(result.records).toEqual(['file:' + ledgerPath, 'key']);
      expect(result.ciphertext).toBe(info(ledger).size + 16);
      expect(result.bytes).toBe(ledger);
      expect(result.badWrite).toBe(false);
      expect(result.manifestWrite).toBe(false);
      expect(result.worker).toBe(server.origin + '/scout-next/sw.js');
      expect(result.cachedDaily).toEqual([]);
    } finally {
      await context.close();
      await server.close();
      await rm(dir, { recursive: true });
    }
  });
});

test('files reject mismatched identity, blob metadata and authenticated data', async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('Missing local test origin');
  await loadCache(page, new URL(baseURL).origin);
  const result = await page.evaluate(async ({ paper, target, original, expected }) => {
    if (!await fixtureCache.putFile(paper, expected.sha, new TextEncoder().encode(original))) {
      throw new Error('Fixture file was not stored');
    }
    const otherTarget = await CacheModule.captureLibraryCache('synthetic/other@main', 'main', {
      signal: new AbortController().signal, authorization: () => 'verified',
    });
    const otherBranch = await CacheModule.captureLibraryCache(target, 'different', {
      signal: new AbortController().signal, authorization: () => 'verified',
    });
    const rejected = [
      await otherTarget?.getFile(paper, expected),
      await otherBranch?.getFile(paper, expected),
      await fixtureCache.getFile(paper, { ...expected, sha: '0'.repeat(40) }),
      await fixtureCache.getFile(paper, { ...expected, size: expected.size + 1 }),
    ];
    const moved = 'interests_database.csv';
    const db = await Database.openDatabase('scholar_library_cache');
    try {
      await Database.databaseTransaction(db, ['entries'], 'readwrite', (tx) => {
        const store = tx.objectStore('entries');
        const get = store.get('file:' + paper);
        get.onsuccess = () => {
          const record: unknown = get.result;
          if (!record || typeof record !== 'object') { tx.abort(); return; }
          store.put({ ...record, path: moved }, 'file:' + moved);
        };
        return undefined;
      });
    } finally {
      db.close();
    }
    return [...rejected, await fixtureCache.getFile(moved, expected)];
  }, { paper, target, original, expected: info(original) });
  expect(result).toEqual([null, null, null, null, null]);
});

test('complete snapshots compare revisions and expire after 14 days', async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('Missing local test origin');
  await loadCache(page, new URL(baseURL).origin);
  const result = await page.evaluate(async ({ paper, original, expected }) => {
    const file = { sha: expected.sha, bytes: new TextEncoder().encode(original) };
    const files = {
      [paper]: file, 'interests_database.csv': file, 'groups_database.csv': file,
      'papers_state.csv': null, 'people_database.csv': 'unread', 'reading_lists.json': null,
    } as const;
    const before = await fixtureCache.revision();
    if (!before) throw new Error('Could not read the revision');
    const wrote = await fixtureCache.writeSnapshot(files, before.revision);
    const stale = await fixtureCache.writeSnapshot(files, before.revision);
    const snapshot = await fixtureCache.readSnapshot();
    if (!snapshot) throw new Error('Could not read the published snapshot');
    const saved = snapshot.files[paper];
    const now = Date.now;
    Date.now = () => snapshot.at + 14 * 86400000;
    try {
      return [wrote, stale, typeof saved === 'object' && saved?.sha, await fixtureCache.readSnapshot()];
    } finally {
      Date.now = now;
    }
  }, { paper, original, expected: info(original) });
  expect(result).toEqual([true, false, info(original).sha, null]);
});

test('lock revokes pending cache reads and Daily ledger writes and keeps the encrypted copy', async ({ page, baseURL }) => {
  if (!baseURL) throw new Error('Missing local test origin');
  await loadCache(page, new URL(baseURL).origin, 'preview');
  const result = await page.evaluate(async ({ target, paper, original, expected, ledgerPath, ledger, ledgerInfo }) => {
    const stored = await fixtureCache.putFile(paper, expected.sha, new TextEncoder().encode(original));
    const pending = fixtureCache.getFile(paper, expected);
    const write = fixtureCache.putFile(ledgerPath, ledgerInfo.sha, new TextEncoder().encode(ledger));
    await Database.lockStorage(fixtureSession);
    const fresh = await CacheModule.captureLibraryCache(target, 'main', {
      signal: new AbortController().signal, authorization: () => 'verified',
    });
    return {
      stored, late: await pending, locked: await fixtureCache.getFile(paper, expected), wrote: await write,
      lateLedger: await fresh?.getFile(ledgerPath, ledgerInfo),
      reopened: new TextDecoder().decode((await fresh?.getFile(paper, expected)) ?? undefined),
    };
  }, { target, paper, original, expected: info(original), ledgerPath, ledger, ledgerInfo: info(ledger) });
  expect(result).toEqual({ stored: true, late: null, locked: null, reopened: original, wrote: false, lateLedger: null });
});

test('sign-out fences out a write that started in an older tab', async ({ context, page, baseURL }) => {
  if (!baseURL) throw new Error('Missing local test origin');
  const origin = new URL(baseURL).origin;
  const eraser = await context.newPage();
  await loadCache(page, origin, 'preview');
  await loadCache(eraser, origin, 'preview');
  const oldOpen = Promise.withResolvers<undefined>();
  const beforeDelete = Promise.withResolvers<undefined>();
  await page.exposeFunction('cacheConnectionOpened', () => { oldOpen.resolve(undefined); });
  await eraser.exposeFunction('cacheDeletionStarted', () => { beforeDelete.resolve(undefined); });
  const write = page.evaluate(({ ledgerPath, ledger, sha }) => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      const request = open(name, version);
      if (name === 'sx-preview-scholar_library_cache') {
        request.addEventListener('success', (event) => {
          event.stopImmediatePropagation();
          Object.assign(globalThis, { resumeCacheOpen: () => { request.onsuccess?.call(request, event); } });
          void cacheConnectionOpened();
        }, { once: true });
      }
      return request;
    };
    return fixtureCache.putFile(ledgerPath, sha, new TextEncoder().encode(ledger));
  }, { ledgerPath, ledger, sha: info(ledger).sha });
  await Promise.race([oldOpen.promise, write.then(() => { throw new Error('The write never opened its connection'); })]);
  const erase = eraser.evaluate(async () => {
    const heldCache = await Database.openDatabase('scholar_library_cache');
    Object.assign(globalThis, { heldCache });
    heldCache.onversionchange = () => { void cacheDeletionStarted(); };
    await Database.signOutStorage(fixtureSession);
  });
  await Promise.race([beforeDelete.promise, erase.then(() => { throw new Error('Erasure never reached deletion'); })]);
  await page.evaluate(() => { resumeCacheOpen(); });
  expect(await write).toBe(false);
  const count = await eraser.evaluate(async () => {
    try {
      return await Database.databaseTransaction(heldCache, ['entries'], 'readonly', (tx) => tx.objectStore('entries').count());
    } finally {
      heldCache.close();
    }
  });
  expect(count).toBe(0);
  await erase;
  const names = await page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));
  expect(names).toContain('sx-preview-scholar_library_cache_fence');
  expect(names).not.toContain('sx-preview-scholar_library_cache');
});
