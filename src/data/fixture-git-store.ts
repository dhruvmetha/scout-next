import { databaseTransaction, openDatabase } from '../platform/database';
import { withStorageLock } from '../platform/storage';
import { fixtureGit } from './fixture-git';
import { type GitHubRequest } from './github';
import { isRecord } from './json';

export function persistentFixtureGit(loadSeed: (signal: AbortSignal) => Promise<unknown>, owner: AbortSignal): GitHubRequest {
  let git: ReturnType<typeof fixtureGit> | undefined;
  let replayed = 0;
  return (url, init) => {
    const signal = init?.signal ?? owner;
    return withStorageLock('scout_fixture_git', { signal }, async () => {
      const db = await openDatabase('scout_fixture_git', signal);
      try {
        if (!git) {
          const stored = await databaseTransaction(db, ['history'], 'readonly', tx => tx.objectStore('history').get('seed'), signal);
          const seed = stored === undefined ? await loadSeed(signal) : stored;
          const entries = isRecord(seed) ? Object.entries(seed) : null;
          if (!entries?.every((entry): entry is [string, string] => typeof entry[1] === 'string')) {
            throw new Error('Invalid fixture seed');
          }
          const files = Object.fromEntries(entries);
          if (stored === undefined) {
            await databaseTransaction(db, ['history'], 'readwrite', tx => tx.objectStore('history').add(files, 'seed'), signal);
          }
          git = fixtureGit(files);
        }
        const changes = await databaseTransaction(db, ['history'], 'readonly', tx =>
          tx.objectStore('history').getAll(IDBKeyRange.bound(replayed + 1, Number.MAX_SAFE_INTEGER)), signal);
        if (!Array.isArray(changes)) throw new Error('Invalid fixture history');
        // Replay keeps pinned commit IDs valid across tabs and restarts.
        const entries: readonly unknown[] = changes;
        for (const entry of entries) {
          if (!isRecord(entry) || typeof entry.url !== 'string' || typeof entry.method !== 'string' || typeof entry.body !== 'string' ||
            !(await git(entry.url, { method: entry.method, body: entry.body, signal })).ok) throw new Error('Invalid fixture history');
          replayed++;
        }
        const method = init?.method ?? 'GET';
        const body = init?.body;
        if (method !== 'GET' && typeof body !== 'string') throw new Error('Fixture writes require a JSON body');
        const response = await git(url, { ...init, signal });
        if (method !== 'GET' && response.ok) {
          await databaseTransaction(db, ['history'], 'readwrite', tx =>
            tx.objectStore('history').add({ url, method, body }, replayed + 1), signal);
          replayed++;
        }
        return response;
      } catch (error) {
        git = undefined;
        replayed = 0;
        throw error;
      } finally {
        db.close();
      }
    });
  };
}
