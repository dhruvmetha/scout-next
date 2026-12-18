import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readPaperNotes } from '../../src/data/formats/notes';
import { type buildScout, fixtureApi, scoutServer } from './scout-server';
import { chatPath, seedProfile, test, upload } from './store-fixtures';

const classicPath = '/scholar-dashboard/';
const previewPath = '/scout-next/';
const pdf = Array.from(readFileSync(new URL('../spike/fixture.pdf', import.meta.url)));

declare const Private: { state: string };
declare function libCacheManifestGet(): Promise<{ at: number } | null>;
declare function findPaper(id: string): { title: string } | undefined;
declare function localPdfGet(id: string): Promise<Blob | undefined>;
declare function nfGet(id: string): Promise<unknown>;
declare function chatDB(stores: string[], mode: IDBTransactionMode, read: (tx: IDBTransaction) => IDBRequest): Promise<unknown>;
declare const storageCalls: [string, string][];
declare const ScoutDatabase: typeof import('../../src/platform/database');
declare const ScoutStorage: typeof import('../../src/platform/storage');

test.use({ proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' } });

  // Service-worker install can take over 5 s on a loaded shared machine; the default poll timeout is too short.
async function waitForWorker(page: Page, path: string) {
  await expect.poll(() => page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return { scope: registration?.scope, script: registration?.active?.scriptURL };
  }), { timeout: 30_000 }).toEqual({ scope: new URL(path, page.url()).href, script: new URL(path + 'sw.js', page.url()).href });
}

async function warmClassic(page: Page, origin: string) {
  await page.context().unrouteAll();
  await page.context().addInitScript((fixtureApi) => {
    const original = window.fetch.bind(window);
    const requestFixtureGit = async (url: URL, init?: RequestInit) => {
      const response = await original('/__test__/git' + url.pathname + url.search, init);
      return new Response(response.body, { status: response.status, headers: response.headers });
    };
    if (location.pathname !== '/scholar-dashboard/') return;
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input, location.href);
      const pdfJs = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
      if (url.href.startsWith(pdfJs)) {
        return original('/__test__/pdfjs/' + url.href.slice(pdfJs.length), init);
      }
      return url.href === fixtureApi || url.href.startsWith(fixtureApi + '/') ? requestFixtureGit(url, init) : original(input, init);
    };
  }, fixtureApi);
  await page.goto(origin + '/__test__/');
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.register('/scholar-dashboard/sw.js', { scope: '/scholar-dashboard/' });
    const worker = registration.installing ?? registration.active;
    if (worker && worker.state !== 'activated') {
      await new Promise<void>((resolve, reject) => {
        worker.addEventListener('statechange', () => {
          if (worker.state === 'activated') resolve();
          if (worker.state === 'redundant') reject(new Error('Classic worker did not install'));
        });
      });
    }
    // Worker traffic bypasses page routes in WebKit.
    const papa = await fetch('/__test__/papa.js');
    await (await caches.open('scout-libs-v5')).put('https://cdnjs.cloudflare.com/ajax/libs/PapaParse/5.4.1/papaparse.min.js', papa);
    localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
    localStorage.setItem('gh_pat', 'classic fixture token');
  });
}

test('Classic reopens offline after preview activation, lock and sign-out', async ({ context, scoutBuild }) => {
  test.slow(); // one scenario loads Classic and Next several times
  const server = await scoutServer(context, {});
  server.serveBuild(scoutBuild);
  const classicURL = server.origin + classicPath;
  try {
    await context.addInitScript(() => {
      if (location.pathname !== '/scout-next/') return;
      const calls: [string, string][] = [];
      Object.assign(globalThis, { storageCalls: calls });
      for (const [owner, methods] of [
        [Storage.prototype, ['getItem', 'setItem', 'removeItem', 'clear']],
        [IDBFactory.prototype, ['open', 'deleteDatabase']],
        [CacheStorage.prototype, ['open', 'delete']],
        [LockManager.prototype, ['request']],
      ] as const) {
        for (const method of methods) {
          const original: unknown = Reflect.get(owner, method);
          if (typeof original !== 'function') throw new Error('Missing browser API: ' + method);
          Reflect.set(owner, method, new Proxy(original, {
            apply(target, receiver, args) {
              const name: unknown = args[0];
              calls.push([method, typeof name === 'string' ? name : '']);
              const result: unknown = Reflect.apply(target, receiver, args);
              return result;
            },
          }));
        }
      }
      const Channel = BroadcastChannel;
      globalThis.BroadcastChannel = new Proxy(Channel, {
        construct(Target, [name]: [string]) {
          calls.push(['channel', name]);
          return new Target(name);
        },
      });
    });

    const classic = await context.newPage();
    await warmClassic(classic, server.origin);
    const originalNote = await seedProfile(classic, '', 'classic fixture', { pdf });
    await seedProfile(classic, 'sx-preview-', 'preview fixture', { pdf });
    await classic.goto(classicURL);
    await expect.poll(() => classic.evaluate(async () => (await libCacheManifestGet())?.at)).toEqual(expect.any(Number));
    const timestamp = await classic.evaluate(async () => (await libCacheManifestGet())?.at);
    await waitForWorker(classic, classicPath);
    await expect.poll(() => classic.evaluate(url => caches.match(url).then(response => response?.status), classicURL)).toBe(200);
    await classic.close();

    const preview = await context.newPage();
    await preview.goto(server.origin + previewPath);
    await waitForWorker(preview, previewPath);
    expect(await preview.evaluate(() => caches.keys())).toContain('sx-preview-shell-v1');
    await preview.addScriptTag({ url: server.origin + previewPath + 'test-modules.js', type: 'module' });

    for (const action of ['activate', 'lock', 'sign out']) {
      await test.step(action, async () => {
        const effect = await preview.evaluate(async (action) => {
          const session = new AbortController();
          const token = ScoutStorage.readStorage('local', 'gh_pat');
          if (action === 'activate') {
            await ScoutStorage.withStorageLock('scholar_notes:push', {}, () => undefined);
            ScoutStorage.openStorageChannel('scout-encrypted-chats').close();
          }
          if (action === 'lock') await ScoutDatabase.lockStorage(session);
          if (action === 'sign out') await ScoutDatabase.signOutStorage(session);
          const db = await ScoutDatabase.openDatabase('scholar_notes');
          try {
            return {
              token, aborted: session.signal.aborted, after: ScoutStorage.readStorage('local', 'gh_pat'),
              keyCount: await ScoutDatabase.databaseTransaction(db, ['keys'], 'readonly', tx => tx.objectStore('keys').count()),
            };
          } finally {
            db.close();
          }
        }, action);
        expect(effect).toEqual({
          token: 'preview fixture', aborted: action !== 'activate',
          after: action === 'sign out' ? null : 'preview fixture', keyCount: action === 'activate' ? 1 : 0,
        });
        const calls = await preview.evaluate(() => storageCalls);
        expect(calls).toContainEqual(['getItem', 'sx-preview-gh_pat']);
        expect(calls).toContainEqual(['request', 'sx-preview-scholar_notes:push']);
        expect(calls).toContainEqual(['channel', 'sx-preview-scout-encrypted-chats']);
        expect(calls.filter(([, name]) => !name.startsWith('sx-preview-'))).toEqual([]);
        if (action === 'sign out') expect(calls).toContainEqual(['deleteDatabase', 'sx-preview-scholar_library_cache']);

        const offline = await context.newPage();
        await offline.goto(server.origin + '/__test__/');
        server.setOffline(true);
        await context.setOffline(true);
        try {
          await offline.goto(classicURL);
          await expect.poll(() => offline.evaluate(({ id }) => ({
            controller: navigator.serviceWorker.controller?.scriptURL, online: navigator.onLine,
            state: Private.state,
            title: findPaper(id)?.title,
          }), { id: 'example-paper-amber' })).toEqual({
            controller: classicURL + 'sw.js', online: false, state: 'offline', title: 'Folding paper moons',
          });
          const recovered = await offline.evaluate(async ({ upload, chatPath }) => {
            const blob = await localPdfGet(upload);
            const note = await nfGet('example-paper.json');
            const remembered = await notesDB('keys', 'readonly', store => store.get('k'));
            if (!note || typeof note !== 'object' || !('env' in note) || !remembered || typeof remembered !== 'object'
              || !('key' in remembered) || !(remembered.key instanceof CryptoKey)) throw new Error('Classic remembered note is missing');
            return {
              snapshot: (await libCacheManifestGet())?.at,
              pdf: blob && [blob.type, Array.from(new Uint8Array(await blob.arrayBuffer()))],
              note, keyExtractable: remembered.key.extractable,
              decrypted: await vaultDecrypt(note.env, remembered.key),
              outbox: await chatDB(['outbox'], 'readonly', tx => tx.objectStore('outbox').get(chatPath)),
              token: localStorage.getItem('gh_pat'),
              apiKey: localStorage.getItem('claude_api_key'),
            };
          }, { upload, chatPath });
          expect(recovered).toMatchObject({
            snapshot: timestamp, pdf: ['application/pdf', pdf],
            note: originalNote, decrypted: 'classic fixture', keyExtractable: false,
            outbox: { revision: 1, notBefore: 981158406000, extra: 'classic fixture' },
            token: 'classic fixture', apiKey: 'classic fixture',
          });
        } finally {
          await offline.close();
          server.setOffline(false);
          await context.setOffline(false);
        }
      });
    }
  } finally {
    await context.close();
    await server.close();
  }
});

const firstPaper = 'example-paper-amber';
const noteFile = firstPaper + '.json';
const at = '2001-02-03T00:00:00.000Z';
const firstNote = { id: 'classic', text: 'Secret fold in the first draft.', created: at, updated: at };
const nextNote = { id: 'next', text: 'Try a curved crease.', created: '2001-02-04', updated: at };
const classicText = 'Try a longer fold.';
const lastText = 'Compare the finished models.';
const hand = { h: 0.2, strokes: [{ id: 'handwriting-stroke', color: '#aabbcc', w: 0.01, pts: [[0.1, 0.1], [0.2, 0.2]] }] };
const writtenNote = { id: 'written', text: '', hand, created: '2001-02-03T01:00:00.000Z', updated: at };
const annotation = { id: 'handwriting', kind: 'hl', page: 1, quote: '', rects: [[0.1, 0.1, 0.2, 0.1]], note: '\u2060', hand };
const zero = { h: 0, c: 0, g: 0, d: 0, updated: at };
const uploadFile = 'upload-state-' + upload + '.json';
const uploadFacts = { v: 1, id: 'upload-state-' + upload, upload, state: { futureFeature: { at, title: 'Private folded prototype' } } };

declare const Vault: { key: CryptoKey; ready: boolean; meta: object; index: object };
declare function vaultDerive(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey>;
declare function vaultReady(quiet: boolean): Promise<boolean>;
declare function vaultEncrypt(value: object, key?: CryptoKey): Promise<LocalFile['env']>;
declare function vaultDecrypt(value: unknown, key?: CryptoKey): Promise<unknown>;
declare function nfPut(name: string, record: LocalFile): Promise<unknown>;
declare function ghNoteRead(name: string): Promise<{ env: LocalFile['env'] } | null>;
declare function notesDB(store: string, mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest): Promise<unknown>;
declare function localPdfPut(id: string, blob: Blob): Promise<unknown>;
declare function pushNotes(): Promise<void>;
declare function chatSync(id: string): Promise<void>;
declare const ScoutLibrary: typeof import('../../src/data/library');
declare const ScoutVault: typeof import('../../src/data/vault');
declare const ScoutNotes: typeof import('../../src/data/formats/notes');
type CapturedPaperEdit = import('../../src/data/paper-actions').CapturedPaperEdit;
declare const ScoutPaperActions: typeof import('../../src/data/paper-actions');
declare const ScoutCatalog: typeof import('../../src/data/catalog');
declare const readSet: ReadonlySet<string>;

type LocalFile = { env: { v: number; iv: string; ct: string; updated: string }; sha: null; base: string | null; dirty: boolean };

const productionTest = test.extend({ scoutIdentity: 'production' });

async function saveTypedNote(editor: Locator, text: string) {
  const page = editor.page();
  await editor.fill(text);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
}

productionTest('Classic, production Next and Classic again read and edit one filled profile',
  ({ context, scoutBuild }) => filledProfile({ context, scoutBuild }, false));

productionTest('Classic and production Next use reader Save controls on one filled profile', ({ context, scoutBuild }) => {
  test.fixme(true, 'The Next reader renders in Task I1, which removes this mark');
  return filledProfile({ context, scoutBuild }, true);
});

async function filledProfile({ context, scoutBuild }: {
  context: BrowserContext; scoutBuild: Awaited<ReturnType<typeof buildScout>>;
}, controls: boolean) {
  test.slow(); // one scenario loads Classic and Next several times
  const { createVault, decryptJson, encryptJson } = await import('../../src/data/vault');
  const { metadata: vault, key } = await createVault('synthetic switch phrase');
  const vaultId = createHash('sha256').update(Buffer.from(vault.salt, 'base64')).digest('hex').slice(0, 32);
  const identity = { v: 1, target: 'synthetic/private-papers@main', vaultId, paper: firstPaper };
  const chatId = 'a'.repeat(32);
  const chat = { ...identity, kind: 'chat-catalog', buckets: ['aa'], removed: {},
    active: { chatId, anchor: null, clock: 1, device: 'fixture-device' } };
  const tips = ['b'.repeat(32), 'c'.repeat(32)];
  const bucket = { ...identity, kind: 'chat-bucket', bucket: 'aa',
    chats: { [chatId]: { created: 981158406, title: 'Fixture branch', uploads: [], tips } } };
  const directory = 'annotations/chats/' + chat.vaultId + '/' + firstPaper + '/';
  const stateHeader = 'id,is_read,is_starred,user_lists,user_notes,theme_groups,is_hidden,pdf_url,match_strengths,topics_removed,pdf_removed,hide_reason,is_passed';
  const orphan = 'example-orphan,,true,Old list,,,,,,,,,';
  const oldFiles: Record<string, string> = {
    'annotations/_vault.json': JSON.stringify(vault),
    ['annotations/' + uploadFile]: JSON.stringify(await encryptJson(key, uploadFacts)),
    [directory + 'catalog.json']: JSON.stringify(await encryptJson(key, chat)),
    [directory + 'catalog/aa.json']: JSON.stringify(await encryptJson(key, bucket)),
    'interests_database.csv': 'interest_name,category,relevance_mapping,status,related_to,discovered_from,date_added,date_updated,notes,aliases\n'
      + 'Paper models,method,probably,confirmed,,,,,,Paper folding\n',
    'media/index.json': '{ "schema": 1, "papers": {} }\n',
  };
  for (const turnId of tips) {
    const turn = {
      ...identity, kind: 'chat-turn', chatId, turnId, parent: null, clock: 1, device: 'fixture-device',
      created: 981158406, source: 'api', model: null, user: { text: 'How does it fold?', quotes: [], mentions: [], auto: false },
      assistant: { text: 'Fold the edge.' }, images: { count: 0, pages: [], crops: [], fingerprint: null }, status: 'complete',
    };
    oldFiles[directory + 'turns/' + turnId + '.json'] = JSON.stringify(await encryptJson(key, turn));
  }
  const server = await scoutServer(context, { ...oldFiles, 'papers_state.csv': stateHeader + '\n' + orphan + '\n' }, { sharedHistory: true });
  const classicURL = server.origin + classicPath;
  const classicReader = `${classicURL}#read/${firstPaper}/notes`;
  const notePath = 'annotations/' + noteFile;
  const readSaved = async () => {
    const files = await server.files(await server.head());
    return readPaperNotes(noteFile, await decryptJson(key, JSON.parse(files[notePath] ?? '')));
  };
  try {
    const classic = await context.newPage();
    await warmClassic(classic, server.origin);
    const papers = 'id,title,authors,relevance_tier,arxiv_id,doi,source_ref,machine_strengths,machine_topics,machine_pdf_url\n';
    const source = controls ? `${server.origin}/__test__/paper.pdf` : '';
    const row = (title: string) => `${firstPaper},${title},Mira Example,probably,,,,,,${source}\n`;
    await server.advance({ 'papers_database.csv': papers + row('Folding paper moons') });
    await classic.goto(classicURL);
    await expect.poll(() => classic.evaluate(() => Private.state)).toBe('verified');
    await waitForWorker(classic, classicPath);
    const first = { v: 1, id: firstPaper, entries: [firstNote, writtenNote], annos: [annotation], ink: [], deleted: {} };
    await classic.evaluate(async ({ vault, first, zero, noteFile, at, upload, pdf, chatPath }) => {
      const key = await vaultDerive('synthetic switch phrase', Uint8Array.from(atob(vault.salt), c => c.charCodeAt(0)), vault.iter);
      // Finish Classic's startup key check before seeding a remembered key.
      await vaultReady(true);
      Object.assign(Vault, { key, meta: vault, ready: true, index: {
        v: 1, colors: { orange: 'Private orange label' }, papers: {
          [first.id]: { h: 1, c: 1, g: 2, d: 0, updated: at }, 'example-zero': zero,
        },
      } });
      await notesDB('keys', 'readwrite', store => store.put({ key, salt: vault.salt }, 'k'));
      await localPdfPut(upload, new Blob([Uint8Array.from(pdf)], { type: 'application/pdf' }));
      await chatDB(['outbox'], 'readwrite', tx => tx.objectStore('outbox').put({ revision: 1, notBefore: 981158406000 }, chatPath));
      for (const [name, value] of [[noteFile, first], ['_index.json', Vault.index]] as const) {
        await nfPut(name, { env: await vaultEncrypt(value), sha: null, dirty: true, base: null });
      }
      await pushNotes();
      await chatSync(first.id);
    }, { vault, first, zero, noteFile, at, upload, pdf, chatPath });
    await classic.goto('about:blank');
    await classic.goto(classicReader);
    await expect(classic.getByText(firstNote.text, { exact: true })).toBeVisible();
    await classic.locator('[data-id="classic"]').getByRole('button', { name: 'Edit', exact: true }).click();
    await saveTypedNote(classic.locator('#rpNotes'), classicText);
    await classic.locator('[data-hw="written"]').dispatchEvent('pointerdown', { pointerType: 'pen' });
    const pad = classic.getByLabel('Writing area');
    await expect(pad).toBeVisible();
    // Classic shows the pad before editHandwritten finishes. A stroke drawn on a pad it has not adopted yet is
    // dropped and adds no path, so draw again only while the stroke is missing.
    const strokes = hand.strokes.length;
    await expect.poll(() => pad.evaluate((el, strokes) => {
      if (el.querySelectorAll('svg path').length === strokes) {
        const { left, top, width } = el.getBoundingClientRect();
        for (const [type, x] of [['pointerdown', 0.25], ['pointermove', 0.5], ['pointerup', 0.75]] as const) {
          el.dispatchEvent(new PointerEvent(type, { pointerType: 'pen', pointerId: 1, bubbles: true,
            clientX: left + x * width, clientY: top + width / 8, button: 0, pressure: 0.5 }));
        }
      }
      return el.querySelectorAll('svg path').length;
    }, strokes)).toBe(strokes + 1);
    await classic.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(pad).toBeHidden();
    await expect.poll(readSaved, { timeout: 15_000 }).toMatchObject({ entries: [
      { id: firstNote.id, text: classicText },
      { id: writtenNote.id, text: '', hand: { strokes: [hand.strokes[0],
        { pts: expect.arrayContaining([[0.25, 0.125], [0.75, 0.125]]) }] } },
    ] });
    const classicSaved = await readSaved();
    const before = await server.head();
    await classic.close();

    const workerChange = await server.advance({ 'papers_database.csv': papers + row('Folding a model moon') });
    server.serveBuild(scoutBuild);
    const probe = await context.newPage();
    await probe.goto(server.origin + '/__test__/');
    const updateWorker = async (next: boolean) => {
      await probe.evaluate(async url => {
        const worker = await navigator.serviceWorker.getRegistration(url);
        if (!worker) throw new Error('Reader registration is missing');
        await worker.update();
      }, classicURL);
      await expect.poll(() => probe.evaluate(async url => {
        const next = (await caches.keys()).includes('scout-app-shell-v1');
        const worker = await navigator.serviceWorker.getRegistration(url);
        return { ready: worker?.active?.state === 'activated' && !worker.installing && !worker.waiting, next };
      }, classicURL)).toEqual({ ready: true, next });
    };
    await updateWorker(true);
    const next = await context.newPage();
    await expect((await next.goto(classicURL))?.text()).resolves.toContain('<div id="root">');
    await waitForWorker(next, classicPath);
    await next.addScriptTag({ url: classicURL + 'test-modules.js', type: 'module' });
    const read = await next.evaluate(async ({ vault, noteFile, nextNote, upload, chatPath, firstPaper, controls }) => {
      const library = ScoutLibrary.openFixtureLibrary();
      const db = await ScoutDatabase.openDatabase('scholar_notes');
      const pdfs = await ScoutDatabase.openDatabase('scholar_pdfs');
      const chats = await ScoutDatabase.openDatabase('scholar_chats');
      try {
        const remembered = await ScoutDatabase.databaseTransaction(db, ['keys'], 'readonly', tx => tx.objectStore('keys').get('k'));
        if (!remembered || typeof remembered !== 'object' || !('key' in remembered)
          || !(remembered.key instanceof CryptoKey)) throw new Error('Classic key is missing');
        const key = remembered.key;
        const head = await library.head();
        const remote = await library.readAt(head, 'annotations/' + noteFile);
        const envelope: unknown = JSON.parse(remote?.text ?? '');
        const value = ScoutNotes.readPaperNotes(noteFile, await ScoutVault.decryptJson(key, envelope));
        if (!envelope || typeof envelope !== 'object' || !('updated' in envelope) || typeof envelope.updated !== 'string') {
          throw new Error('Classic did not publish the note');
        }
        if (!controls) {
          const edit = ScoutNotes.encodePaperNotes({ ...value, entries: [...value.entries, nextNote] });
          const env = await ScoutVault.encryptJson(key, edit);
          await ScoutDatabase.databaseTransaction(db, ['files'], 'readwrite',
            tx => tx.objectStore('files').put({ env, sha: null, base: envelope.updated, dirty: true }, noteFile));
          await library.flushNotes({ key, meta: vault, generation: new AbortController() });
        }
        const catalog = await ScoutCatalog.loadCatalog(library);
        const paper = catalog.papers.find(({ id }) => id === firstPaper);
        if (!paper) throw new Error('Missing paper for the read action');
        const edits: CapturedPaperEdit[] = [];
        const canonicalInterest = (name: string) => name;
        const actions = ScoutPaperActions.createPaperActions(library, edit => { edits.push(edit); }, canonicalInterest);
        const view = { ...catalog, paper, scope: {} };
        actions.begin(view, { kind: 'read' })?.commit(view);
        const edit = edits[0];
        if (!edit) throw new Error('Missing read action');
        await ScoutPaperActions.writePaperEdit(library, edit, canonicalInterest);
        const blob = await ScoutDatabase.databaseTransaction(pdfs, ['files'], 'readonly', tx => tx.objectStore('files').get(upload));
        return {
          head, value, versions: [db.version, pdfs.version, chats.version], extractable: key.extractable,
          pdf: blob instanceof Blob && Array.from(new Uint8Array(await blob.arrayBuffer())),
          outbox: await ScoutDatabase.databaseTransaction(chats, ['outbox'], 'readonly', tx => tx.objectStore('outbox').get(chatPath)),
          pending: await ScoutDatabase.databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(noteFile)),
        };
      } finally {
        db.close();
        pdfs.close();
        chats.close();
      }
    }, { vault, noteFile, nextNote, upload, chatPath, firstPaper, controls });
    expect(read).toMatchObject({
      head: workerChange, value: classicSaved, versions: [1, 1, 2], extractable: false,
      pdf, pending: { dirty: false },
    });
    expect(read.outbox).toEqual({ revision: 1, notBefore: 981158406000 });
    if (controls) {
      await next.goto(`${classicURL}#paper/${firstPaper}/read`);
      await next.getByRole('button', { name: 'Notes', exact: true }).click();
      await expect(next.getByText(classicText, { exact: true })).toBeVisible();
      await next.getByRole('button', { name: 'Add note', exact: true }).click();
      await saveTypedNote(next.getByRole('textbox').filter({ visible: true }), nextNote.text);
      await expect.poll(readSaved, { timeout: 15_000 }).toMatchObject({
        entries: [...classicSaved.entries, { text: nextNote.text }],
      });
    }
    await next.close();

    server.serveBuild('classic');
    await updateWorker(false);
    const rollback = await context.newPage();
    await expect((await rollback.goto(classicReader))?.text()).resolves.toContain('id="readerBody"');
    await expect(rollback.getByText(nextNote.text, { exact: true })).toBeVisible();
    await rollback.getByRole('button', { name: 'Add note', exact: true }).click();
    await saveTypedNote(rollback.locator('#rpNotes'), lastText);
    await expect.poll(readSaved, { timeout: 15_000 }).toMatchObject({
      entries: [...classicSaved.entries, { text: nextNote.text }, { text: lastText }],
    });
    // Classic can publish the note before its index count, so read until both have landed.
    const readFinal = () => rollback.evaluate(async ({ noteFile, uploadFile, upload, chatPath }) => {
      const published = await ghNoteRead(noteFile);
      const index = await ghNoteRead('_index.json');
      const uploadState = await ghNoteRead(uploadFile);
      const blob = await localPdfGet(upload);
      return {
        published: published && await vaultDecrypt(published.env), index: index && await vaultDecrypt(index.env),
        uploadState: uploadState && await vaultDecrypt(uploadState.env),
        pdf: blob && Array.from(new Uint8Array(await blob.arrayBuffer())), paperTitle: findPaper('example-paper-amber')?.title,
        markedRead: readSet.has('example-paper-amber'),
        outbox: await chatDB(['outbox'], 'readonly', tx => tx.objectStore('outbox').get(chatPath)),
        pending: await nfGet(noteFile),
      };
    }, { noteFile, uploadFile, upload, chatPath });
    const visibleAnnotation = { ...annotation, note: '' };
    await expect.poll(readFinal, { timeout: 15_000 }).toMatchObject({
      published: { entries: [...classicSaved.entries, { text: nextNote.text }, { text: lastText }], annos: [visibleAnnotation] },
      index: { papers: { [firstPaper]: { g: 4, c: 1 }, 'example-zero': zero }, colors: { orange: 'Private orange label' } },
      uploadState: uploadFacts, pending: { dirty: false }, pdf, paperTitle: 'Folding a model moon', markedRead: true,
    });
    expect((await readFinal()).outbox).toEqual(read.outbox);
    const tip = await server.files(await server.head());
    expect(Object.keys(tip).sort()).toEqual(Object.keys(await server.files(before)).sort());
    expect(tip).toMatchObject(oldFiles);
    expect(tip['papers_state.csv']).toBe([stateHeader, orphan, firstPaper + ',true,,,,,,,,,,,', ''].join('\r\n'));
    expect(await decryptJson(key, JSON.parse(tip['annotations/' + noteFile] ?? ''))).toMatchObject({ annos: [annotation] });
    expect(tip['papers_database.csv']).toBe((await server.files(workerChange))['papers_database.csv']);
    await server.expectEncryptedWrites(['annotations/' + noteFile, 'annotations/_index.json', 'papers_database.csv', 'papers_state.csv'],
      'synthetic switch phrase', firstNote.text, classicText, nextNote.text, lastText,
      'Private orange label', 'handwriting-stroke', uploadFacts.state.futureFeature.title);
  } finally {
    await context.close();
    await server.close();
  }
}
