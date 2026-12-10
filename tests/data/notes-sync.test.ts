import { afterEach, expect, test, vi } from 'vitest';
import { fixtureGit } from '../../src/data/fixture-git';
import { readNotesIndex, readPaperNotes } from '../../src/data/formats/notes';
import { githubReader, type GitHubRequest } from '../../src/data/github';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { flushNotes, loadNotesFile } from '../../src/data/notes-sync';
import { writePinned } from '../../src/data/pinned-write';
import { openReaderNotes } from '../../src/data/reader-notes';
import { createVault, decryptJson, encryptJson, unlockVault } from '../../src/data/vault';
import { openDatabase } from '../../src/platform/database';

const stores = {
  scholar_notes: new Map<string, unknown>(),
  scholar_upload_state: new Map<string, unknown>(),
};

vi.mock('../../src/platform/database', () => ({
  openDatabase: (name: keyof typeof stores) => Promise.resolve({ name, close() {} }),
  databaseTransaction: (
    db: { name: keyof typeof stores }, _names: string[], _mode: IDBTransactionMode,
    work: (transaction: object) => { result: unknown } | undefined, signal: AbortSignal,
  ) => {
    signal.throwIfAborted();
    const files = stores[db.name];
    const events: (() => void)[] = [];
    const result = work({ objectStore: () => ({
      openCursor() {
        const entries = files.entries();
        const request = { result: null as { key: string; value: unknown; continue(): void } | null, onsuccess() {} };
        const next = () => {
          const { value } = entries.next();
          request.result = value ? { key: value[0], value: value[1], continue: () => { events.push(next); } } : null;
          request.onsuccess();
        };
        events.push(next);
        return request;
      },
      get(name: string) {
        const request = { result: structuredClone(files.get(name)), onsuccess() {} };
        events.push(() => { request.onsuccess(); });
        return request;
      },
      put(value: unknown, name: string) { files.set(name, structuredClone(value)); },
    }) });
    for (const event of events) event();
    return Promise.resolve(result?.result);
  },
}));

vi.mock('../../src/platform/storage', () => ({
  withStorageLock: (_name: string, { signal }: LockOptions, work: () => Promise<unknown>) => {
    signal?.throwIfAborted();
    return work();
  },
}));

const folder = 'annotations/';
const paper = 'synthetic-001.json';
const index = '_index.json';
const upload = 'up-0123456789ab';
const state = 'upload-state-' + upload + '.json';
const at = '2001-02-03T00:00:00.000Z';
const meta = {
  v: 1, kdf: 'PBKDF2-SHA256', iter: 600000, salt: 'C0nde8RVel19KKb1j9E5Bg==',
  check: { v: 1, iv: 'UAu1x5Li8ChYj/vc', ct: '8RbfEATXm44DogasBa9sUlN+nHAISEuI1EhSne6/OzDC9w==', updated: at },
  updated: at,
};
const key = await unlockVault(meta, 'example-passphrase');
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const notes = (...ids: string[]) => ({
  v: 1, id: 'synthetic-001', entries: ids.map((id, day) => ({
    id, text: id, created: '2001-02-0' + String(day + 3), updated: at,
  })), annos: [], ink: [], deleted: {},
});
const counts = (papers: Record<string, { g: number; updated: string }>) => ({ v: 1 as const, papers, colors: {} });

async function history(files: Record<string, object> = {}, metadata: object | null = meta) {
  const contents: Record<string, string> = {};
  if (metadata) contents[folder + '_vault.json'] = JSON.stringify(metadata);
  for (const [name, value] of Object.entries(files)) {
    contents[folder + name] = JSON.stringify(await encryptJson(key, value));
  }
  const git = fixtureGit(contents);
  const generation = new AbortController();
  const library = new AbortController();
  const reader = githubReader(git, target.repo, target.branch, library.signal);
  const initial = await reader.head();
  const reads: [string, string | null][] = [];
  const parents: unknown[] = [];
  let patches = 0;

  function transport(hook?: (route: string, response: Response, method?: string) => Response | undefined | Promise<void>): GitHubRequest {
    return async (url, init) => {
      const path = new URL(url);
      const route = path.pathname.slice(('/repos/' + target.repo).length);
      if (route.startsWith('/contents/')) reads.push([route.slice(10), path.searchParams.get('ref')]);
      if (init?.method === 'POST' && route === '/git/commits' && typeof init.body === 'string') {
        const body: unknown = JSON.parse(init.body);
        parents.push(isRecord(body) ? body.parents : undefined);
      }
      if (init?.method === 'PATCH') patches++;
      const response = await git(url, init);
      return await hook?.(route, response, init?.method) ?? response;
    };
  }

  const run = (hook?: Parameters<typeof transport>[0]) =>
    flushNotes({ key, meta, generation, signal: library.signal, target, request: transport(hook) });
  const open = (id: string, wrap?: (send: GitHubRequest) => GitHubRequest) =>
    openReaderNotes(openFixtureLibrary(wrap ? wrap(git) : git), { key, meta, generation }, id);

  async function compete(name: string, content: string) {
    await writePinned({
      target, signal: library.signal, message: 'Competing fixture save', maxAttempts: 1,
      checkOwnership() {}, acknowledge() {}, baseline: null, local: null,
      merge: () => Promise.resolve([{ path: folder + name, content }]),
      confirms: () => Promise.resolve(false),
    }, git);
    return reader.head();
  }

  async function read(name: string) {
    const file = await reader.readAt(await reader.head(), folder + name);
    if (!file?.text) throw new Error('Missing fixture file ' + name);
    return decryptJson(key, JSON.parse(file.text));
  }

  return { initial, generation, reader, reads, parents, run, open, compete, read, patches: () => patches };
}

async function dirty(name: string, value: object, store = stores.scholar_notes) {
  const env = await encryptJson(key, value);
  store.set(name, { env, dirty: true, sha: null, base: at });
}

afterEach(() => {
  stores.scholar_notes.clear();
  stores.scholar_upload_state.clear();
  vi.useRealTimers();
});

test.each(['/contents/' + folder + paper, '/git/ref/heads/main'])(
  'preserves both edits when the branch moves after %s', async (trigger) => {
    const base = notes('a');
    const { initial, reads, parents, run, compete, reader, read } = await history({ [paper]: base });
    await dirty(paper, notes('a', 'mine'));
    const theirs = notes('a', 'theirs');
    theirs.entries[1] = { id: 'theirs', text: 'theirs', created: '2001-02-05', updated: at };
    let competitor: string | undefined;
    await run(async (route) => {
      if (route === trigger && !competitor) competitor = await compete(paper, JSON.stringify(await encryptJson(key, theirs)));
    });

    expect(competitor).toMatch(/^[0-9a-f]{40}$/);
    expect(reads).toEqual([initial, competitor].flatMap(head =>
      ['_vault.json', index, paper].map(name => [folder + name, head])));
    expect(parents).toEqual([[initial], [competitor]]);
    expect(await reader.head()).not.toBe(competitor);
    expect(await read(paper)).toMatchObject({ entries: [{ id: 'a' }, { id: 'mine' }, { id: 'theirs' }] });
    expect(await read(index)).toMatchObject({ papers: { 'synthetic-001': { g: 3 } } });
    expect(stores.scholar_notes.get(paper)).toMatchObject({ dirty: false });
  },
);

test('preserves a competing index-only edit to another paper', async () => {
  const { run, read, compete } = await history({ [index]: counts({}) });
  const mine = { g: 2, updated: at };
  const theirs = { g: 1, updated: at };
  await dirty(index, counts({ 'synthetic-001': mine }));
  let raced = false;
  const remoteReading = { 'synthetic-002': { pos: 7, pages: 9, at, dev: 'iPad' } };
  const acknowledged = await run(async (route) => {
    if (route !== '/contents/' + folder + index || raced) return;
    raced = true;
    await compete(index, JSON.stringify(await encryptJson(key, { ...counts({ 'synthetic-002': theirs }), reading: remoteReading })));
  });
  expect(acknowledged).toMatchObject({ papers: { 'synthetic-001': mine, 'synthetic-002': theirs }, reading: remoteReading });
  expect(await read(index)).toEqual(acknowledged);
});

test('stops after four conflicts and retries the pending note after 30 seconds', async () => {
  vi.useFakeTimers();
  const { run, parents, compete, reader, generation } = await history({ [paper]: notes('a') });
  await dirty(paper, notes('a', 'mine'));
  let competitor: string | undefined;
  await expect(run(async (route) => {
    if (route === '/contents/' + folder + paper) {
      competitor = await compete(paper, JSON.stringify(await encryptJson(key, notes('a'))));
    }
  })).rejects.toThrow();
  expect(parents).toHaveLength(4);
  expect(await reader.head()).toBe(competitor);
  expect(stores.scholar_notes.get(paper)).toMatchObject({ dirty: true });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(parents).toHaveLength(4);
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => { expect(parents).toHaveLength(8); });
  generation.abort();
});

test('joins upload features at the pinned head and marks the upload clean', async () => {
  const base = { v: 1, id: 'upload-state-' + upload, upload };
  const { initial, reads, read, run } = await history({
    [state]: { ...base, state: { review: { done: true, doneAt: at } } },
  });
  await dirty(state, { ...base, state: { review: { read: true, readAt: at } } }, stores.scholar_upload_state);
  await run();
  expect(reads).toContainEqual([folder + state, initial]);
  expect(await read(state)).toMatchObject({ state: { review: { done: true, read: true } } });
  expect(stores.scholar_upload_state.get(state)).toMatchObject({ dirty: false });
});

test('a merged upload removal strips its feature copies from the paper notes', async () => {
  const base = { v: 1, id: 'upload-state-' + upload, upload };
  const name = upload + '.json';
  const { read, run } = await history({ [state]: { ...base, removed: at } });
  await dirty(state, { ...base, state: { review: { read: true, readAt: at } } }, stores.scholar_upload_state);
  await dirty(name, { ...notes(), id: upload, uploadBrief: { at, title: 'Example upload' } });
  await run();
  expect(await read(state)).toEqual({ ...base, removed: at });
  expect(await read(name)).not.toHaveProperty('uploadBrief');
});

test('keeps a second paper and index edit dirty after a lost success and a later commit', async () => {
  const { run, read, compete, patches } = await history();
  await dirty(paper, notes('mine'));
  const sentIndex = counts({ 'synthetic-001': { g: 1, updated: at } });
  await dirty(index, sentIndex);
  const laterIndex = counts({ 'synthetic-001': { g: 2, updated: at } });
  await run(async (_route, response, method) => {
    if (method !== 'PATCH' || !response.ok) return;
    await dirty(paper, notes('mine', 'later'));
    await dirty(index, laterIndex);
    await compete('synthetic-002.json', JSON.stringify(await encryptJson(key, { ...notes('other'), id: 'synthetic-002' })));
    throw new TypeError('Lost fixture response');
  });
  expect(patches()).toBe(1);
  expect(await read(paper)).toMatchObject({ entries: [{ id: 'mine' }] });
  for (const [name, value] of [[paper, notes('mine', 'later')], [index, laterIndex]] as const) {
    const record = stores.scholar_notes.get(name);
    expect(record).toMatchObject({ dirty: true, base: null });
    if (!isRecord(record)) throw new Error('Missing later edit');
    expect(await decryptJson(key, record.env)).toEqual(value);
  }
  await run();
  expect(await read(index)).toMatchObject({ papers: { 'synthetic-001': { g: 2 } } });
});

test.each(['deleted', 'changed salt', 'offline'])('checks the vault when the metadata is %s', async (change) => {
  const metadata = change === 'deleted' ? null : change === 'changed salt'
    ? (await createVault('example-replacement-passphrase')).metadata : meta;
  const { run, generation, patches } = await history({}, metadata);
  await dirty(paper, notes('mine'));
  await expect(run(route => {
    if (route === '/contents/' + folder + '_vault.json' && change === 'offline') throw new TypeError('Offline');
  })).rejects.toThrow();
  expect(generation.signal.aborted).toBe(change !== 'offline');
  expect(patches()).toBe(0);
  if (change === 'offline') expect(stores.scholar_notes.get(paper)).toMatchObject({ dirty: true });
  generation.abort();
});

test.each(['permission', 'lock'])('stops publication or acknowledgement after %s loss', async (kind) => {
  const { run, patches, generation } = await history();
  await dirty(paper, notes('mine'));
  await expect(run((route, _response, method) => {
    if (kind === 'permission' && method === 'POST' && route === '/git/commits') {
      return new Response(null, { status: 403 });
    }
    if (kind === 'lock' && method === 'PATCH') generation.abort(new Error('Vault locked'));
  })).rejects.toThrow();
  expect(patches()).toBe(kind === 'lock' ? 1 : 0);
  expect(stores.scholar_notes.get(paper)).toMatchObject({ dirty: true });
});

test.each([{ text: 'stale replacement' }, null])('rejects a stale note change (%j)', async fields => {
  const before = notes('a');
  const { open, compete, read } = await history({ [paper]: before });
  const reader = open(before.id);
  const [baseline] = (await reader.read()).entries;
  if (!baseline) throw new Error('Missing fixture note');
  const newer = { ...baseline, text: 'newer text', updated: '2001-02-04T00:00:00.000Z' };
  await compete(paper, JSON.stringify(await encryptJson(key, { ...before, entries: [newer] })));
  expect((await reader.edit({ collection: 'entries', itemId: baseline.id, baseline, fields })).local).toBe('unchanged');
  expect(await read(paper)).toMatchObject({ entries: [newer], deleted: {} });
});

test('a stale untouched field does not overwrite the latest value', async () => {
  const before = notes('a');
  const { open, compete, read } = await history({ [paper]: before });
  const reader = open(before.id);
  const [baseline] = (await reader.read()).entries;
  if (!baseline) throw new Error('Missing fixture note');
  await compete(paper, JSON.stringify(await encryptJson(key, {
    ...before, entries: [{ ...baseline, text: 'newer text', updated: '2001-02-04T00:00:00.000Z' }],
  })));
  const saved = await reader.edit({ collection: 'entries', itemId: baseline.id, baseline,
    fields: { text: baseline.text, label: 'new label' } });
  expect(await saved.sync).toBe('synced');
  expect(await read(paper)).toMatchObject({ entries: [{ text: 'newer text', label: 'new label' }] });
});

test('staging a late edit to a removed upload leaves no live local note or count', async () => {
  vi.useFakeTimers();
  const name = upload + '.json';
  const { open, generation } = await history({ [index]: { ...counts({}), uploads: { [upload]: { deleted: true } } } });
  const reader = open(upload, send => (url, init) =>
    init?.method === 'PATCH' ? Promise.resolve(new Response(null, { status: 409 })) : send(url, init));
  const result = await reader.edit({ collection: 'entries', itemId: 'late', baseline: null, fields: { text: 'Late' } });
  expect(await result.sync).toBe('pending');
  const row = stores.scholar_notes.get(name);
  const staged = readPaperNotes(name, await decryptJson(key, isRecord(row) ? row.env : undefined));
  expect(staged.entries).toEqual([]);
  expect(staged.deleted.late).toBeTypeOf('string');
  const indexRow = stores.scholar_notes.get(index);
  expect(await decryptJson(key, isRecord(indexRow) ? indexRow.env : undefined)).toMatchObject({ papers: { [upload]: { g: 0 } } });
  generation.abort();
});

test('a removal sidecar arriving at the pinned head tombstones pending upload notes', async () => {
  const name = upload + '.json';
  const { compete, read, run } = await history();
  await dirty(name, { ...notes('pending'), id: upload });
  let moved = false;
  await run(async (route) => {
    if (route !== '/contents/' + folder + name || moved) return;
    moved = true;
    await compete(state, JSON.stringify(await encryptJson(key, { v: 1, id: state.slice(0, -5), upload, removed: at })));
  });
  const published = readPaperNotes(name, await read(name));
  expect(published.entries).toEqual([]);
  expect(published.deleted.pending).toBeTypeOf('string');
  expect(await read(index)).toMatchObject({ papers: { [upload]: { h: 0, c: 0, g: 0, d: 0 } } });
});

test('color Undo preserves an earlier remote label and replays another pending rename', async () => {
  vi.useFakeTimers();
  vi.setSystemTime('2001-02-05T00:00:00.000Z');
  const initial = { ...counts({}), colors: { red: 'Red', blue: 'Blue', green: 'Green' }, colorsUpdated: at };
  const { open, compete, read, generation } = await history({ [index]: initial });
  let offline = true;
  const reader = open('synthetic-001', send => (url, init) =>
    offline && init?.method === 'PATCH' ? Promise.resolve(new Response(null, { status: 409 })) : send(url, init));
  const red = await reader.updateIndex({ colors: { red: 'Local red' } });
  expect(await red.sync).toBe('pending');
  const green = await reader.updateIndex({ colors: { green: 'Local green' } });
  expect(await green.sync).toBe('pending');
  await compete(index, JSON.stringify(await encryptJson(key, {
    ...initial, colors: { ...initial.colors, blue: 'Remote blue' }, colorsUpdated: '2001-02-04T00:00:00.000Z',
  })));
  offline = false;
  expect(await (await reader.undo(red.operationId)).sync).toBe('synced');
  expect(await read(index)).toMatchObject({ colors: { red: 'Red', blue: 'Remote blue', green: 'Local green' } });
  generation.abort();
});

test('deleting the last citation tombstones its anchor and Undo clears both tombstones', async () => {
  const before = notes('a', 'b');
  const [first, second] = before.entries;
  const anchor = { id: 'ref', kind: 'ref', quote: 'Fixture', page: 1, rects: [[0, 0, 0.1, 0.1]] };
  const shared = { ...anchor, id: 'shared' };
  const { open, read } = await history({ [paper]: {
    ...before, entries: [{ ...first, text: '[[cite:ref p.1 "Fixture"]] [[cite:shared p.1 "Fixture"]]' },
      { ...second, text: '[[cite:shared p.1 "Fixture"]]' }], annos: [anchor, shared],
  } });
  const reader = open(before.id);
  const [baseline] = (await reader.read()).entries;
  if (!baseline) throw new Error('Missing fixture note');
  const result = await reader.edit({ collection: 'entries', itemId: baseline.id, baseline, fields: null });
  await result.sync;
  const deleted = readPaperNotes(paper, await read(paper));
  expect(deleted.annos).toEqual([shared]);
  expect(Object.keys(deleted.deleted).sort()).toEqual(['a', 'ref']);
  await (await reader.undo(result.operationId)).sync;
  const after = await read(paper);
  expect(after).toMatchObject({ entries: [{ id: 'a' }, { id: 'b' }], annos: [shared, anchor], deleted: {} });
  expect(isRecord(after) && after.deleted).toEqual({});
});

test('a malformed remote revision falls back to the validated clean local copy', async () => {
  vi.useFakeTimers();
  const before = notes('a');
  const { open, compete, generation } = await history({ [paper]: before });
  const reader = open(before.id);
  const cached = await reader.read();
  await compete(paper, '{"iv":"invalid"}');
  expect(await reader.read()).toEqual(cached);
  const [baseline] = cached.entries;
  if (!baseline) throw new Error('Missing fixture note');
  const saved = await reader.edit({ collection: 'entries', itemId: baseline.id, baseline, fields: { text: 'Pending' } });
  expect(saved.local).toBe('saved');
  expect(await saved.sync).toBe('pending');
  generation.abort();
});

test('a first list index fetch remains available offline', async () => {
  const { generation, reader, initial } = await history({ [index]: counts({ 'synthetic-001': { g: 1, updated: at } }) });
  const { signal } = generation;
  const db = await openDatabase('scholar_notes', signal);
  const options = { key, signal, validate: readNotesIndex, empty: counts({}) };
  await loadNotesFile(db, reader, index, options, { kind: 'list', head: initial });
  vi.spyOn(reader, 'head').mockRejectedValueOnce(new Error('Fixture offline'));
  const { value } = await loadNotesFile(db, reader, index, options, { kind: 'list' });
  expect(value.papers).toEqual({ 'synthetic-001': { g: 1, updated: at } });
});

test('a list index read returns the dirty edit that lands during its fetch', async () => {
  const { generation, reader, initial } = await history({ [index]: counts({ 'synthetic-001': { g: 1, updated: at } }) });
  const { signal } = generation;
  const db = await openDatabase('scholar_notes', signal);
  const readAt = reader.readAt;
  vi.spyOn(reader, 'readAt').mockImplementationOnce(async (head, path) => {
    const remote = await readAt(head, path);
    await dirty(index, counts({ 'synthetic-002': { g: 2, updated: at } }));
    return remote;
  });
  const { value } = await loadNotesFile(db, reader, index, {
    key, signal, validate: readNotesIndex, empty: counts({}),
  }, { kind: 'list', head: initial });
  expect(value.papers).toEqual({ 'synthetic-002': { g: 2, updated: at } });
});

test('serves a clean cached note while its remote revalidation is in flight', async () => {
  const before = notes('a');
  const { open, generation } = await history({ [paper]: before });
  let delay = false;
  const requested = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const reader = open(before.id, send => async (url, init) => {
    if (delay && url.includes('/contents/' + folder + paper)) {
      requested.resolve(undefined);
      await release.promise;
    }
    return send(url, init);
  });
  const cached = await reader.read();
  delay = true;
  const reading = reader.read();
  await requested.promise;
  try {
    expect(await Promise.race([reading, Promise.resolve(null)])).toEqual(cached);
  } finally {
    release.resolve(undefined);
    generation.abort();
  }
});

test('uses the read clock once for each unstamped legacy ciphertext', async () => {
  vi.useFakeTimers();
  vi.setSystemTime('2001-02-03T00:00:00.000Z');
  const { open } = await history({ [paper]: { ...notes(), notes: 'Legacy' } });
  vi.setSystemTime('2001-02-04T00:00:00.000Z');
  const reader = open('synthetic-001');
  const first = await reader.read();
  expect(first.entries[0]?.created).toBe('2001-02-04T00:00:00.000Z');
  vi.setSystemTime('2001-02-05T00:00:00.000Z');
  expect(await reader.read()).toEqual(first);
});

test('retrying an already staged add reports pending until its push succeeds', async () => {
  vi.useFakeTimers();
  const { open, generation } = await history();
  let offline = true;
  const reader = open('synthetic-001', send => (url, init) =>
    offline && init?.method === 'PATCH' ? Promise.resolve(new Response(null, { status: 409 })) : send(url, init));
  const add = { collection: 'entries', itemId: 'a', baseline: null, fields: { text: 'New note' } } as const;
  expect(await (await reader.edit(add)).sync).toBe('pending');
  const retry = await reader.edit(add);
  expect(retry.local).toBe('unchanged');
  expect(await retry.sync).toBe('pending');
  offline = false;
  expect(await (await reader.edit(add)).sync).toBe('synced');
  expect((await reader.read()).entries.map(item => item.id)).toEqual(['a']);
  generation.abort();
});
