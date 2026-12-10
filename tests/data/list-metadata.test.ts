import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { type Paper } from '../../src/data/catalog';
import { fixtureGit } from '../../src/data/fixture-git';
import { readListDefinitions, readingListsPath } from '../../src/data/formats/lists';
import { type GitHubRequest } from '../../src/data/github';
import { isRecord } from '../../src/data/json';
import { openFixtureLibrary } from '../../src/data/library';
import { openListMetadata } from '../../src/data/list-metadata';
import { writePinned } from '../../src/data/pinned-write';
import { createVault, decryptJson, encryptJson } from '../../src/data/vault';
import { databaseTransaction, openDatabase } from '../../src/platform/database';
import { readStorage, writeStorage } from '../../src/platform/storage';

const created = '2001-01-01';
const at = '2001-02-01T00:00:00.000Z';
const later = '2001-03-01T00:00:00.000Z';
const metaKey = 'scholar_list_meta_v1';
const evidenceKey = 'scholar_list_evidence_v1';
const index = '_index.json';
const indexPath = 'annotations/' + index;
const vaultPath = 'annotations/_vault.json';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const inBrowser = typeof indexedDB !== 'undefined';
const paper: Paper = { id: 'example-paper', title: 'A folded moon', date_found: created, user_lists: 'Models' };

beforeEach(() => {
  if (inBrowser) {
    localStorage.clear();
    return;
  }
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _options: LockOptions, work: () => unknown) => work() } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function definitions(lists: Record<string, Partial<ReturnType<typeof readListDefinitions>[string]>>) {
  return JSON.stringify({ schema: 1, lists: Object.fromEntries(Object.entries(lists).map(([id, row]) => [id, {
    name: 'Models', names: ['Models'], created, at, interest: null, deleted: false, ...row,
  }])) });
}

async function open(git: GitHubRequest, papers: Paper[] = [], vault?: Parameters<typeof openListMetadata>[2]) {
  const session = openFixtureLibrary(git);
  const head = await session.head();
  const file = await session.readAt(head, readingListsPath);
  return { session, ...await openListMetadata(session, { head, papers, lists: readListDefinitions(file?.text ?? null) }, vault) };
}

async function replace(git: GitHubRequest, path: string, content: string) {
  await writePinned({
    target, signal: new AbortController().signal, maxAttempts: 1, message: 'Competing fixture save',
    checkOwnership() {}, acknowledge() {}, baseline: null, local: null,
    merge: () => Promise.resolve([{ path, content }]), confirms: () => Promise.resolve(false),
  }, git);
}

test('lists-definitions resolves a legacy membership and an empty owner definition', async () => {
  const { listMetadata } = await open(fixtureGit({ [readingListsPath]: definitions({ 'list-empty': {
    name: 'Empty', names: ['Empty'],
  } }) }), [paper, { ...paper, id: 'hidden', is_hidden: 'true', date_found: later }]);
  expect(listMetadata('Models')).toMatchObject({ id: null, name: 'Models', created, updated: later });
  expect(listMetadata('Empty')).toMatchObject({ id: 'list-empty', names: ['Empty'], added: {}, created, updated: at });
});

test.each([true, false])('adopts a legacy list with a valid creation date when a dated member exists: %s', async (dated) => {
  vi.setSystemTime(later);
  const { session, listMetadata, updateListMetadata } = await open(fixtureGit({}), [
    { ...paper, date_found: 'unknown' }, ...(dated ? [{ ...paper, id: 'example-dated' }] : []),
  ]);
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  if (dated) expect(list.updated).toBe(created);
  await updateListMetadata(list, {});
  const file = await session.readAt(await session.head(), readingListsPath);
  expect(Object.values(readListDefinitions(file?.text ?? null))).toMatchObject([{ created: dated ? created : later }]);
});

test('lists-reading-name displays Reading list and resolves its stored name without adopting machine lanes', async () => {
  const { session, listMetadata, updateListMetadata } = await open(fixtureGit({}), [
    { ...paper, user_lists: 'To read|Starting set|Near misses|Random picks' },
  ]);
  for (const name of ['To read', 'Reading list']) {
    expect(listMetadata(name)).toMatchObject({ id: 'to-read', name: 'To read', label: 'Reading list' });
  }
  for (const lane of ['Starting set', 'Near misses', 'Random picks']) expect(listMetadata(lane)).toBeNull();
  const reading = listMetadata('Reading list');
  if (!reading) throw new Error('Missing Reading list');
  await updateListMetadata(reading, { added: { 'example-paper': at } });
  const owner = await session.readAt(await session.head(), readingListsPath);
  expect(Object.values(readListDefinitions(owner?.text ?? null))).toMatchObject([{ name: 'To read', names: ['To read'] }]);
});

test('lists-definitions does not resolve a tombstoned request ID through its restored name', async () => {
  const text = definitions({
    'list-old': { deleted: true, names: ['Models', 'Old models'] }, 'list-restored': { restores: 'list-old' },
  });
  const { listMetadata } = await open(fixtureGit({ [readingListsPath]: text }), [paper]);
  expect(listMetadata('Models')?.id).toBe('list-restored');
  expect(listMetadata('Models', 'list-old')).toBeNull();
  expect(listMetadata('Old models')).toBeNull();
});

test('lists-definitions clears a vanished legacy destination even when local dates remain', async () => {
  writeStorage('local', metaKey, { Models: { created, at } });
  writeStorage('local', evidenceKey, { Models: { filled: true, gone: false } });
  const { listMetadata } = await open(fixtureGit({}));
  expect(listMetadata('Models')).toBeNull();
  expect(readStorage('local', evidenceKey)).toEqual({ Models: { filled: false, gone: true } });
});

test.each([false, true])('lists-definitions two legacy adoptions share an ID when the second changes interests: %s', async (changeInterests) => {
  const git = fixtureGit({});
  const session = openFixtureLibrary(git);
  const catalog = { head: await session.head(), lists: readListDefinitions(null), papers: [paper] };
  const first = await openListMetadata(session, catalog);
  const second = await openListMetadata(session, catalog);
  const legacy = first.listMetadata('Models');
  const otherLegacy = second.listMetadata('Models');
  if (!legacy || !otherLegacy) throw new Error('Missing legacy list');
  const winner = await first.updateListMetadata(legacy, { interests: ['Folds', 'Paper'] });
  writeStorage('local', metaKey, {});
  const adopted = await second.updateListMetadata(otherLegacy, changeInterests ? { interests: ['Models'] } : {});
  expect(adopted?.id).toBe(winner?.id);
  expect(adopted?.id).toMatch(/^list-[\da-f-]{36}$/);
  const persisted = await session.readAt(await session.head(), readingListsPath);
  expect(Object.keys(readListDefinitions(persisted?.text ?? null))).toEqual([winner?.id]);
  expect(readStorage('local', metaKey)).toMatchObject({ Models: { interests: changeInterests ? ['Models'] : ['Folds', 'Paper'] } });
});

test('lists-definitions rejects a captured edit when its list is tombstoned before publication', async () => {
  const git = fixtureGit({ [readingListsPath]: definitions({ 'list-old': {} }) });
  const { session, listMetadata, updateListMetadata } = await open(git);
  const captured = listMetadata('Models');
  if (!captured) throw new Error('Missing list');
  await replace(git, readingListsPath, definitions({ 'list-old': { deleted: true }, 'list-restored': { restores: 'list-old' } }));
  const head = await session.head();
  await expect(updateListMetadata(captured, { interests: ['Paper'] })).rejects.toThrow('List is no longer available');
  expect(await session.head()).toBe(head);
});

test('lists-interest-mixed honors a changed scalar until an older writer agrees with the full set', async () => {
  const git = fixtureGit({ [readingListsPath]: definitions({ 'list-models': { interest: 'Folds', interests: ['Folds', 'Paper'] } }) });
  const { listMetadata } = await open(git);
  expect(listMetadata('Models')?.interests).toEqual(['Folds', 'Paper']);
  await replace(git, readingListsPath, definitions({ 'list-models': { interest: 'Paper', interests: ['Folds', 'Paper'] } }));
  expect((await open(git)).listMetadata('Models')?.interests).toEqual(['Paper']);
  await replace(git, readingListsPath, definitions({ 'list-models': { interest: 'Folds', interests: ['Folds', 'Paper'] } }));
  expect((await open(git)).listMetadata('Models')?.interests).toEqual(['Folds', 'Paper']);
});

test('lists-time-and-exclusions keeps own keys, original dates on Undo and list-local exclusions', async () => {
  writeStorage('local', metaKey, { ['__proto__']: { created, at, added: { constructor: at } }, Models: { at, notFor: ['different'] } });
  const { listMetadata, updateListMetadata } = await open(fixtureGit({}), [paper, { ...paper, id: 'constructor', user_lists: '__proto__' }]);
  const list = listMetadata('__proto__');
  if (!list) throw new Error('Missing prototype-named list');
  const removed = await updateListMetadata(list, { added: { constructor: null }, notFor: new Map([['example-paper', true]]) });
  if (!removed) throw new Error('Missing metadata after removal');
  expect(removed.added).toEqual({});
  const restored = await updateListMetadata(removed, { added: { constructor: at } });
  expect(restored).toMatchObject({ created, added: { constructor: at }, notFor: ['example-paper'] });
  expect(listMetadata('Models')?.notFor).toEqual(['different']);
  const local = readStorage('local', metaKey);
  expect(isRecord(local) && Object.hasOwn(local, '__proto__')).toBe(true);
});

test('restoring an undated member keeps the metadata map readable', async () => {
  writeStorage('local', metaKey, { Other: { created, at, added: { existing: at }, notFor: ['ignored'] } });
  const { listMetadata, updateListMetadata } = await open(fixtureGit({}), [paper]);
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  await updateListMetadata(list, { added: { 'example-paper': '' } });
  expect(readStorage('local', metaKey)).toMatchObject({
    Models: { added: {} }, Other: { added: { existing: at }, notFor: ['ignored'] },
  });
});

test('records an offline dismissal without publishing an unchanged definition', async () => {
  const git = fixtureGit({ [readingListsPath]: definitions({ 'list-models': {} }) });
  let offline = false;
  const { listMetadata, updateListMetadata } = await open((url, init) => {
    if (offline) return Promise.reject(new Error('Offline'));
    return git(url, init);
  });
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing list');
  offline = true;
  await updateListMetadata(list, { notFor: new Map([['example-paper', true]]) });
  expect(readStorage('local', metaKey)).toMatchObject({ Models: { notFor: ['example-paper'] } });
});

test('keeps a local edit when publishing its new definition fails', async () => {
  const git = fixtureGit({});
  const { listMetadata, updateListMetadata } = await open((url, init) =>
    init?.method === 'POST' ? Promise.reject(new Error('Offline')) : git(url, init), [paper]);
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  await expect(updateListMetadata(list, { notFor: new Map([['example-paper', true]]) })).rejects.toThrow('Offline');
  expect(readStorage('local', metaKey)).toMatchObject({ Models: { notFor: ['example-paper'] } });
});

test('legacy adoption carries all existing interests into the locked owner definition', async () => {
  writeStorage('local', metaKey, { Models: { created, at, interest: 'Folds', interests: ['Folds', 'Paper'] } });
  const git = fixtureGit({});
  const { listMetadata, updateListMetadata } = await open(git, [paper]);
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  await updateListMetadata(list, { notFor: new Map([['example-paper', true]]) });
  if (inBrowser) localStorage.clear();
  else writeStorage('local', metaKey, {});
  expect((await open(git)).listMetadata('Models')?.interests).toEqual(['Folds', 'Paper']);
});

test('lists-definitions saves the owner row with the fixture notes locked', async () => {
  const git = fixtureGit({ [indexPath]: 'unopened ciphertext' });
  const { session, listMetadata, updateListMetadata } = await open(git, [paper]);
  const legacy = listMetadata('Models');
  if (!legacy) throw new Error('Missing legacy list');
  const saved = await updateListMetadata(legacy, { interests: ['Paper', 'Folds'] });
  const head = await session.head();
  const rows = readListDefinitions((await session.readAt(head, readingListsPath))?.text ?? null);
  expect(rows[saved?.id ?? '']).toMatchObject({ name: 'Models', names: ['Models'], created, interest: 'Paper', interests: ['Paper', 'Folds'] });
  expect((await session.readAt(head, indexPath))?.text).toBe('unopened ciphertext');
});

test.skipIf(!inBrowser)('lists-definitions updates only the encrypted index and merges a concurrent note edit', async () => {
  const { key, metadata } = await createVault('example vault');
  const before = {
    v: 1, papers: {}, colors: { orange: 'Try next' }, reading: { 'example-paper': { pos: 2, at } },
    uploads: { 'up-0123456789ab': { title: 'Example upload', updated: at } },
    lists: { Other: { created, at }, Models: { created, at, extra: 'fixture list field' } },
  };
  const after = { ...before, papers: { 'example-paper': { g: 1, updated: later } } };
  const envelope = { ...await encryptJson(key, before), updated: at };
  const git = fixtureGit({ [vaultPath]: JSON.stringify(metadata), [indexPath]: JSON.stringify(envelope),
    'annotations/example-paper.json': 'unchanged encrypted note fixture',
  });
  const db = await openDatabase('scholar_notes');
  try {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').put({
      env: envelope, base: envelope.updated, dirty: false, sha: null,
    }, index));
    let raced = false;
    const { session, listMetadata, updateListMetadata } = await open(async (url, init) => {
      const response = await git(url, init);
      if (!raced && init?.method === 'POST' && url.endsWith('/git/trees') && typeof init.body === 'string' && init.body.includes(indexPath)) {
        expect(JSON.parse(init.body)).toMatchObject({ tree: [{ path: indexPath }] });
        raced = true;
        await replace(git, indexPath, JSON.stringify({ ...await encryptJson(key, after), updated: later }));
      }
      return response;
    }, [paper], { key, meta: metadata, generation: new AbortController() });
    const list = listMetadata('Models');
    if (!list) throw new Error('Missing legacy list');
    await updateListMetadata(list, { added: { 'example-paper': at }, notFor: new Map([['different', true]]) });
    const head = await session.head();
    const file = await session.readAt(head, indexPath);
    expect(raced).toBe(true);
    expect(await decryptJson(key, JSON.parse(file?.text ?? 'null'))).toMatchObject({
      ...after, lists: { Other: { created, at }, Models: {
        created, extra: 'fixture list field', added: { 'example-paper': at }, notFor: ['different'],
      } },
    });
    expect((await session.readAt(head, 'annotations/example-paper.json'))?.text).toBe('unchanged encrypted note fixture');
    expect(await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(index))).toMatchObject({ dirty: false });
  } finally {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').clear());
    db.close();
  }
});

test.skipIf(!inBrowser).each([false, true])('uses the newer remote index unless the cached index is dirty: %s', async (dirty) => {
  const { key, metadata } = await createVault('example vault');
  const old = { v: 1, papers: {}, lists: { Models: { created, at, notFor: ['local'] } } };
  const newer = { ...old, lists: { Models: { created, at: later, notFor: ['remote'] } } };
  const env = { ...await encryptJson(key, old), updated: at };
  const git = fixtureGit({ [indexPath]: JSON.stringify({ ...await encryptJson(key, newer), updated: later }) });
  const db = await openDatabase('scholar_notes');
  try {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').put({ env, base: at, dirty }, index));
    const { listMetadata } = await open(git, [paper], { key, meta: metadata, generation: new AbortController() });
    expect(listMetadata('Models')?.notFor).toEqual(dirty ? ['local'] : ['remote']);
  } finally {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').delete(index));
    db.close();
  }
});

test.skipIf(!inBrowser)('staging a list edit preserves a newer encrypted dismissal on the same list', async () => {
  const { key, metadata } = await createVault('example vault');
  const git = fixtureGit({ [vaultPath]: JSON.stringify(metadata) });
  const { session, listMetadata, updateListMetadata } = await open(git, [paper], { key, meta: metadata, generation: new AbortController() });
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  vi.setSystemTime(at);
  await replace(git, indexPath, JSON.stringify({ ...await encryptJson(key, {
    v: 1, papers: {}, lists: { Models: { created, at: later, notFor: ['remote'] } },
  }), updated: later }));
  const db = await openDatabase('scholar_notes');
  try {
    await updateListMetadata(list, { notFor: new Map([['local', true]]) });
    const file = await session.readAt(await session.head(), indexPath);
    expect(await decryptJson(key, JSON.parse(file?.text ?? 'null'))).toMatchObject({ lists: { Models: { at: later, notFor: ['remote'] } } });
  } finally {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').delete(index));
    db.close();
  }
});

test.skipIf(!inBrowser).each([readingListsPath, indexPath])('lists-definitions rejects a vault reset during publication of %s', async (path) => {
  const { key, metadata } = await createVault('example vault');
  const { metadata: replacement } = await createVault('replacement fixture vault');
  const generation = new AbortController();
  const git = fixtureGit({ [vaultPath]: JSON.stringify(metadata) });
  let reset = false;
  let resetTree = false;
  const { session, listMetadata, updateListMetadata } = await open(async (url, init) => {
    const response = await git(url, init);
    if (init?.method === 'POST' && url.endsWith('/git/trees') && typeof init.body === 'string') resetTree = init.body.includes(path);
    if (resetTree && !reset && init?.method === 'PATCH' && response.ok) {
      reset = true;
      await replace(git, vaultPath, JSON.stringify(replacement));
      generation.abort(new Error('Fixture vault reset'));
    }
    return response;
  }, [paper], { key, meta: metadata, generation });
  const list = listMetadata('Models');
  if (!list) throw new Error('Missing legacy list');
  const db = await openDatabase('scholar_notes');
  try {
    await expect(updateListMetadata(list, { interests: ['Paper'] })).rejects.toThrow('Fixture vault reset');
    expect(reset).toBe(true);
    const cached = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(index));
    if (path === indexPath) expect(cached).toMatchObject({ dirty: true });
    else expect(cached).toBeUndefined();
    await expect(session.flushNotes({ key, meta: metadata, generation })).rejects.toThrow('Fixture vault reset');
  } finally {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').clear());
    db.close();
  }
});

test.skipIf(!inBrowser)('publishes the list tombstone and keeps the restore snapshot on the deleting device', async () => {
  const { key, metadata } = await createVault('example vault');
  const envelope = await encryptJson(key, { v: 1, papers: {}, lists: {
    Models: { created, at, added: { [paper.id]: at } }, Other: { created, at },
  } });
  const git = fixtureGit({
    [vaultPath]: JSON.stringify(metadata), [indexPath]: JSON.stringify(envelope),
    [readingListsPath]: definitions({ 'list-models': { deleted: true } }),
  });
  const db = await openDatabase('scholar_notes');
  try {
    const { session, recordListDeletion, restorableList } = await open(git, [], {
      key, meta: metadata, generation: new AbortController(),
    });
    await recordListDeletion('Models', 'list-models', [paper.id], { added: { [paper.id]: at }, notFor: [] }, false);
    expect(restorableList('Models')).toMatchObject({ ids: [paper.id], added: { [paper.id]: at } });
    const file = await session.readAt(await session.head(), indexPath);
    const decrypted: unknown = await decryptJson(key, JSON.parse(file?.text ?? 'null'));
    expect(decrypted).toMatchObject({ lists: { Models: { deleted: true }, Other: { created, at } } });
    expect(decrypted).not.toHaveProperty('lists.Models.restore');
  } finally {
    await databaseTransaction(db, ['files'], 'readwrite', tx => tx.objectStore('files').clear());
    db.close();
  }
});
