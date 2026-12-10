import { useEffect, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { fixtureGit } from '../../src/data/fixture-git';
import { type GitHubRequest } from '../../src/data/github';
import { openFixtureLibrary } from '../../src/data/library';
import { writePinned } from '../../src/data/pinned-write';
import { openReaderVault } from '../../src/data/reader-vault';
import { createVault, decryptJson, encryptJson, unlockVault } from '../../src/data/vault';
import { databaseTransaction, openDatabase } from '../../src/platform/database';
import { mount } from './mount';

const vaultFile = 'annotations/_vault.json';
const indexFile = 'annotations/_index.json';
const password = 'example-password';
const replacementPassword = 'another-example-password';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const original = await createVault(password);
const index = { v: 1, papers: {} };
let secondTab: Window | null = null;

function fixture(files: Record<string, string> = { [vaultFile]: JSON.stringify(original.metadata) }) {
  const git = fixtureGit(files);
  const send = vi.fn(git);
  return { git, send, library: openFixtureLibrary(send) };
}

async function records(
  name: 'scholar_notes' | 'scholar_upload_state',
  store: 'files' | 'keys',
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => { result: unknown },
) {
  const db = await openDatabase(name);
  try {
    return await databaseTransaction(db, [store], mode, tx => work(tx.objectStore(store)));
  } finally {
    db.close();
  }
}

const remembered = () => records('scholar_notes', 'keys', 'readonly', store => store.get('k'));
const pending = { env: await encryptJson(original.key, { example: 'An invented edit' }), dirty: true, sha: null, base: null };

function delay() {
  return { started: Promise.withResolvers<undefined>(), release: Promise.withResolvers<undefined>() };
}

function delayDecrypt() {
  const gate = delay();
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
    const bytes = await decrypt(...args);
    gate.started.resolve(undefined);
    await gate.release.promise;
    return bytes;
  });
  return gate;
}

function otherTab(send?: GitHubRequest) {
  secondTab = window.open('about:blank');
  if (!secondTab) throw new Error('Could not open the fixture tab');
  const peer = Promise.withResolvers<ReturnType<typeof openReaderVault>>();
  Object.assign(secondTab, { fixturePeer: { send, connect: peer.resolve } });
  const module = secondTab.document.createElement('script');
  module.type = 'module';
  module.textContent = [
    "import {openFixtureLibrary} from '/src/data/library.ts';",
    "import {openReaderVault} from '/src/data/reader-vault.ts';",
    'const {send, connect} = window.fixturePeer;',
    'delete window.fixturePeer;',
    'connect(openReaderVault(openFixtureLibrary(send)));',
  ].join('\n');
  secondTab.document.head.append(module);
  return peer.promise;
}

afterEach(async () => {
  secondTab?.close();
  secondTab = null;
  vi.restoreAllMocks();
  await openFixtureLibrary(fixtureGit({})).lock();
  await records('scholar_notes', 'files', 'readwrite', store => store.clear());
  await records('scholar_upload_state', 'files', 'readwrite', store => store.clear());
});

it('reopens the default fixture branch in another tab and a fresh session', async () => {
  const first = openReaderVault(openFixtureLibrary());
  const created = await first.setup(password, password);
  await records('scholar_notes', 'files', 'readwrite', store => store.put(pending, 'invented-paper.json'));
  await records('scholar_upload_state', 'files', 'readwrite', store => store.put(pending, 'invented-upload.json'));
  expect((await (await otherTab()).unlock(password))?.meta.salt).toBe(created?.meta.salt);
  secondTab?.close();
  const reopened = openReaderVault(openFixtureLibrary());
  expect((await reopened.unlock(password))?.meta.salt).toBe(created?.meta.salt);
  expect(await records('scholar_notes', 'files', 'readonly', store => store.get('invented-paper.json'))).toEqual(pending);
  expect(await records('scholar_upload_state', 'files', 'readonly', store => store.get('invented-upload.json'))).toEqual(pending);
});

it('creates a vault after confirmed absence and leaves remember off by default', async () => {
  const { library, send } = fixture({});
  const reader = openReaderVault(library);
  expect(await reader.resume()).toBeNull();
  const ready = await reader.setup(password, password);
  const remote = await library.readAt(await library.head(), vaultFile);
  expect(remote?.text).toBeDefined();
  const metadata: unknown = JSON.parse(remote?.text ?? '');
  expect(metadata).toMatchObject({ v: 1, iter: 600000, salt: ready?.meta.salt });
  expect(await unlockVault(metadata, password)).toBeInstanceOf(CryptoKey);
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  expect(reader.current).toBe(ready);
  expect(await remembered()).toBeUndefined();
});

it.each([
  ['mismatched confirmation', password, replacementPassword],
  ['a short password', 'short', 'short'],
])('rejects setup with %s before requesting anything', async (_name, pass, confirmation) => {
  const { library, send } = fixture({});
  const reader = openReaderVault(library);
  await expect(reader.setup(pass, confirmation, true)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(reader.current).toBeNull();
  expect(await remembered()).toBeUndefined();
});

it('keeps an existing vault when setup is requested', async () => {
  const { library, send } = fixture();
  const reader = openReaderVault(library);
  await expect(reader.setup(replacementPassword, replacementPassword)).rejects.toThrow(/already exists/);
  expect(send.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  expect(reader.current).toBeNull();
  expect((await reader.unlock(password))?.meta.salt).toBe(original.metadata.salt);
});

it('lets only one simultaneous creator own the published vault', async () => {
  const { git, library, send } = fixture({});
  const first = openReaderVault(library);
  const second = openReaderVault(library);
  const gate = Promise.withResolvers<undefined>();
  let creators = 0;
  send.mockImplementation(async (url, init) => {
    if (init?.method === 'PATCH') {
      if (++creators === 2) gate.resolve(undefined);
      await gate.promise;
    }
    return git(url, init);
  });
  const results = await Promise.allSettled([
    first.setup(password, password),
    second.setup(replacementPassword, replacementPassword),
  ]);
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const ready = first.current ?? second.current;
  expect(ready).not.toBeNull();
  expect(JSON.parse((await library.readAt(await library.head(), vaultFile))?.text ?? '')).toMatchObject({ salt: ready?.meta.salt });
});

it('rejects a wrong password without exposing or remembering a key', async () => {
  const reader = openReaderVault(fixture().library);
  await expect(reader.unlock(replacementPassword, true)).rejects.toThrow();
  expect(reader.current).toBeNull();
  expect(await remembered()).toBeUndefined();
});

it('rejects an invalid decrypted index before publishing or remembering a key', async () => {
  const invalid = await encryptJson(original.key, { v: 1, papers: [] });
  const reader = openReaderVault(fixture({
    [vaultFile]: JSON.stringify(original.metadata),
    [indexFile]: JSON.stringify(invalid),
  }).library);
  await expect(reader.unlock(password, true)).rejects.toThrow(/index/i);
  expect(reader.current).toBeNull();
  expect(await remembered()).toBeUndefined();
});

it('acknowledges a lost successful create response without publishing twice', async () => {
  const { git, send, library } = fixture({});
  send.mockImplementation(async (url, init) => {
    const response = await git(url, init);
    if (init?.method === 'PATCH') {
      expect(response.ok).toBe(true);
      throw new TypeError('Lost fixture acknowledgement');
    }
    return response;
  });
  const reader = openReaderVault(library);
  await expect(reader.setup(password, password)).resolves.toBeInstanceOf(Object);
  expect(reader.current).not.toBeNull();
  expect(send.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
});

it('cannot publish setup after locking during the ref update', async () => {
  const { git, send, library } = fixture({});
  const reader = openReaderVault(library);
  const gate = delay();
  const finished = Promise.withResolvers<undefined>();
  send.mockImplementation(async (url, init) => {
    if (init?.method !== 'PATCH') return git(url, init);
    gate.started.resolve(undefined);
    try {
      await gate.release.promise;
      init.signal?.throwIfAborted();
      return await git(url, init);
    } finally {
      finished.resolve(undefined);
    }
  });
  const setup = expect(reader.setup(password, password)).rejects.toMatchObject({ name: 'AbortError' });
  await gate.started.promise;
  await reader.lock();
  gate.release.resolve(undefined);
  await finished.promise;
  await setup;
  expect(await library.readAt(await library.head(), vaultFile)).toBeNull();
});

it('rejects an index that appears at a competing setup parent before committing the vault', async () => {
  const { git, send, library } = fixture({});
  let refs = 0;
  send.mockImplementation(async (url, init) => {
    if (typeof url === 'string' && url.endsWith('/git/ref/heads/main') && ++refs === 2) {
      const result = await git(url.replace('/git/ref/heads/main', '/contents/' + indexFile), {
        method: 'PUT', body: JSON.stringify({ message: 'Competing index', branch: 'main', content: btoa('{}') }),
      });
      expect(result.ok).toBe(true);
    }
    return git(url, init);
  });
  await expect(openReaderVault(library).setup(password, password)).rejects.toThrow();
  expect(await library.readAt(await library.head(), vaultFile)).toBeNull();
});

it('rejects an unreadable local index before committing a vault', async () => {
  const { library } = fixture({});
  const env = await encryptJson(original.key, index);
  await records('scholar_notes', 'files', 'readwrite', store => store.put({ env, dirty: true }, '_index.json'));
  await expect(openReaderVault(library).setup(password, password)).rejects.toThrow();
  expect(await library.readAt(await library.head(), vaultFile)).toBeNull();
});

it('discards an unlock when the cached vault changes during decryption', async () => {
  const { send, library } = fixture();
  const first = openReaderVault(library);
  const second = openReaderVault(library);
  const gate = delayDecrypt();
  const stale = expect(first.unlock(password, true)).rejects.toThrow(/vault changed/i);
  await gate.started.promise;
  const replacement = await createVault(replacementPassword);
  const replaced = fixtureGit({ [vaultFile]: JSON.stringify(replacement.metadata) });
  send.mockImplementation(replaced);
  expect((await second.unlock(replacementPassword, true))?.meta.salt).toBe(replacement.metadata.salt);
  gate.release.resolve(undefined);
  await stale;
  expect(first.current).toBeNull();
  expect(await remembered()).toHaveProperty('salt', replacement.metadata.salt);
});

it('remembers a non-extractable key only by explicit choice and validates it on resume', async () => {
  const { library } = fixture();
  const first = openReaderVault(library);
  const ready = await first.unlock(password, true);
  const saved = await remembered();
  expect(saved).toHaveProperty('key', expect.any(CryptoKey));
  expect(saved).toHaveProperty('salt', ready?.meta.salt);
  const second = openReaderVault(library);
  expect((await second.resume())?.key.extractable).toBe(false);
  await second.unlock(password, false);
  expect(await remembered()).toBeUndefined();
});

it.each(['salt', 'check'])('does not resume a remembered key with a wrong %s', async (part) => {
  const wrong = await createVault(replacementPassword);
  const { library } = fixture();
  await records('scholar_notes', 'keys', 'readwrite', store => store.put({
    key: wrong.key, salt: part === 'salt' ? wrong.metadata.salt : original.metadata.salt,
  }, 'k'));
  const reader = openReaderVault(library);
  expect(await reader.resume()).toBeNull();
  expect(reader.current).toBeNull();
});

it('scrubs mounted notes on lock and keeps a delayed decrypt from restoring them', async () => {
  const { library } = fixture();
  const reader = openReaderVault(library);
  const ready = await reader.unlock(password, true);
  if (!ready) throw new Error('The fixture vault did not open');
  await records('scholar_notes', 'files', 'readwrite', store => store.put(pending, 'invented-paper.json'));
  const refresh = Promise.withResolvers<undefined>();
  const finished = Promise.withResolvers<undefined>();
  function NoteView() {
    const vault = useSyncExternalStore(reader.subscribe, () => reader.current);
    const [note, setNote] = useState('');
    useEffect(() => {
      if (!vault) return;
      void (async () => {
        for (const followUp of [false, true]) {
          if (followUp) await refresh.promise;
          const value = await decryptJson(vault.key, pending.env);
          if (!vault.generation.signal.aborted && typeof value === 'object' && value &&
            'example' in value && typeof value.example === 'string') setNote(value.example);
        }
        finished.resolve(undefined);
      })();
    }, [vault]);
    return <p>{vault && note}</p>;
  }
  mount(<NoteView />);
  const text = page.getByText('An invented edit');
  await expect.element(text).toBeVisible();
  const gate = delayDecrypt();
  refresh.resolve(undefined);
  await gate.started.promise;
  const locked = flushSync(() => reader.lock());
  expect(reader.current).toBeNull();
  expect(text.query()).toBeNull();
  gate.release.resolve(undefined);
  await finished.promise;
  expect(text.query()).toBeNull();
  await locked;
  expect(library.signal.aborted).toBe(false);
  expect(await remembered()).toBeUndefined();
  expect(await records('scholar_notes', 'files', 'readonly', store => store.get('invented-paper.json'))).toEqual(pending);
});

it('does not publish an unlock superseded by the next Paper visit', async () => {
  const reader = openReaderVault(fixture().library);
  const gate = delayDecrypt();
  const firstVisit = expect(reader.unlock(password, true)).rejects.toThrow();
  await gate.started.promise;
  reader.changeVisit();
  await expect(reader.resume()).resolves.toBeNull();
  gate.release.resolve(undefined);
  await firstVisit;
  expect(reader.current).toBeNull();
  expect(await remembered()).toBeUndefined();
});

it('shares an unlock with repeated resume on the same visit', async () => {
  const reader = openReaderVault(fixture().library);
  const gate = delayDecrypt();
  const opening = reader.unlock(password);
  await gate.started.promise;
  const resumed = reader.resume();
  expect(resumed).toBe(reader.resume());
  gate.release.resolve(undefined);
  const ready = await opening;
  expect(ready?.meta.salt).toBe(original.metadata.salt);
  expect(await resumed).toBe(ready);
});

it('caches a validated index, then opens from a dirty local copy while offline', async () => {
  const env = await encryptJson(original.key, index);
  const { library, send } = fixture({ [vaultFile]: JSON.stringify(original.metadata), [indexFile]: JSON.stringify(env) });
  await openReaderVault(library).unlock(password, true);
  expect(await records('scholar_notes', 'files', 'readonly', store => store.get('_index.json'))).toMatchObject({ env, dirty: false });
  const dirty = { env, dirty: true, sha: null, base: null };
  await records('scholar_notes', 'files', 'readwrite', store => store.put(dirty, '_index.json'));
  send.mockRejectedValue(new TypeError('Fixture offline'));
  expect((await openReaderVault(library).resume())?.meta.salt).toBe(original.metadata.salt);
  expect(await records('scholar_notes', 'files', 'readonly', store => store.get('_index.json'))).toEqual(dirty);
});

it('pushes ciphertext preserved by lock on the next successful unlock', async () => {
  const { library } = fixture();
  const reader = openReaderVault(library);
  await reader.unlock(password);
  const env = await encryptJson(original.key, index);
  await records('scholar_notes', 'files', 'readwrite', store => store.put({ env, dirty: true, sha: null, base: null }, '_index.json'));
  await reader.lock();
  expect(await library.readAt(await library.head(), indexFile)).toBeNull();
  await reader.unlock(password);
  await expect.poll(async () => library.readAt(await library.head(), indexFile)).not.toBeNull();
});

it('does not finish remembering a key after the library owner changes', async () => {
  const { library } = fixture();
  const reader = openReaderVault(library);
  const db = await openDatabase('scholar_notes');
  const store = db.transaction('keys', 'readwrite').objectStore('keys');
  let blocked = true;
  const hold = () => { if (blocked) store.get('k').onsuccess = hold; };
  hold();
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction');
  try {
    const opening = expect(reader.unlock(password, true)).rejects.toThrow();
    await expect.poll(() => transactions.mock.calls.some(([names, mode]) =>
      Array.isArray(names) && names.includes('keys') && mode === 'readwrite'),
    ).toBe(true);
    const next = fixture().library;
    expect(library.signal.aborted).toBe(true);
    expect(reader.current).toBeNull();
    blocked = false;
    await opening;
    await expect(openReaderVault(next).resume()).resolves.toBeNull();
  } finally {
    blocked = false;
    db.close();
  }
  expect(await remembered()).toBeUndefined();
});

it.each(['reset', 'replacement'])('drops old-vault records and delayed work after confirmed %s', async (kind) => {
  const { git, library, send } = fixture();
  const reader = openReaderVault(library);
  const peer = await otherTab(send);
  const ready = await reader.unlock(password, true);
  if (!ready) throw new Error('The fixture vault did not open');
  expect((await peer.resume())?.meta.salt).toBe(ready.meta.salt);
  await records('scholar_notes', 'files', 'readwrite', store => store.put(pending, 'invented-paper.json'));
  await records('scholar_upload_state', 'files', 'readwrite', store => store.put(pending, 'invented-upload.json'));
  const gate = delay();
  send.mockImplementationOnce(async (url, init) => {
    const response = await git(url, init);
    gate.started.resolve(undefined);
    await gate.release.promise;
    return response;
  });
  const checking = reader.resume();
  await gate.started.promise;
  expect(await checking).toBe(ready);
  if (kind === 'replacement') {
    const { metadata } = await createVault(replacementPassword);
    await writePinned({
      target, signal: library.signal, message: 'Replace invented vault', maxAttempts: 1,
      checkOwnership() {}, acknowledge() {}, baseline: null, local: null,
      merge: () => Promise.resolve([{ path: vaultFile, content: JSON.stringify(metadata) }]),
      confirms: () => Promise.resolve(false),
    }, git);
  } else {
    send.mockImplementation(fixtureGit({}));
  }
  await peer.resume();
  await expect.poll(() => reader.current).toBeNull();
  expect(ready.generation.signal.aborted).toBe(true);
  gate.release.resolve(undefined);
  await expect.poll(remembered).toBeUndefined();
  await expect.poll(() => records('scholar_notes', 'files', 'readonly', store => store.get('invented-paper.json'))).toBeUndefined();
  expect(await records('scholar_upload_state', 'files', 'readonly', store => store.count())).toBe(0);
  const next = await (kind === 'replacement' ? peer.unlock(replacementPassword) : peer.setup(password, password));
  expect(next?.meta.salt).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  expect(next?.meta.salt).not.toBe(original.metadata.salt);
});

it('keeps a dirty local vault and its remembered key when the remote read fails', async () => {
  const { library, send } = fixture();
  const reader = openReaderVault(library);
  const ready = await reader.unlock(password, true);
  await records('scholar_notes', 'files', 'readwrite', store => store.put(pending, 'invented-paper.json'));
  send.mockRejectedValueOnce(new TypeError('Fixture offline'));
  await expect(reader.resume()).resolves.toBe(ready);
  expect(reader.current).toBe(ready);
  expect(await remembered()).toMatchObject({ salt: ready?.meta.salt });
  expect(await records('scholar_notes', 'files', 'readonly', store => store.get('invented-paper.json'))).toEqual(pending);
});
