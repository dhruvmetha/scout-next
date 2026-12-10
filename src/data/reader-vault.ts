import { cacheKeyFrom, databaseTransaction, lockStorage, openDatabase } from '../platform/database';
import { openStorageChannel, withStorageLock } from '../platform/storage';
import { readNotesIndex } from './formats/notes';
import { type githubReader } from './github';
import { isRecord, parseStrictJson } from './json';
import { type openFixtureLibrary } from './library';
import { type NotesVault } from './notes-sync';
import { writePinned } from './pinned-write';
import { checkVaultKey, createVault, decryptJson, readVaultMetadata, unlockVault } from './vault';

const vaultFile = '_vault.json';
const indexFile = '_index.json';
const access = 'scholar_notes:access';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };

async function localNote(store: 'files' | 'keys', name: string, signal: AbortSignal) {
  const db = await openDatabase('scholar_notes', signal);
  try {
    return await databaseTransaction(db, [store], 'readonly', tx => tx.objectStore(store).get(name), signal);
  } finally {
    db.close();
  }
}

async function checkedIndex(read: ReturnType<ReturnType<typeof githubReader>['readAt']>, key: CryptoKey, signal: AbortSignal) {
  const file = await read;
  signal.throwIfAborted();
  if (!file) return null;
  const env = parseStrictJson(file.text ?? '');
  readNotesIndex(await decryptJson(key, env));
  if (!isRecord(env)) throw new Error('Invalid notes index');
  return { env, sha: file.sha, base: env.updated, dirty: false };
}

async function checkedLocalIndex(key: CryptoKey, signal: AbortSignal) {
  const local = await localNote('files', indexFile, signal);
  if (local !== undefined) readNotesIndex(await decryptJson(key, isRecord(local) ? local.env : null));
  signal.throwIfAborted();
  return local;
}

export function openReaderVault(fixtureSession: ReturnType<typeof openFixtureLibrary>) {
  if (typeof fixtureSession.flushNotes !== 'function') throw new Error('Notes require a fixture session');
  const owner = fixtureSession.signal;
  owner.throwIfAborted();

  const channel = openStorageChannel(access);
  const events = new EventTarget();
  let generation = new AbortController();
  let checking: AbortController | undefined;
  let pending: { work: Promise<NotesVault | null>; submitting: boolean } | undefined;
  let refreshing: Promise<void> | undefined;
  let ready: NotesVault | null = null;

  function setCurrent(vault: NotesVault | null) {
    if (vault === ready) return;
    ready = vault;
    events.dispatchEvent(new Event('change'));
  }

  function changeVisit() {
    checking?.abort();
    pending = undefined;
  }

  function invalidate() {
    const previous = generation;
    generation = new AbortController();
    pending = undefined;
    refreshing = undefined;
    setCurrent(null);
    previous.abort();
    return previous;
  }

  function forget() {
    const previous = invalidate();
    const erased = withStorageLock(access, {}, () => lockStorage(previous));
    channel.postMessage('invalidate');
    return erased;
  }

  channel.onmessage = (event: MessageEvent<unknown>) => {
    if (event.data === 'invalidate') invalidate();
  };
  owner.addEventListener('abort', () => {
    void forget().catch(() => undefined);
    channel.close();
  }, { once: true });

  async function remoteVault(signal: AbortSignal) {
    const head = await fixtureSession.head();
    signal.throwIfAborted();
    const file = await fixtureSession.readAt(head, 'annotations/' + vaultFile);
    signal.throwIfAborted();
    const parsed = file ? readVaultMetadata(parseStrictJson(file.text ?? '')) : null;
    const record = parsed && file && {
      env: parsed.metadata, sha: file.sha, base: parsed.metadata.updated, dirty: false,
    };
    return { head, record, parsed };
  }

  type RemoteVault = Awaited<ReturnType<typeof remoteVault>>;

  function checkReplacement(cached: unknown, salt: string) {
    if (refreshing) return;
    const signal = AbortSignal.any([owner, generation.signal]);
    const captured = JSON.stringify(cached);
    const work = (async () => {
      const { record } = await remoteVault(signal);
      if (record?.env.salt === salt ||
        JSON.stringify(await localNote('files', vaultFile, signal)) !== captured) return;
      signal.throwIfAborted();

      invalidate();
      const options = { signal: owner };
      const reset = withStorageLock(access, options, () => withStorageLock('scholar_notes:push', options, async () => {
        if (JSON.stringify(await localNote('files', vaultFile, owner)) !== captured) return;
        const uploads = await openDatabase('scholar_upload_state', owner);
        try {
          await databaseTransaction(uploads, ['files'], 'readwrite', tx => tx.objectStore('files').clear(), owner);
        } finally {
          uploads.close();
        }
        const notes = await openDatabase('scholar_notes', owner);
        try {
          await databaseTransaction(notes, ['files', 'keys'], 'readwrite', tx => {
            const files = tx.objectStore('files');
            files.clear();
            tx.objectStore('keys').clear();
            return record ? files.put(record, vaultFile) : undefined;
          }, owner);
        } finally {
          notes.close();
        }
      }));
      channel.postMessage('invalidate');
      await reset;
    })().catch(() => undefined).finally(() => {
      if (refreshing === work) refreshing = undefined;
    });
    refreshing = work;
  }

  function run(submitting: boolean, work: (cached: unknown, signal: AbortSignal) => Promise<NotesVault | null>) {
    owner.throwIfAborted();
    if (pending && (!submitting || pending.submitting)) return pending.work;
    checking?.abort();
    checking = new AbortController();
    const signal = AbortSignal.any([owner, generation.signal, checking.signal]);
    const opening = withStorageLock(access, { mode: 'shared', signal }, async () => {
      // Give lock and reset access even if decryption is still running.
      const stopped = Promise.withResolvers<never>();
      const abort = () => { stopped.reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      try {
        const operation = localNote('files', vaultFile, signal).then(cached => {
          signal.throwIfAborted();
          return work(cached, signal);
        });
        return await Promise.race([stopped.promise, operation]);
      } finally {
        signal.removeEventListener('abort', abort);
      }
    }).then(result => {
      signal.throwIfAborted();
      return result;
    }).finally(() => {
      if (pending?.work === opening) pending = undefined;
    });
    pending = { work: opening, submitting };
    return opening;
  }

  async function candidate(cached: unknown, signal: AbortSignal) {
    if (cached === undefined) {
      const remote = await remoteVault(signal);
      return { parsed: remote.parsed, remote };
    }
    const parsed = readVaultMetadata(isRecord(cached) ? cached.env : null);
    checkReplacement(cached, parsed.metadata.salt);
    return { parsed, remote: null };
  }

  async function publish(
    key: CryptoKey, salt: string, cached: unknown, remote: RemoteVault | null,
    remember: boolean | undefined, signal: AbortSignal,
  ) {
    const localIndex = await checkedLocalIndex(key, signal);
    let downloaded = null;
    if (localIndex === undefined) {
      const pinned = remote ?? await remoteVault(signal);
      if (pinned.record?.env.salt !== salt) throw new Error('Notes vault changed. Try again.');
      downloaded = await checkedIndex(fixtureSession.readAt(pinned.head, 'annotations/' + indexFile), key, signal);
    }

    const captured = JSON.stringify(cached);
    const capturedIndex = JSON.stringify(localIndex);
    const db = await openDatabase('scholar_notes', signal);
    try {
      const written = await databaseTransaction(db, ['files', 'keys'], 'readwrite', tx => {
        const files = tx.objectStore('files');
        const result = { result: false };
        const vault = files.get(vaultFile);
        const index = files.get(indexFile);
        index.onsuccess = () => {
          const currentVault: unknown = vault.result;
          const currentIndex: unknown = index.result;
          if (JSON.stringify(currentVault) !== captured || JSON.stringify(currentIndex) !== capturedIndex) return;
          if (remote?.record) files.put(remote.record, vaultFile);
          if (downloaded) files.put(downloaded, indexFile);
          const keys = tx.objectStore('keys');
          if (remember === true) keys.put({ key, salt }, 'k');
          if (remember === false) keys.delete('k');
          result.result = true;
        };
        return result;
      }, signal);
      if (written !== true) throw new Error('Notes vault changed. Try again.');
    } finally {
      db.close();
    }
    signal.throwIfAborted();
    if (!ready) {
      const opened = generation;
      const vault = { key, meta: { salt }, generation: opened };
      const push = setTimeout(() => { void fixtureSession.flushNotes(vault).catch(() => undefined); }, 500);
      opened.signal.addEventListener('abort', () => {
        clearTimeout(push);
        if (generation === opened) void forget().catch(() => undefined);
      }, { once: true });
      setCurrent(vault);
    }
    return ready;
  }

  return {
    get current() { return ready; },
    subscribe: (listener: () => void) => {
      events.addEventListener('change', listener);
      return () => { events.removeEventListener('change', listener); };
    },
    changeVisit,
    lock() {
      owner.throwIfAborted();
      return forget();
    },
    async setup(password: string, confirmation: string, remember = false) {
      if (password.length < 8) throw new Error('Use at least 8 characters.');
      if (password !== confirmation) throw new Error('The two passwords do not match.');
      return run(true, async (cached, signal) => {
        const before = await remoteVault(signal);
        if (before.record) throw new Error('A notes vault already exists.');
        if (cached !== undefined) {
          checkReplacement(cached, readVaultMetadata(isRecord(cached) ? cached.env : null).metadata.salt);
          throw new Error('Notes vault changed. Try again.');
        }
        const { key, metadata } = await createVault(password);
        await writePinned({
          target, signal, maxAttempts: 4, message: 'Set up encrypted notes',
          createOnly: { path: 'annotations/' + vaultFile, content: JSON.stringify(metadata) },
          async validateCreate(read) {
            await checkedLocalIndex(key, signal);
            await checkedIndex(read('annotations/' + indexFile), key, signal);
          },
          checkOwnership: () => { signal.throwIfAborted(); },
          acknowledge() {},
        }, fixtureSession.request);
        const after = await remoteVault(signal);
        if (after.parsed?.metadata.salt !== metadata.salt) throw new Error('Notes vault changed. Try again.');
        await checkVaultKey(key, after.parsed);
        return publish(key, metadata.salt, cached, after, remember, signal);
      });
    },
    unlock(password: string, remember = false) {
      return run(true, async (cached, signal) => {
        const { parsed, remote } = await candidate(cached, signal);
        if (!parsed) throw new Error('Set a notes password first');
        const key = await unlockVault(parsed.metadata, password);
        return publish(key, parsed.metadata.salt, cached, remote, remember, signal);
      });
    },
    resume() {
      return run(false, async (cached, signal) => {
        const { parsed, remote } = await candidate(cached, signal);
        if (!parsed || ready) return ready;
        const saved = await localNote('keys', 'k', signal);
        const key = cacheKeyFrom(saved);
        if (!key || !isRecord(saved) || saved.salt !== parsed.metadata.salt) return null;
        try {
          await checkVaultKey(key, parsed);
        } catch {
          signal.throwIfAborted();
          return null;
        }
        return publish(key, parsed.metadata.salt, cached, remote, undefined, signal);
      });
    },
  };
}
