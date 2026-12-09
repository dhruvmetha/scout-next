import { databaseTransaction, openDatabase } from '../platform/database';
import { readStorage } from '../platform/storage';
import { gitBlobSha, hex } from './git-blob';
import { isRecord } from './json';

const database = 'scholar_library_cache';
const fenceDatabase = 'scholar_library_cache_fence';
const erasureKey = 'scholar_library_cache_erasure';
const format = 'git-blob/aes-256-gcm/v1';
const manifestPath = '#manifest';
const people = 'people_database.csv';
const snapshotCaps = new Map([
  ['papers_database.csv', 16 * 1024 * 1024],
  ['interests_database.csv', 2 * 1024 * 1024],
  ['groups_database.csv', 2 * 1024 * 1024],
  ['papers_state.csv', 4 * 1024 * 1024],
  [people, 256 * 1024],
  ['reading_lists.json', 512 * 1024],
]);
const snapshotPaths = [...snapshotCaps.keys()];
const optional = new Set(['papers_state.csv', people, 'reading_lists.json']);
const shaPattern = /^[0-9a-f]{40}$/;

type Session = { signal: AbortSignal; authorization: () => 'verified' | 'offline' | null };
type BlobInfo = { sha: string; size: number };
type File = { sha: string; bytes: Uint8Array };
type Snapshot = Readonly<Record<string, File | null | 'unread'>>;
type Manifest = { v: 1; at: number; files: Record<string, BlobInfo | null | 'unread'> };
type Revision = string | null;
type SealedFile = Awaited<ReturnType<typeof seal>> & { sha: string };

function cap(path: string) {
  return snapshotCaps.get(path) ?? (path === 'daily_handled.json' ? 4 * 1024 * 1024 : -1);
}

function blobInfo(path: string, value: unknown): value is BlobInfo {
  return isRecord(value) && typeof value.sha === 'string' && shaPattern.test(value.sha)
    && typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0 && value.size <= cap(path);
}

function markerOK(path: string, value: unknown): value is null | 'unread' {
  return (value === null && optional.has(path)) || (path === people && value === 'unread');
}

function keyFrom(value: unknown) {
  const key = isRecord(value) ? value.key : null;
  return key instanceof CryptoKey && key.type === 'secret' && !key.extractable
    && key.algorithm.name === 'AES-GCM' && 'length' in key.algorithm && key.algorithm.length === 256
    && key.usages.includes('encrypt') && key.usages.includes('decrypt') ? key : null;
}

function revisionOf(record: unknown): Revision | undefined {
  if (record === undefined) return null;
  if (!isRecord(record)) return undefined;
  if (typeof record.revision === 'string' && /^[0-9a-f]{32}$/.test(record.revision)) return record.revision;
  // Classic used the manifest IV as the revision before it stored one explicitly.
  if (record.revision === undefined && record.iv instanceof Uint8Array && record.iv.length === 12) {
    return btoa(String.fromCharCode(...record.iv));
  }
  return undefined;
}

async function verifiedBytes(path: string, sha: string, input: Uint8Array) {
  if (input.length > cap(path) || !shaPattern.test(sha)) return null;
  const bytes = new Uint8Array(input);
  return await gitBlobSha(bytes) === sha ? bytes : null;
}

function additionalData(name: string, target: string, branch: string, path: string, sha: string, size: number) {
  return new TextEncoder().encode(JSON.stringify([name, format, target, branch, path, sha, size]));
}

async function seal(db: IDBDatabase, key: CryptoKey, target: string, branch: string, path: string, sha: string, bytes: Uint8Array<ArrayBuffer>) {
  const size = bytes.length;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: additionalData(db.name, target, branch, path, sha, size),
  }, key, bytes);
  return { format, target, branch, path, size, iv, ct };
}

async function generation(signal: AbortSignal) {
  const db = await openDatabase(fenceDatabase, signal);
  try {
    const value = await databaseTransaction(db, ['fence'], 'readonly', (tx) => tx.objectStore('fence').get('generation'), signal);
    if (value === undefined) return 0;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  } finally {
    db.close();
  }
}

// Capture before sign-in starts so an erasure during authorization invalidates the cache.
export async function captureLibraryCache(target: string, branch: string, session: Session) {
  const captured = await generation(session.signal).catch(() => null);
  if (captured === null || session.signal.aborted) return null;
  let mark: unknown;
  try {
    mark = readStorage('local', erasureKey);
  } catch {
    return null;
  }
  const invalidated = new AbortController();
  const signal = AbortSignal.any([session.signal, invalidated.signal]);

  async function checkFence() {
    signal.throwIfAborted();
    try {
      if (await generation(signal) === captured && readStorage('local', erasureKey) === mark) {
        signal.throwIfAborted();
        return;
      }
    } catch {
      // An unreadable fence cannot authorize cache access.
    }
    invalidated.abort();
    signal.throwIfAborted();
  }

  async function withCache<T>(fallback: T, work: (db: IDBDatabase) => Promise<T>) {
    if (!session.authorization()) return fallback;
    let db: IDBDatabase | undefined;
    try {
      await checkFence();
      db = await openDatabase(database, signal);
      db.addEventListener('versionchange', () => { invalidated.abort(); });
      db.addEventListener('close', () => { invalidated.abort(); });
      const result = await work(db);
      await checkFence();
      return session.authorization() ? result : fallback;
    } catch {
      return fallback;
    } finally {
      db?.close();
    }
  }

  async function entries(
    db: IDBDatabase, mode: IDBTransactionMode, work: (store: IDBObjectStore) => { readonly result: unknown } | undefined,
  ) {
    // The same open connection must survive the fence check and the transaction.
    await checkFence();
    if (!session.authorization() || (mode === 'readwrite' && session.authorization() !== 'verified')) {
      throw new Error('Cache authorization changed');
    }
    return databaseTransaction(db, ['entries'], mode, (tx) => work(tx.objectStore('entries')), signal);
  }

  async function read(db: IDBDatabase, ...names: string[]) {
    const requests: IDBRequest[] = [];
    await entries(db, 'readonly', (store) => {
      for (const name of names) requests.push(store.get(name));
      return undefined;
    });
    return requests.map((request): unknown => request.result);
  }

  async function writeKey(db: IDBDatabase) {
    const [stored] = await read(db, 'key');
    const existing = keyFrom(stored);
    if (existing) return existing;
    const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    let key = fresh;
    await entries(db, 'readwrite', (store) => {
      const get = store.get('key');
      get.onsuccess = () => {
        const existing = keyFrom(get.result);
        if (existing) { key = existing; return; }
        store.clear();
        store.put({ key }, 'key');
      };
      return undefined;
    });
    return key;
  }

  async function openRecord(db: IDBDatabase, key: CryptoKey, value: unknown, path: string, sha: string, size: number) {
    if (!isRecord(value) || value.format !== format || value.target !== target || value.branch !== branch
      || value.path !== path || (path !== manifestPath && value.sha !== sha) || value.size !== size
      || !(value.iv instanceof Uint8Array) || value.iv.length !== 12
      || !(value.ct instanceof ArrayBuffer) || value.ct.byteLength !== size + 16) return null;
    try {
      return new Uint8Array(await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: new Uint8Array(value.iv), additionalData: additionalData(db.name, target, branch, path, sha, size),
      }, key, value.ct));
    } catch {
      return null;
    }
  }

  async function openFile(db: IDBDatabase, key: CryptoKey, value: unknown, path: string, info: BlobInfo) {
    const bytes = await openRecord(db, key, value, path, info.sha, info.size);
    return bytes && await verifiedBytes(path, info.sha, bytes);
  }

  async function openManifest(db: IDBDatabase, key: CryptoKey, record: unknown) {
    const revision = revisionOf(record);
    if (!revision || !isRecord(record) || typeof record.size !== 'number'
      || !Number.isSafeInteger(record.size) || record.size < 0) return null;
    const bytes = await openRecord(db, key, record, manifestPath, '', record.size);
    if (!bytes) return null;
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!isRecord(parsed) || parsed.v !== 1 || typeof parsed.at !== 'number'
      || !Number.isSafeInteger(parsed.at) || !isRecord(parsed.files)) return null;
    const files: Manifest['files'] = {};
    for (const path of snapshotPaths) {
      const file = parsed.files[path];
      if (!blobInfo(path, file) && !markerOK(path, file)) return null;
      files[path] = file;
    }
    return { manifest: { ...parsed, v: 1, at: parsed.at, files } satisfies Manifest, revision };
  }

  async function sealFile(db: IDBDatabase, key: CryptoKey, path: string, sha: string, bytes: Uint8Array<ArrayBuffer>) {
    return { ...await seal(db, key, target, branch, path, sha, bytes), sha };
  }

  async function publish(db: IDBDatabase, key: CryptoKey, manifest: Manifest, files: SealedFile[], expected: Revision, replace: boolean) {
    const bytes = new TextEncoder().encode(JSON.stringify(manifest));
    const record = {
      ...await seal(db, key, target, branch, manifestPath, '', bytes), revision: hex(crypto.getRandomValues(new Uint8Array(16))),
    };
    return await entries(db, 'readwrite', (store) => {
      const wrote = { result: false };
      const current = store.get('manifest');
      current.onsuccess = () => {
        if (session.authorization() !== 'verified' || revisionOf(current.result) !== expected) return;
        if (replace) for (const path of snapshotPaths) store.delete('snapshot:' + path);
        for (const file of files) store.put(file, 'snapshot:' + file.path);
        store.put(record, 'manifest');
        wrote.result = true;
      };
      return wrote;
    }) === true;
  }

  return {
    getFile(path: string, info: BlobInfo) {
      if (!blobInfo(path, info)) return Promise.resolve(null);
      return withCache(null, async (db) => {
        const [stored, record] = await read(db, 'key', 'file:' + path);
        const key = keyFrom(stored);
        return key && await openFile(db, key, record, path, info);
      });
    },

    putFile(path: string, sha: string, input: Uint8Array) {
      return withCache(false, async (db) => {
        const bytes = await verifiedBytes(path, sha, input);
        if (!bytes) return false;
        const key = await writeKey(db);
        const file = await sealFile(db, key, path, sha, bytes);
        await entries(db, 'readwrite', (store) => store.put(file, 'file:' + path));
        return true;
      });
    },

    revision() {
      return withCache(null, async (db) => {
        const [record] = await read(db, 'manifest');
        const revision = revisionOf(record);
        return revision === undefined ? null : { revision };
      });
    },

    readSnapshot() {
      return withCache(null, async (db) => {
        const [stored, record, ...files] = await read(db, 'key', 'manifest', ...snapshotPaths.map((path) => 'snapshot:' + path));
        const key = keyFrom(stored);
        const current = key && await openManifest(db, key, record);
        if (!key || !current) return null;
        const age = Date.now() - current.manifest.at;
        if (age <= -5 * 60000 || age >= 14 * 86400000) return null;
        const recovered: Record<string, File | null | 'unread'> = {};
        for (const [index, path] of snapshotPaths.entries()) {
          const info = current.manifest.files[path];
          if (markerOK(path, info)) { recovered[path] = info; continue; }
          if (!info) return null;
          const bytes = await openFile(db, key, files[index], path, info);
          if (!bytes && path !== people) return null;
          recovered[path] = bytes ? { sha: info.sha, bytes } : 'unread';
        }
        return { at: current.manifest.at, files: recovered };
      });
    },

    writeSnapshot(files: Snapshot, expected: Revision) {
      const at = Date.now();
      return withCache(false, async (db) => {
        const manifest: Manifest = { v: 1, at, files: {} };
        const key = await writeKey(db);
        const sealed: SealedFile[] = [];
        for (const path of snapshotPaths) {
          const file = files[path];
          if (markerOK(path, file)) { manifest.files[path] = file; continue; }
          if (!file || typeof file !== 'object') return false;
          const { sha, bytes: input } = file;
          const bytes = await verifiedBytes(path, sha, input);
          if (!bytes) return false;
          sealed.push(await sealFile(db, key, path, sha, bytes));
          manifest.files[path] = { sha, size: bytes.length };
        }
        return publish(db, key, manifest, sealed, expected, true);
      });
    },

    acknowledgeFile(path: string, sha: string, input: Uint8Array, baseline: { before: string | null; base: string | null }) {
      if (!snapshotCaps.has(path)) return Promise.resolve(false);
      return withCache(false, async (db) => {
        const bytes = await verifiedBytes(path, sha, input);
        if (!bytes) return false;
        for (let attempt = 0; attempt < 4; attempt++) {
          const [stored, record] = await read(db, 'key', 'manifest');
          const key = keyFrom(stored);
          const current = key && await openManifest(db, key, record);
          if (!key || !current) return false;
          const file = current.manifest.files[path];
          const previous = typeof file === 'object' ? file?.sha ?? null : null;
          if (previous === sha) return true;
          if (previous !== baseline.before && previous !== baseline.base) return false;
          current.manifest.files[path] = { sha, size: bytes.length };
          const sealed = await sealFile(db, key, path, sha, bytes);
          if (await publish(db, key, current.manifest, [sealed], current.revision, false)) return true;
        }
        return false;
      });
    },
  };
}
