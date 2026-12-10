import { expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { isRecord } from '../../src/data/json';
import { createVault, decryptJson, encryptJson, unlockVault } from '../../src/data/vault';
import { fixtureApi, scoutServer } from './scout-server';
import { scoutTest as test } from './store-fixtures';

const paper = 'example-paper-amber';
const other = 'example-paper-blue';
const updated = '2001-02-03T00:00:00.000Z';
const password = 'example-passphrase';
const vault = {
  v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: 'C0nde8RVel19KKb1j9E5Bg==',
  check: { v: 1, iv: 'UAu1x5Li8ChYj/vc', ct: '8RbfEATXm44DogasBa9sUlN+nHAISEuI1EhSne6/OzDC9w==', updated },
  updated,
};
const baseEntry = { id: 'base', text: 'Fold a paper moon.', created: updated, updated };
const discarded = { ...baseEntry, id: 'discarded', text: 'Discard the prototype.' };
const written = {
  id: 'written', text: '', created: '2001-02-03T01:00:00.000Z', updated,
  hand: { h: 0.2, strokes: [{ id: 'free-note-pencil', color: '#112233', w: 0.01, pts: [[0.12, 0.23], [0.34, 0.45]] }] },
};
const highlight = {
  id: 'highlight', kind: 'hl', page: 2, quote: 'Crease the side of the model.',
  rects: [[0.13, 0.24, 0.35, 0.16]], color: 'orange', note: '',
};
const comment = {
  ...highlight, id: 'comment', kind: 'note', color: null,
  hand: { h: 0.3, strokes: [{ id: 'comment-pencil', color: '#332211', w: 0.02, pts: [[0.15, 0.26]] }] },
};
const ink = { id: 'page-pencil', page: 2, color: '#443322', w: 0.03, pts: [[0.16, 0.27], [0.38, 0.49]] };
const privateColor = 'Orange practice folds';
const reading = { at: updated, dev: 'fixture-reader', pos: 2.4, pages: 4 };
const count = (g: number, updated: string) => ({ h: 0, c: 0, g, d: 0, updated });
const notes = (id: string, entries: (typeof baseEntry)[]) => ({ v: 1, id, entries, annos: [], ink: [], deleted: {} });

type Envelope = typeof vault.check;
type LocalNote = { env: Envelope; sha: null; base: string | null; dirty: boolean };

declare const Vault: { key: CryptoKey; ready: boolean; meta: typeof vault; index: object };
declare const _dataLoaded: boolean;
declare function isOwner(): boolean;
declare function vaultDerive(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey>;
declare function vaultEncrypt(value: object): Promise<Envelope>;
declare function vaultDecrypt(value: Envelope): Promise<unknown>;
declare function nfPut(name: string, record: LocalNote): Promise<unknown>;
declare function nfAll(): Promise<[string, LocalNote][]>;
declare function ghNoteRead(name: string, ref?: string): Promise<{ env: Envelope } | null>;
declare function pushNotes(): Promise<void>;
declare let privateReadFile: (path: string, ...args: unknown[]) => Promise<unknown>;
declare function saveCompetitor(): Promise<void>;

test.use({ serviceWorkers: 'block' });

declare const ScoutLibrary: typeof import('../../src/data/library');
declare const ScoutDatabase: typeof import('../../src/platform/database');
declare const ScoutNotes: typeof import('../../src/data/formats/notes');
declare const ScoutVault: typeof import('../../src/data/vault');
declare const ScoutWriter: typeof import('../../src/data/pinned-write');

async function loadNext(page: Page, origin: string) {
  await page.goto(origin + '/scout-next/');
  await page.addScriptTag({ type: 'module', url: origin + '/scout-next/test-modules.js' });
}

for (const winner of ['Classic', 'Next'] as const) test(`mixed notes retain both edits, ${winner} publishes first`, async ({ context, scoutBuild }) => {
  const classicTime = '2001-02-04T00:00:00.000Z';
  const nextTime = '2001-02-05T00:00:00.000Z';
  const classicEntry = { id: 'classic', text: 'Try thicker paper.', created: classicTime, updated: classicTime };
  const nextEntries = ['Try a wider fold.', 'Compare the edges.', 'Open the center.']
    .map((text, index) => ({ id: 'next-' + String(index), text, created: nextTime, updated: nextTime }));
  const nextReading = { at: nextTime, dev: 'next-reader', pos: 3.4, pages: 4 };
  const expectedPaper = {
    v: 1, id: paper, entries: [baseEntry, written, classicEntry, ...nextEntries],
    annos: [highlight, comment], ink: [ink], deleted: { discarded: nextTime },
  };
  const expectedIndex = {
    papers: { [paper]: { h: 1, c: 1, g: 6, d: 1 }, [other]: { h: 0, c: 0, g: 1, d: 0 } },
    colors: { orange: privateColor }, reading: { [paper]: reading, [other]: nextReading },
  };
  const server = await scoutServer(context, { 'annotations/_vault.json': JSON.stringify(vault) }, { sharedHistory: true });
  server.serveBuild(scoutBuild);
  try {
    const classic = await context.newPage();
    await classic.addInitScript(() => {
      if (location.pathname !== '/scholar-dashboard/') return;
      localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
      localStorage.setItem('gh_pat', 'synthetic-test-token');
    });
    await classic.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => classic.evaluate(() => typeof _dataLoaded === 'boolean' && _dataLoaded && isOwner())).toBe(true);

    const baseline = { ...notes(paper, [baseEntry, discarded, written]), annos: [highlight, comment], ink: [ink] };
    const baselineIndex = {
      v: 1, papers: { [paper]: { h: 1, c: 1, g: 3, d: 1, updated } },
      colors: { orange: privateColor }, colorsUpdated: updated, reading: { [paper]: reading },
    };
    await classic.evaluate(async ({ baseline, vault, baselineIndex, password }) => {
      Vault.key = await vaultDerive(password, Uint8Array.from(atob(vault.salt), (c) => c.charCodeAt(0)), vault.iter);
      Vault.meta = vault;
      Vault.ready = true;
      Vault.index = baselineIndex;
      for (const [name, value] of [[baseline.id + '.json', baseline], ['_index.json', Vault.index]] as const) {
        await nfPut(name, { env: await vaultEncrypt(value), sha: null, base: null, dirty: true });
      }
      await pushNotes();
    }, { baseline, vault, baselineIndex, password });

    const initial = await server.head();
    const seeded = await classic.evaluate(async ({ paper, initial }) => {
      const file = await ghNoteRead(paper + '.json', initial);
      const index = await ghNoteRead('_index.json', initial);
      if (!file || !index) throw new Error('Classic did not publish the baseline note and index');
      return { note: await vaultDecrypt(file.env), paperBase: file.env.updated, indexBase: index.env.updated };
    }, { paper, initial });
    expect(seeded.note).toEqual(baseline);

    const next = await context.newPage();
    await loadNext(next, server.origin);

    const otherEntry = { ...classicEntry, id: 'other', text: 'Fold a blue model.' };
    const classicPaper = { ...baseline, entries: [...baseline.entries, classicEntry] };
    const otherPaper = notes(other, [otherEntry]);
    await classic.evaluate(async (records) => {
      for (const { name, value, base } of records) {
        await nfPut(name, { env: await vaultEncrypt(value), sha: null, base, dirty: true });
      }
    }, [
      { name: paper + '.json', base: seeded.paperBase, value: classicPaper },
      { name: other + '.json', base: null, value: otherPaper },
      { name: '_index.json', base: seeded.indexBase, value: {
        ...baselineIndex, papers: { [paper]: { h: 1, c: 1, g: 4, d: 1, updated: classicTime }, [other]: count(1, classicTime) },
      } },
    ]);

    const opened = await next.evaluate(async ({ vault, password, paper, other, nextEntries, nextReading, discarded }) => {
      const key = await ScoutVault.unlockVault(vault, password);
      const library = ScoutLibrary.openFixtureLibrary();
      const head = await library.head();
      const name = paper + '.json';
      const file = await library.readAt(head, 'annotations/' + name);
      const index = await library.readAt(head, 'annotations/_index.json');
      const value = ScoutNotes.readPaperNotes(name, await ScoutVault.decryptJson(key, JSON.parse(file?.text ?? '')));
      const currentIndex = ScoutNotes.readNotesIndex(await ScoutVault.decryptJson(key, JSON.parse(index?.text ?? '')));
      const edit = ScoutNotes.encodePaperNotes({
        ...value, entries: [...value.entries.filter(entry => entry.id !== discarded), ...nextEntries],
        deleted: { ...value.deleted, [discarded]: nextReading.at },
      });
      const indexEdit = {
        ...currentIndex, reading: { ...currentIndex.reading, [other]: nextReading },
        papers: { ...currentIndex.papers, [paper]: { h: 1, c: 1, g: 5, d: 1, updated: nextReading.at } },
      };
      return { value, head, env: await ScoutVault.encryptJson(key, edit),
        index: currentIndex, indexEnv: await ScoutVault.encryptJson(key, indexEdit) };
    }, { vault, password, paper, other, nextEntries, nextReading, discarded: discarded.id });
    expect(opened).toMatchObject({ value: baseline, head: initial, index: baselineIndex });

    const saveNext = () => next.evaluate(async ({ vault, password, records }) => {
      const key = await ScoutVault.unlockVault(vault, password);
      const db = await ScoutDatabase.openDatabase('scholar_notes');
      try {
        await ScoutDatabase.databaseTransaction(db, ['files'], 'readwrite', tx => {
          for (const { name, env, base } of records) tx.objectStore('files').put({ env, sha: null, base, dirty: true }, name);
        });
        const library = ScoutLibrary.openFixtureLibrary();
        await library.flushNotes({ key, meta: vault, generation: new AbortController() });
        return await ScoutDatabase.databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').getAll());
      } finally {
        db.close();
      }
    }, { vault, password, records: [
      { name: paper + '.json', env: opened.env, base: seeded.paperBase },
      { name: '_index.json', env: opened.indexEnv, base: seeded.indexBase },
    ] });

    let competing: string | undefined;
    let nextRecords: unknown;
    const before = server.requests.length;
    if (winner === 'Classic') {
      server.inject(async (request, apply) => {
        const response = await apply();
        if (!competing && request.client === next && request.path === '/contents/' + paperPath && response.ok) {
          await classic.evaluate(() => pushNotes());
          competing = await server.head();
        }
        return response;
      });
      nextRecords = await saveNext();
    } else {
      await classic.exposeFunction('saveCompetitor', async () => {
        nextRecords = await saveNext();
        competing = await server.head();
      });
      await classic.evaluate(async (paper) => {
        const read = privateReadFile;
        let raced = false;
        privateReadFile = async (path, ...args) => {
          const result = await read(path, ...args);
          if (!raced && path === 'annotations/' + paper + '.json') {
            raced = true;
            await saveCompetitor();
          }
          return result;
        };
        try {
          await pushNotes();
        } finally {
          privateReadFile = read;
        }
      }, paper);
    }

    const race = server.requests.slice(before);
    const tip = await server.head();
    expect(competing).toBeDefined();
    expect(competing).not.toBe(initial);
    const first = winner === 'Classic' ? classic : next;
    const second = first === classic ? next : classic;
    for (const [client, heads] of [[first, [initial]], [second, [initial, competing]]] as const) {
      for (const name of [paper + '.json', '_index.json']) {
        expect(race.filter(r => r.client === client && r.path === '/contents/annotations/' + name).map(r => r.ref))
          .toEqual(heads);
      }
    }

    for (const [client, parent, head] of [[first, initial, competing], [second, competing, tip]] as const) {
      const commit = await server.request(new Request(fixtureApi + '/git/commits/' + String(head)));
      await expect(commit.json()).resolves.toMatchObject({ parents: [{ sha: parent }] });
      const base: unknown = await (await server.request(new Request(fixtureApi + '/git/commits/' + String(parent)))).json();
      if (!base || typeof base !== 'object' || !('tree' in base)) throw new Error('Missing fixture base tree');
      expect(base.tree).toMatchObject({ sha: expect.any(String) });
      const tree = race.findLast(r => r.client === client && r.method === 'POST' && r.path === '/git/trees');
      expect({ sha: typeof tree?.body === 'object' && tree.body && 'base_tree' in tree.body ? tree.body.base_tree : null })
        .toEqual(base.tree);
      expect(race.findLast(r => r.client === client && r.method === 'PATCH' && r.status === 200)?.body)
        .toMatchObject({ sha: head, force: false });
    }
    // Classic publishes recomputed counts in its follow-up index push.
    if (winner === 'Next') await classic.evaluate(() => pushNotes());
    const final = await classic.evaluate(async (names) => {
      const values = await Promise.all(names.map(async (name) => {
        const value = await ghNoteRead(name);
        if (!value) throw new Error('Missing saved note: ' + name);
        return vaultDecrypt(value.env);
      }));
      return { values, dirty: (await nfAll()).filter(([, record]) => record.dirty) };
    }, [paper + '.json', other + '.json', '_index.json']);
    expect(final.values[0], 'Classic reads the merged paper, including Pencil data and tombstones').toMatchObject(expectedPaper);
    expect(final.values[1]).toMatchObject(otherPaper);
    expect(final.values[2], 'Classic reads the merged counts, custom color and fractional position').toMatchObject(expectedIndex);
    expect(final.dirty).toEqual([]);
    expect(nextRecords).toMatchObject([{ dirty: false }, { dirty: false }]);
    const raw = await next.evaluate(async ({ vault, password, paper }) => {
      const library = ScoutLibrary.openFixtureLibrary();
      const remote = await library.readAt(await library.head(), 'annotations/' + paper + '.json');
      return ScoutVault.decryptJson(await ScoutVault.unlockVault(vault, password), JSON.parse(remote?.text ?? ''));
    }, { vault, password, paper });
    expect(raw, 'Next reads the same paper with the legacy comment sentinel on disk').toMatchObject({
      ...expectedPaper, annos: [highlight, { ...comment, note: '\u2060' }],
    });
    const oldSource = await readFile(new URL('./fixtures/older_client.txt', import.meta.url), 'utf8');
    const oldText = 'Fold a paper moon with a guide.';
    const oldAt = '2001-02-06T00:00:00.000Z';
    const oldEntries = [{ ...baseEntry, text: oldText, updated: oldAt }, ...expectedPaper.entries.slice(1)];
    const oldKey = await unlockVault(vault, password);
    const oldWrites: { name: string; env: Envelope }[] = [];
    if (!isRecord(raw) || !Array.isArray(raw.entries)) throw new Error('Invalid older client baseline');
    const draft = structuredClone(raw);
    draft.entries = (raw.entries as unknown[]).map(entry => isRecord(entry) && entry.id === baseEntry.id
      ? { ...entry, text: oldText, updated: oldAt } : entry);
    const saved: unknown = runInNewContext(oldSource + '\nsavePaperNotes(obj)', {
      obj: draft,
      LocalWork: { n: 0 }, _uploads: {}, _acId: null, Vault: { cache: new Map(), index: final.values[2] },
      capturePrivateEpoch: () => null, requireOwner() {}, vaultGeneration: () => 1,
      awaitVaultWritable() {}, checkVaultGeneration() {}, privateAwait: (value: unknown) => value,
      bumpNotesGen() {}, citedIds: () => new Set(), indexEntryFor() {},
      async nfSave(name: string, value: unknown) { oldWrites.push({ name, env: await encryptJson(oldKey, value) }); },
    });
    await Promise.resolve(saved);
    expect(oldWrites.map(write => write.name)).toEqual([paper + '.json', '_index.json']);
    await classic.evaluate(async writes => {
      for (const { name, env } of writes) {
        const remote = await ghNoteRead(name);
        if (!remote) throw new Error('Missing older client baseline ' + name);
        await nfPut(name, { env, sha: null, base: remote.env.updated, dirty: true });
      }
      await pushNotes();
    }, oldWrites);
    const oldFiles = await server.files(await server.head());
    const oldPaper: unknown = await decryptJson(oldKey, JSON.parse(oldFiles[paperPath] ?? ''));
    expect(oldPaper, 'Older client save keeps the writing-only comment').toMatchObject({
      ...expectedPaper, entries: oldEntries, annos: [highlight, { ...comment, note: '\u2060' }],
    });
    expect(oldPaper).not.toHaveProperty(['deleted', comment.id]);
    await server.expectEncryptedWrites([paperPath, indexPath, folder + other + '.json'],
      password, baseEntry.text, discarded.text, classicEntry.text, ...nextEntries.map(entry => entry.text), otherEntry.text, oldText,
      highlight.quote, privateColor, 'free-note-pencil', 'comment-pencil', ink.id);
  } finally {
    await server.close();
  }
});

const folder = 'annotations/';
const upload = 'up-0123456789ab';
const uploadName = 'upload-state-' + upload;
const uploadPath = folder + uploadName + '.json';
const vaultPath = folder + '_vault.json';
const indexPath = folder + '_index.json';
const paperPath = folder + paper + '.json';
const refUpdate = '/git/refs/heads/main';
const inputs = [vaultPath, uploadPath, indexPath, paperPath];
const noteSecret = 'Secret accordion fold';
const colorSecret = 'Private label for orange';
const handSecret = 'private-pencil-stroke';
const uploadSecret = 'Confidential paper prototype';
const handwriting = {
  id: 'handwriting', kind: 'note', page: 1, quote: '', rects: [[0.1, 0.1, 0.2, 0.1]], note: '\u2060',
  hand: { h: 0.2, strokes: [{ id: handSecret, color: '#aabbcc', w: 0.01, pts: [[0.1, 0.1], [0.2, 0.2]] }] },
};
const mine = { ...baseEntry, id: 'mine', text: noteSecret };
const later = { ...baseEntry, id: 'later', created: '2001-02-05', text: 'Try the next fold.' };
const competingNote = { ...baseEntry, id: 'worker', created: '2001-02-04', text: 'Open the paper model.' };
const localPaper = { ...notes(paper, [mine]), annos: [handwriting] };
const localIndex = { v: 1, papers: { [other]: count(0, updated) }, colors: { orange: colorSecret }, colorsUpdated: updated };
const oldUpload = { v: 1, id: uploadName, upload, state: { futureFeature: { at: updated, title: uploadSecret } } };
const localUpload = { v: 1, id: uploadName, upload, state: { review: { done: true, doneAt: updated } } };
const protectedFiles = {
  'media/index.json': '{ "schema": 1, "papers": {} }\n',
  'daily/current.json': '{"blocked":[],"day":"2001-02-03","generated_at":"2001-02-03T00:00:00Z",'
    + '"handled_sha256":"9a55af86540564011503656358a9eba0046d507acb9a32b5717c86a90a2f4ecd",'
    + '"library_commit":"1111111111111111111111111111111111111111","schema":1,"sections":[],'
    + '"generation":"07005d0995d6de96b920c16b8b6bfad994698a15e495686f6a3dc2cc0b84918f"}\n',
};

const races = inputs.flatMap(path => (['before', 'after'] as const).map(when => ({ path, when })));
const failures = [
  ...races,
  { path: indexPath, when: 'index-only' as const },
  ...(['409', 'lost success', 'offline restart', 'vault reset', 'changed salt', 'permission loss', 'conflicting create'] as const)
    .map(when => ({ path: refUpdate, when })),
];

for (const { when, path } of failures) test(`fixture recovery: ${when} ${path}`, async ({ context, page, scoutBuild }) => {
  const key = await unlockVault(vault, password);
  const replacement = when === 'changed salt' ? JSON.stringify((await createVault(password)).metadata) : null;
  const indexOnly = { reading: { [other]: { at: '2001-02-06T00:00:00.000Z', dev: 'worker', pos: 3.2, pages: 4 } } };
  const server = await scoutServer(context, {
    ...protectedFiles,
    [vaultPath]: JSON.stringify(vault),
    [paperPath]: JSON.stringify(await encryptJson(key, notes(paper, []))),
    [uploadPath]: JSON.stringify(await encryptJson(key, oldUpload)),
  }, { sharedHistory: true });
  server.serveBuild(scoutBuild);
  const initial = await server.head();
  const competitor = JSON.stringify(await encryptJson(key, notes(paper, [competingNote])));
  const claimed = 'annotations/' + other + '.json';
  const differentCreate = JSON.stringify(await encryptJson(key, notes(other, [competingNote])));
  let next = page;
  let worker: string | undefined;
  let injected = false;
  try {
    await loadNext(next, server.origin);
    await next.evaluate(async ({ paperPath, uploadPath, indexPath, localPaper, localIndex, localUpload, vault, password }) => {
      const key = await ScoutVault.unlockVault(vault, password);
      for (const [dbName, path, value] of [
        ['scholar_notes', paperPath, localPaper], ['scholar_notes', indexPath, localIndex],
        ['scholar_upload_state', uploadPath, localUpload],
      ] as const) {
        const env = await ScoutVault.encryptJson(key, value);
        const db = await ScoutDatabase.openDatabase(dbName);
        try {
          await ScoutDatabase.databaseTransaction(db, ['files'], 'readwrite',
            tx => tx.objectStore('files').put({ env, base: null, sha: null, dirty: true }, path.slice('annotations/'.length)));
        } finally {
          db.close();
        }
      }
    }, { paperPath, uploadPath, indexPath, localPaper, localIndex, localUpload, vault, password });

    const flush = () => next.evaluate(async ({ vault, password }) => {
      const key = await ScoutVault.unlockVault(vault, password);
      const generation = new AbortController();
      try {
        await ScoutLibrary.openFixtureLibrary().flushNotes({ key, meta: vault, generation });
        return 'saved';
      } catch (error) {
        return String(error);
      } finally {
        generation.abort();
      }
    }, { vault, password });
    const pending = () => next.evaluate(async ({ name, vault, password }) => {
      const db = await ScoutDatabase.openDatabase('scholar_notes');
      try {
        const record = await ScoutDatabase.databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name));
        if (!record || typeof record !== 'object' || !('env' in record)) throw new Error('Missing pending note');
        return { record, plain: await ScoutVault.decryptJson(await ScoutVault.unlockVault(vault, password), record.env) };
      } finally {
        db.close();
      }
    }, { name: paper + '.json', vault, password });

    const before = server.requests.length;
    const mergeRead = when === 'before' || when === 'after' || when === 'index-only';
    const vaultChanged = when === 'vault reset' || when === 'changed salt';
    server.inject(async (request, apply) => {
      if (request.client !== next) return apply();
      if (when === 'offline restart' && !injected && request.path === '/git/ref/heads/main') throw new TypeError('Fixture connection failed');
      if (injected || request.path !== (mergeRead ? '/contents/' + path : path)) return apply();
      injected = true;
      if (when === 'permission loss') return Response.json({ message: 'Forbidden' }, { status: 403 });
      if (vaultChanged) {
        // Let the stale candidate hit the moved branch before its retry reads the reset.
        worker = await server.advance({ [vaultPath]: replacement });
        return apply();
      }
      if (when === 'conflicting create') {
        worker = await server.advance({ [claimed]: differentCreate });
        return apply();
      }
      const response = when === 'after' || when === 'index-only' || when === 'lost success' ? await apply() : null;
      if (when === 'lost success') {
        await next.evaluate(async ({ vault, name, localPaper, later, updated, password }) => {
          const db = await ScoutDatabase.openDatabase('scholar_notes');
          try {
            const key = await ScoutVault.unlockVault(vault, password);
            const env = await ScoutVault.encryptJson(key, { ...localPaper, entries: [...localPaper.entries, later] });
            await ScoutDatabase.databaseTransaction(db, ['files'], 'readwrite', tx =>
              tx.objectStore('files').put({ env, sha: null, base: updated, dirty: true }, name));
          } finally {
            db.close();
          }
        }, { vault, name: paper + '.json', localPaper, later, updated, password });
        worker = await server.advance({ 'worker-marker.json': '{}\n' });
        // A gateway error hides the acknowledgement without Chromium replaying the PATCH on a closed socket.
        return Response.json({ message: 'Lost successful fixture response' }, { status: 502 });
      }
      worker = await server.advance(when === 'index-only'
        ? { [indexPath]: JSON.stringify(await encryptJson(key, { v: 1, papers: {}, ...indexOnly })) }
        : { [paperPath]: competitor });
      return when === '409' ? Response.json({ message: 'Conflict' }, { status: 409 }) : response ?? apply();
    });

    if (when === 'offline restart') {
      expect(await flush()).toMatch(/fetch|network|load/i);
      expect((await pending()).record).toMatchObject({ dirty: true });
      expect(await server.head()).toBe(initial);
      await next.close();
      next = await context.newPage();
      await loadNext(next, server.origin);
      expect(await flush()).toMatch(/fetch|network|load/i);
      expect((await pending()).plain).toEqual(localPaper);
      injected = true;
    }

    if (when === 'conflicting create') {
      const result = await next.evaluate(async ({ claimed, differentCreate }) => {
        let acknowledged = false;
        try {
          await ScoutWriter.writePinned({
            target: { repo: 'example-owner/fixture-library', branch: 'main' }, signal: new AbortController().signal,
            createOnly: { path: claimed, content: differentCreate }, message: 'Create fixture record',
            checkOwnership() {}, acknowledge() { acknowledged = true; }, maxAttempts: 2,
          }, ScoutLibrary.openFixtureLibrary().request);
        } catch (error) {
          return { error: String(error), acknowledged };
        }
        return { acknowledged };
      }, { claimed, differentCreate: JSON.stringify(await encryptJson(key, notes(other, [mine]))) });
      expect(result).toEqual({ error: expect.stringContaining('different file'), acknowledged: false });
      expect(await server.head()).toBe(worker);
      expect((await server.files(await server.head()))[claimed]).toBe(differentCreate);
      expect((await pending()).record).toMatchObject({ dirty: true });
    } else {
      const result = await flush();
      const requests = server.requests.slice(before).filter(r => r.client !== null);
      const reads = requests.filter(r => r.path.startsWith('/contents/'));
      const updates = requests.filter(r => r.path === refUpdate);
      if (vaultChanged || when === 'permission loss') {
        expect(result).toMatch(vaultChanged ? /vault changed/ : /lost fixture permission/);
        expect(await server.head()).toBe(worker ?? initial);
        expect((await pending()).record).toMatchObject({ dirty: true });
        expect(updates.map(r => r.status)).toEqual([vaultChanged ? 422 : 403]);
      } else {
        expect(result).toBe('saved');
        const raced = mergeRead || when === '409';
        const parents = raced ? [initial, worker] : [initial];
        expect(reads.map(r => [r.path, r.ref])).toEqual(parents
          .flatMap(head => inputs.map(file => ['/contents/' + file, head])));
        expect(updates.map(r => r.status)).toEqual(raced ? [when === '409' ? 409 : 422, 200] : [when === 'lost success' ? 502 : 200]);
        expect(updates.every(r => r.body && typeof r.body === 'object' && 'force' in r.body && r.body.force === false)).toBe(true);
        const commitAttempts = requests.filter(r => r.method === 'POST' && r.path === '/git/commits');
        expect(commitAttempts.map(r => r.body)).toMatchObject(parents.map(head => ({ parents: [head] })));
        const trees = await Promise.all(parents.map(async head => {
          const commit: unknown = await (await server.request(new Request(fixtureApi + '/git/commits/' + String(head)))).json();
          if (!commit || typeof commit !== 'object' || !('tree' in commit)) throw new Error('Missing merge parent tree');
          const tree = commit.tree;
          if (!tree || typeof tree !== 'object' || !('sha' in tree) || typeof tree.sha !== 'string') {
            throw new Error('Invalid merge parent tree');
          }
          return { base_tree: tree.sha };
        }));
        expect(requests.filter(r => r.method === 'POST' && r.path === '/git/trees').map(r => r.body))
          .toMatchObject(trees);

        const saved = await server.files(await server.head());
        const plaintext = await decryptJson(key, JSON.parse(saved[paperPath] ?? ''));
        const entries = raced && when !== 'index-only' ? [mine, competingNote] : [mine];
        expect(plaintext).toMatchObject({ entries, annos: [handwriting] });
        expect(await decryptJson(key, JSON.parse(saved[indexPath] ?? ''))).toMatchObject({
          ...localIndex, papers: { ...localIndex.papers, [paper]: { h: 0, c: 1, g: entries.length, d: 0 } },
          ...(when === 'index-only' ? indexOnly : {}),
        });
        expect(await decryptJson(key, JSON.parse(saved[uploadPath] ?? ''))).toEqual({
          ...oldUpload, state: { ...oldUpload.state, ...localUpload.state },
        });
        if (when === 'lost success') {
          expect(await server.head()).toBe(worker);
          expect(await pending()).toMatchObject({ record: { dirty: true, base: null }, plain: { entries: [mine, later] } });
        } else {
          expect((await pending()).record).toMatchObject({ dirty: false });
        }
      }
    }
    expect(await server.files(await server.head())).toMatchObject(protectedFiles);
    await server.expectEncryptedWrites([...inputs, claimed, 'worker-marker.json'],
      password, noteSecret, colorSecret, handSecret, uploadSecret, later.text, competingNote.text);
  } finally {
    await context.close();
    await server.close();
  }
});
