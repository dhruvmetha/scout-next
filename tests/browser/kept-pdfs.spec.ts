import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { test } from './store-fixtures';
import { buildFixtureModules } from './scout-server';

type Inputs = import('../../src/data/kept-pdfs').KeptInputs;
type Paper = import('../../src/data/kept-pdfs').KeptPaper;
declare const K: typeof import('../../src/data/kept-pdfs');
declare const DB: typeof import('../../src/platform/database');
declare const Storage: typeof import('../../src/platform/storage');
declare const Vault: typeof import('../../src/data/vault');
declare const Library: typeof import('../../src/data/library');
declare const Git: typeof import('../../src/data/fixture-git');
declare const Notes: typeof import('../../src/data/formats/notes');
declare const session: ReturnType<typeof Library.openFixtureLibrary>;
declare const inputs: Inputs;
declare const papers: Map<string, Paper>;
declare const progress: Set<string>;
declare const state: { online: boolean; readingKnown: boolean; readerLoading: boolean };
declare const paper: Paper;
declare const record: (name: string, key: string) => Promise<unknown>;
declare const enableNotes: (outcome?: 'timeout' | 'refused' | 'invalid' | 'remote', indexed?: boolean) => Promise<void>;
declare const invalidations: number[];
declare const noteReads: string[];
declare const undoRemoval: () => Promise<boolean>;
declare const releaseWarm: () => void;
declare const transport: { send: ReturnType<typeof Git.fixtureGit>; beforeRead?: () => Promise<unknown> };

const src = 'https://pdfs.test/moons.pdf';
const pdf = await readFile(new URL('../spike/fixture.pdf', import.meta.url));
const modules = {
  K: 'src/data/kept-pdfs.ts', DB: 'src/platform/database.ts', Library: 'src/data/library.ts',
  Vault: 'src/data/vault.ts', Storage: 'src/platform/storage.ts', Notes: 'src/data/formats/notes.ts', Git: 'src/data/fixture-git.ts',
};
let assets: Map<string, string>;

test.beforeAll(async () => {
  assets = await buildFixtureModules(modules);
});

test.beforeEach(async ({ context }) => {
  await context.route('**/kept-fixture/**', (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    if (!file) return route.fulfill({ contentType: 'text/html', body: '<title>Kept PDF fixture</title>' });
    const code = assets.get(file);
    return code === undefined ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: code });
  });
});

async function open(page: Page, source = src, starred = false) {
  await page.goto('/kept-fixture/');
  await page.evaluate(async ({ src, starred, names }) => {
    for (const name of names) {
      const module: unknown = await import('/kept-fixture/' + name + '.js');
      Object.assign(globalThis, { [name]: module });
    }
    const paper: Paper = { id: 'moons', src, starred };
    const papers = new Map([[paper.id, paper]]);
    const progress = new Set<string>();
    const state = { online: true, readingKnown: true, readerLoading: false };
    const invalidations: number[] = [];
    const noteReads: string[] = [];
    let noteFailure: 'timeout' | 'refused' | undefined;
    const transport: { send: ReturnType<typeof Git.fixtureGit>; beforeRead?: () => Promise<unknown> } = {
      send: Git.fixtureGit({}),
    };
    const session = Library.openFixtureLibrary(async (url, init) => {
      const path = /\/contents\/annotations\/(.*)\.json$/.exec(new URL(url).pathname)?.[1];
      if (path) {
        noteReads.push(path);
        await transport.beforeRead?.();
        if (noteFailure === 'timeout') throw new Error('Fixture timeout');
        if (noteFailure === 'refused') return new Response(null, { status: 401 });
      }
      return transport.send(url, init);
    });
    const inputs: Inputs = {
      current: () => ({ papers, lists: {}, inProgress: progress, ...state }),
      fetchPdf: (src, init) => fetch(src, init),
    };
    K.watchKeptPdfs(session, () => { invalidations.push(invalidations.length); });
    Object.assign(globalThis, {
      session, inputs, state, paper, papers, progress, invalidations, noteReads, transport,
      async record(name: string, key: string) {
        const db = await DB.openDatabase(name === 'files' ? 'scholar_notes' : 'scholar_kept');
        try {
          return await DB.databaseTransaction(db, [name], 'readonly', tx => tx.objectStore(name).get(key));
        } finally {
          db.close();
        }
      },
      async enableNotes(outcome?: 'timeout' | 'refused' | 'invalid' | 'remote', indexed = false) {
        const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
        const generation = new AbortController();
        const vault = { key, meta: { salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }, generation };
        const events = Storage.openStorageChannel('fixture-vault');
        events.onmessage = () => { generation.abort(); events.close(); };
        noteFailure = outcome === 'timeout' || outcome === 'refused' ? outcome : undefined;
        const indexedPapers: import('../../src/data/formats/notes').NotesIndex['papers'] = {};
        if (outcome === 'remote' || outcome === 'invalid') {
          const env = await Vault.encryptJson(key, {
            v: 1, id: paper.id, entries: [{ id: 'replacement', text: 'Invented replacement note' }], annos: [], deleted: {},
          });
          transport.send = Git.fixtureGit({
            'annotations/moons.json': JSON.stringify(outcome === 'invalid' ? { ...env, ct: 'not base64' } : env),
          });
          if (indexed) indexedPapers[paper.id] = { updated: env.updated };
        }
        inputs.notes = { current: () => ({ vault, index: { v: 1, papers: indexedPapers } }) };
      },
    });
  }, { src: source, starred, names: Object.keys(modules) });
}

test('keeps liked papers, To read, personal lists and In progress', async ({ page, context }) => {
  const requests: string[] = [];
  await context.route('https://pdfs.test/**', async route => {
    expect((await route.request().allHeaders()).authorization).toBeUndefined();
    requests.push(new URL(route.request().url()).pathname);
    await route.fulfill({ body: pdf, contentType: 'application/pdf' });
  });
  await open(page, src, true);
  const copies = await page.evaluate(async () => {
    const lists = new Map([['to-read', 'To read'], ['personal-list', 'Moons project'], ['machine-lane', 'Starting set']]);
    for (const id of ['to-read', 'personal-list', 'reading', 'hidden', 'passed', 'up-0123456789ab', 'no-source', 'machine-lane']) {
      const src = id === 'no-source' ? null : 'https://pdfs.test/' + id + '.pdf';
      const list = lists.get(id);
      papers.set(id, { id, src, starred: !list && id !== 'reading', ...(list && { lists: [list] }),
        hidden: id === 'hidden', passed: id === 'passed' });
    }
    progress.add('reading');
    await K.reconcileKept(session, inputs);
    const copies: string[] = [];
    for (const [id, candidate] of papers) {
      if ((await K.keptPdfState(session, inputs, candidate)).blob) copies.push(id);
    }
    return copies;
  });
  expect(copies).toEqual(['moons', 'to-read', 'personal-list', 'reading']);
  expect(requests).toEqual(['/reading.pdf', '/moons.pdf', '/to-read.pdf', '/personal-list.pdf']);
});

test('offers manual removal outside the automatic set and keeps the copy on leaving it', async ({ page, context }) => {
  await context.route(src, route => route.fulfill({ body: pdf, contentType: 'application/pdf' }));
  await open(page);
  expect(await page.evaluate(async () => {
    const before = (await K.keptPdfState(session, inputs, paper)).action;
    await K.keepPdf(session, inputs, paper);
    await K.reconcileKept(session, inputs);
    const retained = (await K.keptPdfState(session, inputs, paper)).action;
    papers.set(paper.id, { ...paper, starred: true });
    const automatic = (await K.keptPdfState(session, inputs, paper)).action;
    papers.set(paper.id, paper);
    await K.reconcileKept(session, inputs);
    const removed = await K.removeKeptPdf(session, inputs, paper);
    await K.reconcileKept(session, inputs);
    const absent = await record('pdfs', paper.id);
    await removed?.undo();
    return [before, retained, automatic, absent ?? null, (await K.keptPdfState(session, inputs, paper)).blob?.size];
  })).toEqual(['Keep on this device', 'Remove from this device', null, null, pdf.length]);
});

test('leaves an older original available offline and prunes only when reading eligibility is known online', async ({ page, context }) => {
  await context.route(src, route => route.fulfill({ body: pdf, contentType: 'application/pdf' }));
  await open(page, src, true);
  expect(await page.evaluate(async () => {
    await K.reconcileKept(session, inputs);
    const moved = { ...paper, src: 'https://pdfs.test/moved.pdf', starred: false };
    papers.set(paper.id, moved);
    const online = (await K.keptPdfState(session, inputs, moved)).blob !== null;
    state.online = false;
    await K.reconcileKept(session, inputs);
    const offline = (await K.keptPdfState(session, inputs, moved)).blob?.size;
    state.online = true;
    state.readingKnown = false;
    await K.reconcileKept(session, inputs);
    const locked = !!await record('meta', paper.id);
    state.readingKnown = true;
    await K.reconcileKept(session, inputs);
    return { online, offline, locked, pruned: !await record('meta', paper.id) && !await record('pdfs', paper.id) };
  })).toEqual({ online: false, offline: pdf.length, locked: true, pruned: true });
});

test('resumes a queued download when the foreground reader finishes', async ({ page, context }) => {
  let requests = 0;
  await context.route(src, async route => { requests++; await route.fulfill({ body: pdf }); });
  await open(page, src, true);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(1000);
  await page.evaluate(async () => {
    state.readerLoading = true;
    await K.reconcileKept(session, inputs);
  });
  expect(requests).toBe(0);
  await page.evaluate(() => { state.readerLoading = false; });
  await page.clock.runFor(1000);
  await expect.poll(() => requests).toBe(1);
});

test('stores Classic retry deadlines and clears failure only with the committed original', async ({ page, context }) => {
  let requests = 0;
  await context.route(src, async route => {
    requests++;
    await (requests < 3 ? route.fulfill({ body: '<html>Rate limited %PDF-</html>' }) : route.fulfill({ body: pdf }));
  });
  await open(page, src, true);
  const now = Date.UTC(2001, 1, 3);
  for (const [offset, expected] of [
    [0, { n: 1, next: now + 30 * 60_000 }],
    [30 * 60_000 - 1, { n: 1, next: now + 30 * 60_000 }],
    [30 * 60_000, { n: 2, next: now + 30 * 60_000 + 86_400_000 }],
    [30 * 60_000 + 86_400_000, undefined],
  ] as const) {
    await page.clock.setFixedTime(now + offset);
    const result = await page.evaluate(async () => {
      await K.reconcileKept(session, inputs);
      return { fail: await record('fails', paper.id), stored: (await K.keptPdfState(session, inputs, paper)).blob?.size };
    });
    expect(result).toEqual(expected
      ? { fail: { id: 'moons', src, ...expected }, stored: undefined }
      : { fail: undefined, stored: pdf.length });
  }
  expect(requests).toBe(3);
});

for (const [store, trigger, count] of [['meta', 'moons', 1], ['fails', '#download', 0]] as const) {
  test(`stops the queue on ${store} quota failure and leaves no partial copy`, async ({ page, context }) => {
    let requests = 0;
    await context.route('https://pdfs.test/**', async route => { requests++; await route.fulfill({ body: pdf }); });
    await open(page, src, true);
    expect(await page.evaluate(async ({ store, trigger }) => {
      papers.set('other', { ...paper, id: 'other', src: 'https://pdfs.test/other.pdf' });
      const descriptor = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, 'put');
      const put: unknown = descriptor?.value;
      if (typeof put !== 'function') throw new Error('Missing IndexedDB put');
      Object.defineProperty(IDBObjectStore.prototype, 'put', { ...descriptor, value: new Proxy(put, {
        apply(target, receiver: unknown, args: unknown[]) {
          if (receiver instanceof IDBObjectStore && receiver.name === store && args[1] === trigger) {
            throw new DOMException('Fixture quota', 'QuotaExceededError');
          }
          const request: unknown = Reflect.apply(target, receiver, args);
          return request;
        },
      }) });
      await K.reconcileKept(session, inputs);
      await K.reconcileKept(session, inputs);
      return [await record('meta', paper.id), await record('pdfs', paper.id), await record('fails', paper.id),
        (await K.keptPdfState(session, inputs, paper)).failed];
    }, { store, trigger })).toEqual([undefined, undefined, undefined, true]);
    expect(requests).toBe(count);
  });
}

test('serializes two tabs, deduplicates the same source and carries the arXiv gap to the other tab', async ({ page, context }) => {
  const source = 'https://arxiv.org/pdf/9000.00001';
  const started: number[] = [];
  let completed = 0;
  const first = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  await context.route('https://arxiv.org/pdf/**', async route => {
    started.push(Date.now());
    if (started.length === 1) {
      first.resolve(undefined);
      await release.promise;
      completed = Date.now();
    }
    await route.fulfill({ body: pdf });
  });
  const other = await context.newPage();
  await open(page, source, true);
  await open(other, source, true);
  await other.evaluate(() => {
    papers.set('second', { ...paper, id: 'second', src: 'https://arxiv.org/pdf/9000.00002' });
  });
  const a = page.evaluate(() => K.reconcileKept(session, inputs));
  await Promise.race([a, first.promise]);
  const b = other.evaluate(() => K.reconcileKept(session, inputs));
  release.resolve(undefined);
  await Promise.all([a, b]);
  expect(started).toHaveLength(2);
  expect((started[1] ?? 0) - completed).toBeGreaterThanOrEqual(3000);
  await expect.poll(() => other.evaluate(() => invalidations.length)).toBeGreaterThanOrEqual(2);
});

for (const change of ['removal', 'source', 'session lock'] as const) {
  test(`discards a delayed original after ${change}`, async ({ page, context }) => {
    const requested = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    await context.route(src, async route => {
      requested.resolve(undefined);
      await release.promise;
      await route.fulfill({ body: pdf }).catch(() => undefined);
    });
    const other = await context.newPage();
    await open(page, src, change !== 'removal');
    await open(other);
    const pending = page.evaluate(async change => {
      if (change === 'removal') await K.keepPdf(session, inputs, paper);
      else await K.reconcileKept(session, inputs);
    }, change);
    await requested.promise;
    if (change === 'removal') {
      expect(await other.evaluate(async () => !!await K.removeKeptPdf(session, inputs, paper))).toBe(true);
      await expect.poll(() => other.evaluate(() => Storage.withStorageLock('scholar_kept:download',
        { ifAvailable: true }, lock => lock !== null))).toBe(true);
    } else {
      await page.evaluate(async change => {
        if (change === 'session lock') await session.lock();
        else papers.set(paper.id, { ...paper, src: 'https://pdfs.test/moved.pdf' });
      }, change);
    }
    release.resolve(undefined);
    await pending;
    expect(await other.evaluate(() => Promise.all([record('meta', paper.id), record('pdfs', paper.id)])))
      .toEqual([undefined, undefined]);
  });
}

test('Undo cannot restore a copy removed by a later action in another tab', async ({ page, context }) => {
  await context.route(src, route => route.fulfill({ body: pdf }));
  await open(page);
  const other = await context.newPage();
  await open(other);
  await page.evaluate(async () => {
    await K.keepPdf(session, inputs, paper);
    await K.reconcileKept(session, inputs);
  });
  await page.evaluate(async () => {
    const removed = await K.removeKeptPdf(session, inputs, paper);
    Object.assign(globalThis, { undoRemoval: removed?.undo });
  });
  await other.evaluate(async () => {
    await K.keepPdf(session, inputs, paper);
    await K.reconcileKept(session, inputs);
    await K.removeKeptPdf(session, inputs, paper);
  });
  const result = await page.evaluate(async () => {
    const undone = await undoRemoval();
    return { undone, size: (await K.keptPdfState(session, inputs, paper)).blob?.size };
  });
  expect(result).toEqual({ undone: false, size: undefined });
});

test('caches a confirmed absence as clean ciphertext for the first offline highlight', async ({ page }) => {
  await open(page, src, true);
  const result = await page.evaluate(async () => {
    state.readerLoading = true;
    papers.set('hidden', { ...paper, id: 'hidden', hidden: true });
    papers.set('outside', { ...paper, id: 'outside', starred: false });
    await enableNotes();
    await K.reconcileKept(session, inputs);
    await K.reconcileKept(session, inputs);
    const row = await record('files', 'moons.json');
    const vault = inputs.notes?.current()?.vault;
    if (!vault || !row || typeof row !== 'object' || !('env' in row) || !('dirty' in row)) throw new Error('Missing cached notes');
    const clear = await Vault.decryptJson(vault.key, row.env);
    return { dirty: row.dirty, clear, reads: noteReads };
  });
  expect(result).toEqual({ dirty: false, clear: { v: 1, id: 'moons', entries: [], annos: [], ink: [], deleted: {} }, reads: ['moons'] });
});

test('warms the replacement vault after a reset', async ({ page }) => {
  await open(page, src, true);
  const result = await page.evaluate(async () => {
    state.readerLoading = true;
    await enableNotes();
    await K.reconcileKept(session, inputs);
    inputs.notes?.current()?.vault.generation.abort();
    const db = await DB.openDatabase('scholar_notes');
    await DB.databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').clear());
    db.close();
    await enableNotes('remote');
    await K.reconcileKept(session, inputs);
    await K.reconcileKept(session, inputs);
    const row = await record('files', 'moons.json');
    const vault = inputs.notes?.current()?.vault;
    if (!vault || !row || typeof row !== 'object' || !('env' in row)) throw new Error('Missing replacement note');
    const clear = Notes.readPaperNotes('moons.json', await Vault.decryptJson(vault.key, row.env));
    return { text: clear.entries[0]?.text, reads: noteReads };
  });
  expect(result).toEqual({ text: 'Invented replacement note', reads: ['moons', 'moons'] });
});

test('does not substitute an empty record for existing notes when the remote file is absent', async ({ page }) => {
  await open(page, src, true);
  const result = await page.evaluate(async () => {
    state.readerLoading = true;
    await enableNotes('remote');
    await K.reconcileKept(session, inputs);
    const before = await record('files', 'moons.json');
    const notes = inputs.notes;
    const ready = notes?.current();
    if (!notes || !ready || !before) throw new Error('Missing existing notes');
    const generation = new AbortController();
    notes.current = () => ({ vault: { ...ready.vault, generation },
      index: { v: 1, papers: { moons: { updated: '2099-01-01T00:00:00.000Z' } } } });
    transport.send = Git.fixtureGit({});
    await K.reconcileKept(session, inputs);
    return { before, after: await record('files', 'moons.json') };
  });
  expect(result.after).toEqual(result.before);
});

for (const [outcome, indexed] of [['timeout', false], ['refused', false], ['invalid', false], ['invalid', true]] as const) {
  test(`never caches a note after a remote ${outcome}${indexed ? ' for an indexed paper' : ''}`, async ({ page }) => {
    await open(page, src, true);
    expect(await page.evaluate(async ({ outcome, indexed }) => {
      state.readerLoading = true;
      await enableNotes(outcome, indexed);
      await K.reconcileKept(session, inputs);
      return { reads: noteReads, row: await record('files', 'moons.json') };
    }, { outcome, indexed })).toEqual({ reads: ['moons'], row: undefined });
  });
}

for (const change of ['edit', 'lock', 'reset'] as const) {
  test(`discards a delayed warm after another tab's ${change}`, async ({ page, context }) => {
    await open(page, src, true);
    const other = await context.newPage();
    await open(other);
    await page.evaluate(async () => {
      state.readerLoading = true;
      await enableNotes();
      const delayed = Promise.withResolvers<null>();
      transport.beforeRead = () => delayed.promise;
      Object.assign(globalThis, { releaseWarm: () => { delayed.resolve(null); } });
    });
    const warm = page.evaluate(() => K.reconcileKept(session, inputs));
    await expect.poll(() => page.evaluate(() => noteReads.length)).toBe(1);
    await other.evaluate(async change => {
      if (change !== 'edit') {
        const events = Storage.openStorageChannel('fixture-vault');
        events.postMessage(change);
        events.close();
        return;
      }
      const db = await DB.openDatabase('scholar_notes');
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const env = await Vault.encryptJson(key, Notes.readPaperNotes('moons.json', {
        v: 1, id: 'moons', entries: [{ id: 'owner', text: 'Invented edit' }], annos: [], deleted: {},
      }));
      await DB.databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').put({
        env, sha: null, base: null, dirty: true,
      }, 'moons.json'));
      db.close();
    }, change);
    if (change !== 'edit') {
      await expect.poll(() => page.evaluate(() => inputs.notes?.current()?.vault.generation.signal.aborted)).toBe(true);
    }
    const before = await other.evaluate(() => record('files', 'moons.json'));
    await page.evaluate(() => { releaseWarm(); });
    await warm;
    expect(await other.evaluate(() => record('files', 'moons.json'))).toEqual(before);
  });
}

test('inspection cannot read retention state or start downloads or note warming', async ({ page }) => {
  await open(page, src, true);
  expect(await page.evaluate(async () => {
    await enableNotes();
    const inspection = Library.openInspection('invented-token', name => 'sx-preview-' + name);
    const network: string[] = [];
    inputs.fetchPdf = src => { network.push(src); return Promise.reject(new Error('Unexpected download')); };
    await K.reconcileKept(inspection, inputs);
    await K.keepPdf(inspection, inputs, paper);
    await K.removeKeptPdf(inspection, inputs, paper);
    const kept = await K.keptPdfState(inspection, inputs, paper);
    return { network, reads: noteReads, kept: kept.blob, databases: (await indexedDB.databases()).map(db => db.name) };
  })).toEqual({ network: [], reads: [], kept: null, databases: [] });
});
