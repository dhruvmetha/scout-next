import { expect } from '@playwright/test';
import { build } from 'vite';
import scan from '../../docs/formats/classic-scan.json' with { type: 'json' };
import { chatPath, indexes, schemas, seedProfile, test, upload } from './store-fixtures';

// Each case seeds and reopens IndexedDB in a persistent WebKit profile; 30 s is too short on a shared machine.
test.describe.configure({ timeout: 90_000 });

const assets = new Map<string, string>();
test.beforeAll(async () => {
  for (const identity of ['production', 'preview']) {
    const output = await build({
      configFile: false,
      logLevel: 'error',
      define: { 'import.meta.env.SCOUT_BUILD_IDENTITY': JSON.stringify(identity) },
      build: {
        write: false,
        lib: {
          entry: { database: 'src/platform/database.ts', storage: 'src/platform/storage.ts' },
          formats: ['es'],
          fileName: (_format, entry) => entry,
        },
      },
    });
    for (const bundle of [output].flat()) {
      if (!('output' in bundle)) throw new Error('Expected built storage modules');
      for (const chunk of bundle.output) {
        if (chunk.type === 'chunk') assets.set(`/store-fixture/${identity}/src/platform/${chunk.fileName}`, chunk.code);
      }
    }
  }
});

test.beforeEach(async ({ context }) => {
  await context.route('**/store-fixture/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const code = assets.get(path);
    if (code !== undefined) return route.fulfill({ contentType: 'text/javascript', body: code });
    if (path.endsWith('/tests/browser/')) return route.fulfill({ contentType: 'text/html', body: '<title>Store fixtures</title>' });
    return route.abort();
  });
});

test('opens r49 schemas and updates seeded records in place', async ({ page }) => {
  expect(Object.keys(schemas).sort()).toEqual(Object.keys(scan.indexedDB).sort());
  await page.goto('/store-fixture/production/tests/browser/');
  await seedProfile(page, '', 'classic fixture', { legacyChats: true });

  for (const identity of ['preview', 'production']) {
    await page.goto(`/store-fixture/${identity}/tests/browser/`);
    const seen = await page.evaluate(async (names) => {
      const { openDatabase, databaseTransaction } = await import('../../src/platform/database');
      const opened: string[] = [];
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (name, version) => { opened.push(name); return open(name, version); };
      const actual = [];
      const legacy: unknown[] = [];
      for (const name of names) {
        const db = await openDatabase(name);
        try {
          const stores = Array.from(db.objectStoreNames);
          const tx = db.transaction(stores);
          actual.push({ name, version: db.version, stores: stores.map((name) => {
            const store = tx.objectStore(name);
            return {
              name, keyPath: store.keyPath, autoIncrement: store.autoIncrement,
              indexes: Array.from(store.indexNames, (name) => {
                const { keyPath, unique, multiEntry } = store.index(name);
                return { name, keyPath, unique, multiEntry };
              }),
            };
          }) });
          if (name === 'scholar_chats') {
            for (const store of ['chats', 'history']) {
              legacy.push(await databaseTransaction(db, [store], 'readonly', (tx) => tx.objectStore(store).getAll()));
            }
          }
        } finally {
          db.close();
        }
      }
      return { actual, opened, legacy };
    }, Object.keys(schemas).filter((name): name is keyof typeof schemas => Object.hasOwn(schemas, name)));
    const prefix = identity === 'preview' ? 'sx-preview-' : '';
    expect(seen.opened).toEqual(Object.keys(schemas).map((name) => prefix + name));
    expect(seen.actual).toEqual(Object.entries(schemas).map(([name, { stores, version }]) => ({
      name, version,
      stores: stores.map((store) => ({
        name: store, keyPath: null, autoIncrement: false, indexes: store === 'turns' ? indexes : [],
      })),
    })));
    expect(seen.legacy).toEqual(identity === 'preview' ? [[], []] : [
      [{ paper: 'example-paper', id: 'legacy-chat', shown: [] }],
      [{ paper: 'example-paper', id: 'legacy-chat', shown: [] }],
    ]);
    await seedProfile(page, prefix, `${identity === 'preview' ? 'preview' : 'classic'} fixture`);
  }

  for (const [identity, label] of [['production', 'classic fixture'], ['preview', 'preview fixture']] as const) {
    await page.goto(`/store-fixture/${identity}/tests/browser/`);
    const result = await page.evaluate(async ({ chatPath, upload }) => {
      const { openDatabase, databaseTransaction } = await import('../../src/platform/database');
      const { readStorage, withStorageLock } = await import('../../src/platform/storage');
      const opened: string[] = [];
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (name, version) => { opened.push(name); return open(name, version); };
      async function read(name: Parameters<typeof openDatabase>[0], store: string, key: string) {
        const db = await openDatabase(name);
        try {
          return await databaseTransaction(db, [store], 'readonly', (tx) => tx.objectStore(store).get(key));
        } finally {
          db.close();
        }
      }
      const pdf = await read('scholar_pdfs', 'files', upload);
      const remembered = await read('scholar_notes', 'keys', 'k');
      const bytes = await read('scholar_library_cache', 'entries', 'file:papers_state.csv');
      const chats = await openDatabase('scholar_chats');
      try {
        await databaseTransaction(chats, ['outbox'], 'readwrite', (tx) => {
          const outbox = tx.objectStore('outbox');
          const old = outbox.get(chatPath);
          old.onsuccess = () => {
            const current: unknown = old.result;
            if (current && typeof current === 'object') outbox.put({ ...current, revision: 2 }, chatPath);
          };
          return undefined;
        });
      } finally {
        chats.close();
      }
      const runtime = await read('scholar_chats', 'runtime', chatPath + 'chat/empty');
      if (!remembered || typeof remembered !== 'object' || !('key' in remembered) || !(remembered.key instanceof CryptoKey)
        || !runtime || typeof runtime !== 'object' || !('iv' in runtime) || typeof runtime.iv !== 'string'
        || !('ct' in runtime) || typeof runtime.ct !== 'string') throw new Error('Missing chat checkpoint or key');
      const iv = Uint8Array.from(atob(runtime.iv), (byte) => byte.charCodeAt(0));
      const ct = Uint8Array.from(atob(runtime.ct), (byte) => byte.charCodeAt(0));
      const chat = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, remembered.key, ct);
      const checkpoint: unknown = JSON.parse(new TextDecoder().decode(chat));
      const lock = 'scholar_kept:download';
      return {
        opened,
        dark: readStorage('local', 'scholar_reader_dark'),
        journal: readStorage('session', 'scholar_upload_pending_v1'),
        pdf: pdf instanceof Blob && [pdf.type, await pdf.text()],
        missing: await read('scholar_pdfs', 'files', 'missing') === undefined,
        nonExtractable: !remembered.key.extractable,
        checkpoint,
        lock: await navigator.locks.request(lock, () =>
          withStorageLock(lock, { ifAvailable: true }, (lock) => lock?.name ?? null)),
        nativeBytes: !!bytes && typeof bytes === 'object' && 'iv' in bytes && bytes.iv instanceof Uint8Array
          && 'ct' in bytes && bytes.ct instanceof ArrayBuffer,
        note: await read('scholar_notes', 'files', 'example-paper.json'),
        upload: await read('scholar_upload_state', 'files', 'upload-state-' + upload + '.json'),
        outbox: await read('scholar_chats', 'outbox', chatPath),
        receipt: await read('scholar_mycopy', 'receipts', 'synthetic/papers@main:example-paper:plain'),
      };
    }, { chatPath, upload });
    expect(result).toMatchObject({
      dark: identity === 'preview' ? 'true' : 'false',
      journal: { id: upload },
      pdf: ['application/pdf', label], missing: true, nonExtractable: true, nativeBytes: true,
      note: { dirty: true, extra: label }, upload: { dirty: true, extra: label },
      checkpoint: { row: { checkpoint: label } },
      lock: identity === 'preview' ? 'sx-preview-scholar_kept:download' : null,
      outbox: { revision: 2, extra: label }, receipt: { filename: label + '.pdf' },
    });
    expect(result.opened).toEqual([
      'scholar_pdfs', 'scholar_notes', 'scholar_library_cache', 'scholar_chats', 'scholar_chats', 'scholar_pdfs',
      'scholar_notes', 'scholar_upload_state', 'scholar_chats', 'scholar_mycopy',
    ].map((name) => identity === 'preview' ? 'sx-preview-' + name : name));
  }
});

test('lock and sign-out erase only this identity’s documented state', async ({ page }) => {
  await page.goto('/store-fixture/preview/tests/browser/');
  await seedProfile(page, '', 'classic fixture');
  await seedProfile(page, 'sx-preview-', 'preview fixture');
  const result = await page.evaluate(async () => {
    const { openDatabase, databaseTransaction, lockStorage, signOutStorage } = await import('../../src/platform/database');
    const { readStorage } = await import('../../src/platform/storage');
    const notes = await openDatabase('scholar_notes');
    const session = new AbortController();
    const deletions: string[] = [];
    const remove = indexedDB.deleteDatabase.bind(indexedDB);
    indexedDB.deleteDatabase = (name) => { deletions.push(name); return remove(name); };
    await lockStorage(session);
    const locked = await databaseTransaction(notes, ['keys'], 'readonly', (tx) => tx.objectStore('keys').count());
    const before = readStorage('local', 'gh_pat');
    await signOutStorage(new AbortController());
    const retained = await databaseTransaction(notes, ['files'], 'readonly', (tx) => tx.objectStore('files').count());
    notes.close();
    const fence = await openDatabase('scholar_library_cache_fence');
    const generation = await databaseTransaction(fence, ['fence'], 'readonly', (tx) => tx.objectStore('fence').get('generation'));
    fence.close();
    return {
      locked, retained, revoked: session.signal.aborted, before, deletions, generation,
      marker: readStorage('local', 'scholar_library_cache_erasure'),
      token: readStorage('local', 'gh_pat'),
      classic: localStorage.getItem('gh_pat'),
      requests: readStorage('local', 'scholar_requests_v1'),
      localBridge: readStorage('local', 'claude_bridge_local_token'),
      apiKey: readStorage('local', 'claude_api_key'),
      pending: readStorage('local', 'scholar_unpushed_v1'),
      toast: readStorage('session', 'owner_toast'),
    };
  });
  expect(result).toMatchObject({
    locked: 0, retained: 1, revoked: true, before: 'preview fixture', generation: 5, marker: expect.stringMatching(/^[a-f0-9]{16}$/),
    token: null, classic: 'classic fixture', requests: null, localBridge: null, apiKey: 'preview fixture',
    pending: { savedAt: '2001-02-03T00:00:00Z' }, toast: 'out',
  });
  expect(result.marker).not.toBe('0123456789abcdef');
  expect(result.deletions.sort()).toEqual([
    'sx-preview-scholar_library_cache', 'sx-preview-scholar_media_cache', 'sx-preview-scholar_mycopy',
  ]);
  await page.goto('/store-fixture/production/tests/browser/');
  const classicKeyCount = await page.evaluate(async () => {
    const { openDatabase, databaseTransaction } = await import('../../src/platform/database');
    const db = await openDatabase('scholar_notes');
    try {
      return await databaseTransaction(db, ['keys'], 'readonly', (tx) => tx.objectStore('keys').count());
    } finally {
      db.close();
    }
  });
  expect(classicKeyCount).toBe(1);
});

test('revocation discards a late open, read and transaction write', async ({ page }) => {
  await page.goto('/store-fixture/preview/tests/browser/');
  const result = await page.evaluate(async () => {
    const { openDatabase, databaseTransaction } = await import('../../src/platform/database');
    const session = new AbortController();
    const opening = openDatabase('scholar_pdfs', session.signal);
    session.abort();
    const db = await openDatabase('scholar_pdfs');
    try {
      const reader = new AbortController();
      const reading = databaseTransaction(db, ['files'], 'readonly', (tx) => {
        const read = tx.objectStore('files').get('example-paper');
        read.addEventListener('success', () => { reader.abort(); });
        return read;
      }, reader.signal);
      const writer = new AbortController();
      const writing = databaseTransaction(db, ['files'], 'readwrite', (tx) => {
        const write = tx.objectStore('files').put(new Blob(['late bytes']), 'example-paper');
        write.addEventListener('success', () => { writer.abort(); });
        return write;
      }, writer.signal);
      const outcomes = await Promise.allSettled([opening, reading, writing]);
      return {
        rejected: outcomes.map((outcome) => outcome.status === 'rejected' && outcome.reason instanceof DOMException
          && outcome.reason.name === 'AbortError'),
        count: await databaseTransaction(db, ['files'], 'readonly', (tx) => tx.objectStore('files').count()),
      };
    } finally {
      db.close();
    }
  });
  expect(result).toEqual({ rejected: [true, true, true], count: 0 });
});
