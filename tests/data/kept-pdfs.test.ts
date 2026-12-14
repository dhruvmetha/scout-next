import { afterEach, expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { keepPdf, keptPdfState, reconcileKept, type KeptInputs } from '../../src/data/kept-pdfs';
import { openFixtureLibrary } from '../../src/data/library';
import { encryptJson } from '../../src/data/vault';
import { fixtureTransaction } from '../fixtures';

const stores: Record<string, Map<string, unknown>> = {
  pdfs: new Map(), meta: new Map(), fails: new Map(), files: new Map(),
};

vi.mock('../../src/platform/database', () => ({
  lockStorage: () => Promise.resolve(),
  openDatabase: () => Promise.resolve({ close() {} }),
  databaseTransaction: (
    _db: object, _names: string[], _mode: IDBTransactionMode,
    work: (tx: object) => { result: unknown } | undefined, signal: AbortSignal,
  ) => fixtureTransaction(signal, work, name => {
    const store = stores[name];
    if (!store) throw new Error('Missing test store');
    return store;
  }, (store, read) => ({
    getAll: () => read([...store.values()]),
    delete: (id: string) => { store.delete(id); },
  })),
}));

vi.mock('../../src/platform/storage', async (load) => {
  const previous = new Map<string, Promise<unknown>>();
  return {
    ...await load<typeof import('../../src/platform/storage')>(),
    withStorageLock: (name: string, { signal }: LockOptions, work: () => Promise<unknown>) => {
      const result = (previous.get(name) ?? Promise.resolve()).then(() => {
        signal?.throwIfAborted();
        return work();
      });
      previous.set(name, result.catch(() => undefined));
      return result;
    },
  };
});

const paper = { id: 'moon', src: 'https://pdfs.test/moon.pdf' };
const pdf = '%PDF-1.7\nexample';
const path = 'annotations/moon.json';
const notes = { v: 1, id: 'moon', entries: [], annos: [], ink: [], deleted: {} };

afterEach(async () => {
  await openFixtureLibrary().lock();
  for (const store of Object.values(stores)) store.clear();
  vi.unstubAllGlobals();
});

function setup() {
  vi.stubGlobal('location', new URL('https://scout.test/scout-next/'));
  vi.stubGlobal('navigator', { storage: { persist: () => Promise.resolve(false) } });
  const papers = new Map<string, import('../../src/data/kept-pdfs').KeptPaper>([[paper.id, paper]]);
  const state = { papers, lists: {}, inProgress: new Set<string>(), readingKnown: true, online: true, readerLoading: false };
  const fetchPdf = vi.fn<KeptInputs['fetchPdf']>(() => Promise.resolve(new Response(pdf)));
  const inputs: KeptInputs = { current: () => state, fetchPdf };
  return { inputs, state, fetchPdf };
}

async function noteFixture(remote?: 'older' | 'fresh') {
  const { inputs, state } = setup();
  state.papers.set(paper.id, { ...paper, starred: true });
  state.readerLoading = true;
  const generation = new AbortController();
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const env = await encryptJson(key, notes);
  const cached = { env: { ...env, updated: '2001-02-03T00:00:00.000Z' }, sha: null, base: null, dirty: false };
  const remoteEnv = {
    ...env, updated: remote === 'older' ? '2001-02-02T00:00:00.000Z' : '2001-02-04T00:00:00.000Z',
  };
  const git = fixtureGit(remote ? { [path]: JSON.stringify(remoteEnv) } : {});
  const onRead = vi.fn<() => void>();
  const session = openFixtureLibrary((url, init) => {
    if (new URL(url).pathname.endsWith('/contents/' + path)) onRead();
    return git(url, init);
  });
  const vault = { key, meta: { salt: '' }, generation };
  const index = { v: 1 as const, papers: { moon: { updated: '2001-02-05T00:00:00.000Z' } } };
  inputs.notes = { current: () => ({ vault, index }) };
  return { inputs, state, session, cached, onRead };
}

test('warming keeps newer cached ciphertext when the index points ahead of the remote file', async () => {
  const { inputs, session, cached, onRead } = await noteFixture('older');
  stores.files?.set('moon.json', cached);
  await reconcileKept(session, inputs);
  expect(onRead).toHaveBeenCalledOnce();
  expect(stores.files?.get('moon.json')).toEqual(cached);
});

test('warming preserves a concurrent metadata-only change to the cached note', async () => {
  const { inputs, session, cached, onRead } = await noteFixture('fresh');
  stores.files?.set('moon.json', cached);
  const changed = { ...cached, base: cached.env.updated, sha: '1'.repeat(40) };
  onRead.mockImplementationOnce(() => { stores.files?.set('moon.json', changed); });
  await reconcileKept(session, inputs);
  await reconcileKept(session, inputs);
  expect(stores.files?.get('moon.json')).toEqual(changed);
});

test.each(['fresh', undefined] as const)('warming retries a deleted cache row with remote %s', async (remote) => {
  const { inputs, session, cached, onRead } = await noteFixture(remote);
  stores.files?.set('moon.json', cached);
  onRead.mockImplementationOnce(() => { stores.files?.delete('moon.json'); });
  await reconcileKept(session, inputs);
  expect(stores.files?.get('moon.json')).toMatchObject({ dirty: false, base: remote ? '2001-02-04T00:00:00.000Z' : null });
});

test('warming replaces stale clean ciphertext that has no IV', async () => {
  const { inputs, session, cached } = await noteFixture('fresh');
  const { ct, updated } = cached.env;
  stores.files?.set('moon.json', { ...cached, env: { v: 1, ct, updated } });
  await reconcileKept(session, inputs);
  expect(stores.files?.get('moon.json')).toMatchObject({ env: { iv: cached.env.iv, updated: '2001-02-04T00:00:00.000Z' } });
});

test('warming accepts validated cached notes when refreshing fails', async () => {
  const { inputs, session, cached, onRead } = await noteFixture('fresh');
  stores.files?.set('moon.json', cached);
  onRead.mockImplementationOnce(() => { throw new Error('Fixture offline'); });
  await reconcileKept(session, inputs);
  await reconcileKept(session, inputs);
  expect(onRead).toHaveBeenCalledOnce();
  expect(stores.files?.get('moon.json')).toEqual(cached);
});

test('warming retries on reconnect in the same vault generation', async () => {
  const { inputs, session, state, onRead } = await noteFixture();
  onRead.mockImplementationOnce(() => { state.online = false; });
  await reconcileKept(session, inputs);
  expect(stores.files?.has('moon.json')).toBe(false);
  state.online = true;
  await reconcileKept(session, inputs);
  expect(stores.files?.get('moon.json')).toMatchObject({ dirty: false });
  expect(onRead).toHaveBeenCalledTimes(2);
});

test('a keep returns Undo after its local commit while its fetch is still pending', async () => {
  const { inputs, fetchPdf } = setup();
  const session = openFixtureLibrary();
  const response = Promise.withResolvers<Response>();
  fetchPdf.mockReturnValueOnce(response.promise);
  try {
    const pending = keepPdf(session, inputs, paper);
    const action = await Promise.race([pending, new Promise<undefined>(resolve => setTimeout(resolve, 50))]);
    expect(action).toBeDefined();
    expect((await keptPdfState(session, inputs, paper)).pending).toBe(true);
    expect(await action?.undo()).toBe(true);
  } finally {
    response.resolve(new Response(pdf));
  }
});

test('Undo of a manual keep still owns the copy after its download commits', async () => {
  const { inputs } = setup();
  const session = openFixtureLibrary();
  const action = await keepPdf(session, inputs, paper);
  await reconcileKept(session, inputs);
  expect(await (await keptPdfState(session, inputs, paper)).blob?.text()).toBe(pdf);
  expect(await action?.undo()).toBe(true);
  expect((await keptPdfState(session, inputs, paper)).blob).toBeNull();
});

test('stale membership in a deleted list leaves a manual copy removable', async () => {
  const { inputs, state } = setup();
  const session = openFixtureLibrary();
  await keepPdf(session, inputs, paper);
  const row = { name: 'Moons', names: ['Moons'], created: '', at: '', interest: null, deleted: true };
  const snapshot = { ...state, lists: { moons: row } };
  inputs.current = () => snapshot;
  const listed = { ...paper, lists: ['Moons'] };
  state.papers.set(paper.id, listed);
  expect((await keptPdfState(session, inputs, listed)).action).toBe('Remove from this device');
});

test.each([['./moon.pdf', 'https://scout.test/scout-next/moon.pdf'],
  ['//outside.test/moon.pdf', null]] as const)('handles the source %s under the Classic origin rule', async (src, accepted) => {
  const { inputs, state, fetchPdf } = setup();
  const session = openFixtureLibrary();
  const candidate = { ...paper, src, starred: true };
  state.papers.set(paper.id, candidate);
  await reconcileKept(session, inputs);
  expect(fetchPdf.mock.calls.map(([url]) => url)).toEqual(accepted ? [accepted] : []);
});
