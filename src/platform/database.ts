import { storageName } from './identity';
import { readStorage, removeStorage, writeStorage } from './storage';

const stores = {
  scout_fixture_git: ['history'],
  scholar_library_cache: ['entries'],
  scholar_library_cache_fence: ['fence'],
  scholar_media_cache: ['entries'],
  scholar_kept: ['pdfs', 'meta', 'fails'],
  scholar_notes: ['files', 'keys'],
  scholar_chats: ['chats', 'history', 'catalogs', 'turns', 'runtime', 'images', 'outbox', 'meta'],
  scholar_pdfs: ['files'],
  scholar_upload_state: ['files'],
  scholar_mycopy: ['prefs', 'receipts'],
} as const;

const fenceDatabase = 'scholar_library_cache_fence';
const fenceKey = 'scholar_library_cache_erasure';

export type CacheAuthorization = () => 'verified' | 'offline' | null;

function sessionError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new DOMException('Browser storage session ended', 'AbortError');
}

export function openDatabase(name: keyof typeof stores, signal?: AbortSignal): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const request = indexedDB.open(storageName(name), name === 'scholar_chats' ? 2 : 1);
    let cancelled = false;
    const cancel = (reason: Error) => {
      cancelled = true;
      signal?.removeEventListener('abort', abort);
      request.transaction?.abort();
      reject(reason);
    };
    const abort = () => { cancel(sessionError(signal)); };
    signal?.addEventListener('abort', abort, { once: true });
    request.onblocked = () => { cancel(new Error(`Browser database is blocked: ${name}`)); };
    request.onerror = () => { cancel(request.error ?? new Error(`Could not open browser database: ${name}`)); };
    request.onupgradeneeded = () => {
      const upgrade = request.transaction;
      if (!upgrade) return;
      if (cancelled) {
        upgrade.abort();
        return;
      }
      for (const store of stores[name]) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
      if (name === 'scholar_chats') {
        const turns = upgrade.objectStore('turns');
        if (!turns.indexNames.contains('byChat')) turns.createIndex('byChat', 'chatKey');
        if (!turns.indexNames.contains('byPending')) turns.createIndex('byPending', 'pendingKey');
      }
    };
    request.onsuccess = () => {
      signal?.removeEventListener('abort', abort);
      const db = request.result;
      if (cancelled) {
        db.close();
        return;
      }
      db.onversionchange = () => { db.close(); };
      resolve(db);
    };
  });
}

export function databaseTransaction(
  db: IDBDatabase,
  names: string[],
  mode: IDBTransactionMode,
  work: (transaction: IDBTransaction) => { readonly result: unknown } | undefined,
  signal?: AbortSignal,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const transaction = db.transaction(names, mode);
    const abort = () => {
      try {
        transaction.abort();
      } catch {
        // The completion event can still be queued after the transaction commits.
      }
    };
    signal?.addEventListener('abort', abort, { once: true });
    let request: ReturnType<typeof work>;
    transaction.onabort = () => {
      signal?.removeEventListener('abort', abort);
      reject(signal?.aborted ? sessionError(signal) : transaction.error ?? new DOMException('Browser transaction aborted', 'AbortError'));
    };
    transaction.oncomplete = () => {
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) reject(sessionError(signal));
      else resolve(request?.result);
    };
    try {
      request = work(transaction);
    } catch (error) {
      abort();
      reject(error instanceof Error ? error : new Error('Browser transaction callback failed', { cause: error }));
    }
  });
}

async function generation(signal: AbortSignal) {
  const db = await openDatabase(fenceDatabase, signal);
  try {
    const value = await databaseTransaction(db, ['fence'], 'readonly', tx => tx.objectStore('fence').get('generation'), signal);
    if (value === undefined) return 0;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
  } finally {
    db.close();
  }
}

// Capture before sign-in so erasure during authorization invalidates the session.
export async function captureCacheFence(session: AbortSignal) {
  const captured = await generation(session).catch(() => null);
  if (captured === null || session.aborted) return null;
  let mark: unknown;
  try {
    mark = readStorage('local', fenceKey);
  } catch {
    return null;
  }
  const invalidated = new AbortController();
  const signal = AbortSignal.any([session, invalidated.signal]);
  return {
    signal,
    invalidate: () => { invalidated.abort(); },
    checkFence: async () => {
      signal.throwIfAborted();
      try {
        if (await generation(signal) === captured && readStorage('local', fenceKey) === mark) {
          signal.throwIfAborted();
          return;
        }
      } catch {
        // An unreadable fence cannot authorize cache access.
      }
      invalidated.abort();
      signal.throwIfAborted();
    },
  };
}

export function cacheKeyFrom(value: unknown) {
  const key = value !== null && typeof value === 'object' && !Array.isArray(value) && 'key' in value ? value.key : null;
  return key instanceof CryptoKey && key.type === 'secret' && !key.extractable
    && key.algorithm.name === 'AES-GCM' && 'length' in key.algorithm && key.algorithm.length === 256
    && key.usages.includes('encrypt') && key.usages.includes('decrypt') ? key : null;
}

export async function createCacheKey(write: (work: (store: IDBObjectStore) => undefined) => Promise<unknown>) {
  let key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await write(store => {
    const get = store.get('key');
    get.onsuccess = () => {
      const existing = cacheKeyFrom(get.result);
      if (existing) { key = existing; return; }
      store.clear();
      store.put({ key }, 'key');
    };
    return undefined;
  });
  return key;
}

function deleteDatabase(name: keyof typeof stores): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(storageName(name));
    request.onsuccess = () => { resolve(); };
    request.onerror = () => { reject(request.error ?? new Error(`Could not erase browser database: ${name}`)); };
  });
}

export async function lockStorage(session: AbortController): Promise<void> {
  session.abort();
  try {
    removeStorage('local', 'scholar_requests_v1');
  } finally {
    const db = await openDatabase('scholar_notes');
    try {
      await databaseTransaction(db, ['keys'], 'readwrite', (transaction) => transaction.objectStore('keys').delete('k'));
    } finally {
      db.close();
    }
  }
}

export async function signOutStorage(session: AbortController): Promise<void> {
  session.abort();
  for (const name of ['gh_pat', 'gh_pat_ok', 'scholar_pat_verified_v1', 'scholar_token_meta_v1',
    'scholar_token_link_v1', 'claude_bridge_local_token']) {
    removeStorage('local', name);
  }

  let marked: boolean;
  try {
    const mark = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const previous = readStorage('local', fenceKey);
    writeStorage('local', fenceKey, mark);
    marked = previous !== mark && readStorage('local', fenceKey) === mark;
  } catch {
    try {
      const previous = localStorage.getItem(storageName(fenceKey));
      removeStorage('local', fenceKey);
      marked = previous !== null && readStorage('local', fenceKey) === null;
    } catch {
      marked = false;
    }
  }

  let advanced: boolean;
  try {
    const fence = await openDatabase(fenceDatabase);
    try {
      advanced = await databaseTransaction(fence, ['fence'], 'readwrite', (transaction) => {
        const moved = { result: false };
        const store = transaction.objectStore('fence');
        const read = store.get('generation');
        read.onsuccess = () => {
          const current: unknown = read.result;
          const generation = current === undefined ? 0 : current;
          if (typeof generation === 'number' && Number.isSafeInteger(generation)
            && generation >= 0 && generation < Number.MAX_SAFE_INTEGER) {
            store.put(generation + 1, 'generation');
            moved.result = true;
          }
        };
        return moved;
      }) === true;
    } finally {
      fence.close();
    }
  } catch {
    advanced = false;
  }

  await Promise.all([
    lockStorage(session), deleteDatabase('scholar_mycopy'),
    deleteDatabase('scholar_library_cache'), deleteDatabase('scholar_media_cache'),
  ]);
  if (!marked && !advanced) throw new Error('Could not advance the library cache erasure fence');
  writeStorage('session', 'owner_toast', 'out');
}
