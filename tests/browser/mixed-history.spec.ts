import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { build } from 'vite';
import { fixtureApi, notesModulePath, scoutServer } from './scout-server';

const paper = 'example-paper-amber';
const other = 'example-paper-blue';
const updated = '2001-02-03T00:00:00.000Z';
const vault = {
  v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: 'C0nde8RVel19KKb1j9E5Bg==',
  check: { v: 1, iv: 'UAu1x5Li8ChYj/vc', ct: '8RbfEATXm44DogasBa9sUlN+nHAISEuI1EhSne6/OzDC9w==', updated },
  updated,
};
const baseEntry = { id: 'base', text: 'Fold a paper moon.', created: updated, updated };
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

let notesModule: Buffer;
test.beforeAll(async () => {
  const outDir = await mkdtemp('.tmp/mixed-history-');
  try {
    await build({
      configFile: false,
      publicDir: false,
      logLevel: 'warn',
      build: { outDir, lib: { entry: 'src/data/library.ts', formats: ['es'], fileName: 'library' } },
    });
    notesModule = await readFile(outDir + '/library.js');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

for (const winner of ['Classic', 'Next'] as const) test(`mixed notes retain both edits, ${winner} publishes first`, async ({ context }) => {
  const server = await scoutServer(context, { 'annotations/_vault.json': JSON.stringify(vault) }, notesModule);
  try {
    const classic = await context.newPage();
    await classic.addInitScript(() => {
      if (location.pathname !== '/scholar-dashboard/') return;
      localStorage.setItem('scholar_target_v1', 'synthetic/private-papers@main');
      localStorage.setItem('gh_pat', 'synthetic-test-token');
    });
    await classic.goto(server.origin + '/scholar-dashboard/');
    await expect.poll(() => classic.evaluate(() => typeof _dataLoaded === 'boolean' && _dataLoaded && isOwner())).toBe(true);

    const baseline = notes(paper, [baseEntry]);
    await classic.evaluate(async ({ baseline, vault, counts }) => {
      Vault.key = await vaultDerive('example-passphrase', Uint8Array.from(atob(vault.salt), (c) => c.charCodeAt(0)), vault.iter);
      Vault.meta = vault;
      Vault.ready = true;
      Vault.index = { v: 1, papers: { [baseline.id]: counts }, colors: {} };
      for (const [name, value] of [[baseline.id + '.json', baseline], ['_index.json', Vault.index]] as const) {
        await nfPut(name, { env: await vaultEncrypt(value), sha: null, base: null, dirty: true });
      }
      await pushNotes();
    }, { baseline, vault, counts: count(1, updated) });

    const initial = await server.head();
    const seeded = await classic.evaluate(async ({ paper, initial }) => {
      const file = await ghNoteRead(paper + '.json', initial);
      const index = await ghNoteRead('_index.json', initial);
      if (!file || !index) throw new Error('Classic did not publish the baseline note and index');
      return { note: await vaultDecrypt(file.env), paperBase: file.env.updated, indexBase: index.env.updated };
    }, { paper, initial });
    expect(seeded.note).toEqual(baseline);

    const next = await context.newPage();
    await next.goto(server.origin + '/scout-next/');
    const entry = server.origin + notesModulePath;

    const classicTime = '2001-02-04T00:00:00.000Z';
    const nextTime = '2001-02-05T00:00:00.000Z';
    const classicEntry = { id: 'classic', text: 'Try thicker paper.', created: classicTime, updated: classicTime };
    const nextEntry = { id: 'next', text: 'Try a wider fold.', created: nextTime, updated: nextTime };
    const otherEntry = { ...classicEntry, id: 'other', text: 'Fold a blue model.' };
    const classicPaper = notes(paper, [baseEntry, classicEntry]);
    const otherPaper = notes(other, [otherEntry]);
    const pending = await classic.evaluate(async ({ classicRecords, nextRecords }) => {
      const encrypt = async ({ name, value, base }: { name: string; value: object; base: string | null }) =>
        ({ name, record: { env: await vaultEncrypt(value), sha: null, base, dirty: true } });
      for (const row of classicRecords) {
        const { name, record } = await encrypt(row);
        await nfPut(name, record);
      }
      return Promise.all(nextRecords.map(encrypt));
    }, {
      classicRecords: [
        { name: paper + '.json', base: seeded.paperBase, value: classicPaper },
        { name: other + '.json', base: null, value: otherPaper },
        { name: '_index.json', base: seeded.indexBase, value: {
          v: 1, papers: { [paper]: count(2, classicTime), [other]: count(1, classicTime) }, colors: {},
        } },
      ],
      nextRecords: [
        { name: paper + '.json', base: seeded.paperBase, value: notes(paper, [baseEntry, nextEntry]) },
        { name: '_index.json', base: seeded.indexBase, value: { v: 1, papers: { [paper]: count(2, nextTime) }, colors: {} } },
      ],
    });

    const saveNext = () => next.evaluate(async ({ entry, vault, paper, pending, race, fixtureApi }) => {
      const module: unknown = await import(entry);
      if (!module || typeof module !== 'object' || !('openFixtureLibrary' in module) || typeof module.openFixtureLibrary !== 'function') {
        throw new Error('The built Next data entry must open the fixture library');
      }
      const material = await crypto.subtle.importKey('raw', new TextEncoder().encode('example-passphrase'), 'PBKDF2', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey({
        name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(atob(vault.salt), (c) => c.charCodeAt(0)), iterations: vault.iter,
      }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('sx-preview-scholar_notes', 1);
        open.onupgradeneeded = () => {
          open.result.createObjectStore('files');
          open.result.createObjectStore('keys');
        };
        open.onsuccess = () => { resolve(open.result); };
        open.onerror = () => { reject(open.error ?? new Error('Could not open fixture notes')); };
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('files', 'readwrite');
          for (const { name, record } of pending) tx.objectStore('files').put(record, name);
          tx.oncomplete = () => { resolve(); };
          tx.onabort = () => { reject(tx.error ?? new Error('Could not seed fixture notes')); };
        });
        let raced = false;
        const request = async (url: string, init?: RequestInit) => {
          const path = url.replace('https://api.github.com/repos/example-owner/fixture-library', fixtureApi);
          const response = await fetch(path, init);
          if (race && !raced && response.ok && new URL(path).pathname.endsWith('/contents/annotations/' + paper + '.json')) {
            raced = true;
            await saveCompetitor();
          }
          return new Response(response.body, { status: response.status, headers: response.headers });
        };
        const library: unknown = Reflect.apply(module.openFixtureLibrary, undefined, [request]);
        if (!library || typeof library !== 'object' || !('flushNotes' in library) || typeof library.flushNotes !== 'function') {
          throw new Error('The fixture library must export the notes command');
        }
        await Reflect.apply(library.flushNotes, library, [{ key, meta: vault, generation: new AbortController() }]);
        return await new Promise<unknown>((resolve, reject) => {
          const read = db.transaction('files').objectStore('files').getAll();
          read.onsuccess = () => { resolve(read.result); };
          read.onerror = () => { reject(read.error ?? new Error('Could not read saved fixture notes')); };
        });
      } finally {
        db.close();
      }
    }, { entry, vault, paper, pending, race: winner === 'Classic', fixtureApi });

    let competing: string | undefined;
    let nextRecords: unknown;
    const before = server.requests.length;
    if (winner === 'Classic') {
      await next.exposeFunction('saveCompetitor', async () => {
        await classic.evaluate(() => pushNotes());
        competing = await server.head();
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
    expect(final.values[0]).toMatchObject({ entries: [baseEntry, classicEntry, nextEntry] });
    expect(final.values[1]).toMatchObject(otherPaper);
    expect(final.values[2]).toMatchObject({ papers: { [paper]: { g: 3 }, [other]: { g: 1 } } });
    expect(final.dirty).toEqual([]);
    expect(nextRecords).toMatchObject([{ dirty: false }, { dirty: false }]);
  } finally {
    await server.close();
  }
});
