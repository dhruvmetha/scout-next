import {
  cacheKeyFrom, createCacheKey, databaseTransaction, openDatabase,
  type CacheAuthorization, type captureCacheFence,
} from './database';

export type MediaCacheSession = {
  authorization: CacheAuthorization;
  fence: NonNullable<Awaited<ReturnType<typeof captureCacheFence>>>;
};

export async function readCachedMedia(
  identity: readonly [owner: string, repo: string, path: string],
  { authorization, fence }: MediaCacheSession,
  load: () => Promise<Uint8Array<ArrayBuffer>>,
  verify: (bytes: ArrayBuffer) => Promise<Blob | null>,
): Promise<Blob | null> {
  const { signal, checkFence, invalidate } = fence;
  if (!authorization()) return null;
  let db: IDBDatabase | undefined;
  try {
    await checkFence();
    const cache = db = await openDatabase('scholar_media_cache', signal);
    cache.addEventListener('versionchange', invalidate);
    cache.addEventListener('close', invalidate);
    const id = JSON.stringify(identity);
    const additionalData = new TextEncoder().encode(JSON.stringify([cache.name, ...identity]));

    async function entries(mode: IDBTransactionMode, work: (store: IDBObjectStore) => { readonly result: unknown } | undefined) {
      await checkFence();
      const access = authorization();
      if (!access || (mode === 'readwrite' && access !== 'verified')) throw new Error('Media cache authorization changed');
      return databaseTransaction(cache, ['entries'], mode, tx => work(tx.objectStore('entries')), signal);
    }

    let key = cacheKeyFrom(await entries('readonly', store => store.get('key')));
    const record = key && await entries('readonly', store => store.get(id));
    if (key && record !== null && typeof record === 'object' && 'iv' in record && 'ct' in record
      && record.iv instanceof Uint8Array && record.iv.length === 12 && record.ct instanceof ArrayBuffer) {
      const clear = await crypto.subtle.decrypt({
        name: 'AES-GCM', iv: new Uint8Array(record.iv), additionalData,
      }, key, record.ct).catch(() => null);
      const blob = clear && await verify(clear);
      if (blob) {
        await checkFence();
        return authorization() ? blob : null;
      }
    }

    await checkFence();
    if (authorization() !== 'verified') return null;
    const bytes = await load();
    const blob = await verify(bytes.buffer);
    if (!blob) return null;
    key ??= await createCacheKey(work => entries('readwrite', work));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, bytes);
    await entries('readwrite', store => store.put({ iv, ct }, id));
    await checkFence();
    return authorization() === 'verified' ? blob : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
