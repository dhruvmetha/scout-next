import { expect, test as base, type Page } from '@playwright/test';
import { build } from 'vite';
import scan from '../../docs/formats/classic-scan.json' with { type: 'json' };

const schemas = {
  scholar_library_cache: ['entries'],
  scholar_library_cache_fence: ['fence'],
  scholar_kept: ['fails', 'meta', 'pdfs'],
  scholar_notes: ['files', 'keys'],
  scholar_chats: ['catalogs', 'chats', 'history', 'images', 'meta', 'outbox', 'runtime', 'turns'],
  scholar_pdfs: ['files'],
  scholar_upload_state: ['files'],
  scholar_mycopy: ['prefs', 'receipts'],
} as const;

const indexes = [
  { name: 'byChat', keyPath: 'chatKey', unique: false, multiEntry: false },
  { name: 'byPending', keyPath: 'pendingKey', unique: false, multiEntry: false },
];

// WebKit needs a persistent profile to store IndexedDB Blobs.
const test = base.extend({
  context: async ({ playwright, browserName, baseURL }, use) => {
    const context = await playwright[browserName].launchPersistentContext('', { ...(baseURL && { baseURL }) });
    try {
      await use(context);
    } finally {
      await context.close();
    }
  },
});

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

async function seedProfile(page: Page, prefix: string, label: string, legacyChats = false) {
  await page.evaluate(async ({ schemas, indexes, prefix, label, legacyChats }) => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const updated = '2001-02-03T00:00:00Z';
    const env = { v: 1, iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAA==', updated };
    const dirty = { env, sha: null, base: null, dirty: true, extra: label };
    const vaultId = '0123456789abcdef'.repeat(2);
    const chatPath = `annotations/chats/${vaultId}/example-paper/`;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const checkpoint = {
      v: 1, kind: 'chat-runtime', target: 'synthetic/papers@main', vaultId, paper: 'example-paper',
      chatId: 'chat', tip: null, fingerprint: 'a'.repeat(64), row: { id: 'chat', checkpoint: label },
    };
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(checkpoint)));
    const runtime = { ...env, iv: btoa(String.fromCharCode(...iv)), ct: btoa(String.fromCharCode(...new Uint8Array(ct))) };
    const fixtures: Record<string, [string, string, unknown][]> = {
      scholar_library_cache: [
        ['entries', 'key', { key }],
        ['entries', 'file:papers_state.csv', { format: 'git-blob/aes-256-gcm/v1', target: 'synthetic/papers@main',
          branch: 'main', path: 'papers_state.csv', sha: '1'.repeat(40), size: label.length, iv, ct }],
      ],
      scholar_library_cache_fence: [['fence', 'generation', 4]],
      scholar_kept: [['pdfs', 'example-paper', new Blob([label], { type: 'application/pdf' })]],
      scholar_notes: [['keys', 'k', { key, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }], ['files', 'example-paper.json', dirty]],
      scholar_chats: [
        ['chats', 'example-paper', { paper: 'example-paper', id: 'legacy-chat', shown: [] }],
        ['history', 'example-paper.legacy-chat', { paper: 'example-paper', id: 'legacy-chat', shown: [] }],
        ['runtime', chatPath + 'chat/empty', runtime],
        ['turns', chatPath + 'turns/one.json', {
          env, dirty: true, path: chatPath + 'turns/one.json', chatKey: chatPath + 'chat', pendingKey: chatPath,
        }],
        ['outbox', chatPath, { revision: 1, notBefore: 981158406000, extra: label }],
      ],
      scholar_pdfs: [['files', 'up-0123456789ab', new Blob([label], { type: 'application/pdf' })]],
      scholar_upload_state: [['files', 'upload-state-up-0123456789ab.json', dirty]],
      scholar_mycopy: [
        ['prefs', 'synthetic/papers@main', { plain: true, annotated: true, notesDone: true, folderDone: false, later: false }],
        ['receipts', 'synthetic/papers@main:example-paper:plain', {
          id: 'example-paper', kind: 'plain', filename: label + '.pdf', sourceHash: 'a'.repeat(64),
          outputHash: 'b'.repeat(64), revision: '', generation: 0,
        }],
      ],
    };
    for (const [name, stores] of Object.entries(schemas)) {
      // Seed production chats at v1 to exercise the real upgrade with both legacy rows present.
      const legacy = legacyChats && name === 'scholar_chats';
      const version = name === 'scholar_chats' && !legacy ? 2 : 1;
      const seeded = fixtures[name]?.filter(([store]) => !legacy || store === 'chats' || store === 'history') ?? [];
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(prefix + name, version);
        open.onupgradeneeded = () => {
          for (const store of legacy ? ['chats', 'history'] : stores) {
            const created = open.result.createObjectStore(store);
            if (store === 'turns') for (const index of indexes) created.createIndex(index.name, index.keyPath);
          }
        };
        open.onerror = () => { reject(open.error ?? new Error(name)); };
        open.onsuccess = () => {
          const db = open.result;
          const transaction = db.transaction(Array.from(db.objectStoreNames), 'readwrite');
          transaction.oncomplete = () => { db.close(); resolve(); };
          transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error(name)); };
          for (const [store, id, value] of seeded) transaction.objectStore(store).put(value, id);
        };
      });
    }
    localStorage.setItem(prefix + 'gh_pat', label);
    localStorage.setItem(prefix + 'claude_api_key', label);
    localStorage.setItem(prefix + 'claude_bridge_local_token', label);
    localStorage.setItem(prefix + 'scholar_requests_v1', '{"v":1,"items":[]}');
    localStorage.setItem(prefix + 'scholar_reader_dark', prefix ? 'true' : 'false');
    localStorage.setItem(prefix + 'scholar_library_cache_erasure', '0123456789abcdef');
    localStorage.setItem(prefix + 'scholar_unpushed_v1', '{"savedAt":"2001-02-03T00:00:00Z"}');
    sessionStorage.setItem(prefix + 'scholar_upload_pending_v1', '{"target":"synthetic/papers@main","id":"up-0123456789ab"}');
  }, { schemas, indexes, prefix, label, legacyChats });
}

test('opens r49 schemas and updates seeded records in place', async ({ page }) => {
  expect(Object.keys(schemas).sort()).toEqual(Object.keys(scan.indexedDB).sort());
  await page.goto('/store-fixture/production/tests/browser/');
  await seedProfile(page, '', 'classic fixture', true);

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
    expect(seen.actual).toEqual(Object.entries(schemas).map(([name, stores]) => ({
      name, version: name === 'scholar_chats' ? 2 : 1,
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
    const result = await page.evaluate(async () => {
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
      const chatPath = 'annotations/chats/0123456789abcdef0123456789abcdef/example-paper/';
      const pdf = await read('scholar_pdfs', 'files', 'up-0123456789ab');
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
        upload: await read('scholar_upload_state', 'files', 'upload-state-up-0123456789ab.json'),
        outbox: await read('scholar_chats', 'outbox', chatPath),
        receipt: await read('scholar_mycopy', 'receipts', 'synthetic/papers@main:example-paper:plain'),
      };
    });
    expect(result).toMatchObject({
      dark: identity === 'preview' ? 'true' : 'false',
      journal: { id: 'up-0123456789ab' },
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
