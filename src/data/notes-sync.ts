import { databaseTransaction, openDatabase } from '../platform/database';
import { withStorageLock } from '../platform/storage';
import { encodePaperNotes, indexCounts, mergeNotesIndex, mergePaperNotes, readNotesIndex, readPaperNotes, type NotesIndex } from './formats/notes';
import { mergeUploadState, validateUploadState } from './formats/upload-state';
import { type GitHubRequest } from './github';
import { isRecord, parseStrictJson } from './json';
import { writePinned, type PinnedOperation } from './pinned-write';
import { decryptJson, encryptJson } from './vault';

export type NotesVault = {
  key: CryptoKey;
  meta: { salt: string };
  generation: AbortController;
};

type NotesSession = NotesVault & Pick<PinnedOperation<null, null>, 'target' | 'signal'> & { request: GitHubRequest };
type EncryptedRevision = { iv: string; ct: string; updated: string };
type LocalFile = { env: EncryptedRevision; base: string | null; dirty: boolean };

const folder = 'annotations/';
const index = '_index.json';
const vault = '_vault.json';
const retryTimers = new WeakMap<AbortController, ReturnType<typeof setTimeout>>();

export function readLocalNotesFile(value: unknown): LocalFile {
  if (!isRecord(value) || !isRecord(value.env) || typeof value.env.iv !== 'string' ||
    typeof value.env.ct !== 'string' || typeof value.env.updated !== 'string' ||
    (value.base !== null && typeof value.base !== 'string') || typeof value.dirty !== 'boolean') {
    throw new Error('Invalid local notes record');
  }
  return { env: { ...value.env, iv: value.env.iv, ct: value.env.ct, updated: value.env.updated }, base: value.base, dirty: value.dirty };
}

async function snapshot(db: IDBDatabase, signal: AbortSignal) {
  const rows = new Map<string, LocalFile>();
  await databaseTransaction(db, ['files'], 'readonly', tx => {
    const cursor = tx.objectStore('files').openCursor();
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      const value: unknown = row.value;
      if (typeof row.key === 'string' && row.key !== vault && isRecord(value) && (value.dirty === true || row.key === index)) {
        rows.set(row.key, readLocalNotesFile(value));
      }
      row.continue();
    };
    return undefined;
  }, signal);
  return rows;
}

export async function flushNotes(session: NotesSession): Promise<NotesIndex | undefined> {
  const { key, generation, target } = session;
  const salt = session.meta.salt;
  const signal = AbortSignal.any([session.signal, generation.signal]);
  const request: GitHubRequest = async (url, init) => {
    const response = await session.request(url, init);
    if (response.status === 401 || response.status === 403) {
      generation.abort(new Error('Notes sync lost fixture permission'));
    }
    return response;
  };

  return withStorageLock('scholar_notes:push', { signal }, async () => {
    clearTimeout(retryTimers.get(generation));
    retryTimers.delete(generation);
    const notes = await openDatabase('scholar_notes', signal);
    try {
      const uploads = await openDatabase('scholar_upload_state', signal);
      try {
        const papers = await snapshot(notes, signal);
        const states = await snapshot(uploads, signal);
        const dirtyPapers = [...papers].filter(([name, row]) => name !== index && row.dirty);
        const dirtyStates = [...states].filter(([, row]) => row.dirty);
        const dirtyIndex = papers.get(index);
        if (!dirtyPapers.length && !dirtyStates.length && !dirtyIndex?.dirty) return;

        let indexToSend: NotesIndex | undefined;
        await writePinned({
          target, signal, maxAttempts: 4, message: 'Update encrypted notes',
          checkOwnership: () => { signal.throwIfAborted(); },
          baseline: null, local: null,
          async merge(read) {
            const remote = await read(folder + vault);
            const meta = remote?.text === undefined ? null : parseStrictJson(remote.text);
            if (remote && (!isRecord(meta) || meta.v !== 1 || meta.kdf !== 'PBKDF2-SHA256' ||
              typeof meta.iter !== 'number' || !Number.isSafeInteger(meta.iter) || meta.iter <= 0 ||
              typeof meta.updated !== 'string' || !Number.isFinite(Date.parse(meta.updated)) ||
              typeof meta.salt !== 'string' || !/^[A-Za-z0-9+/]{21}[AQgw]==$/.test(meta.salt))) {
              throw new Error('Invalid remote vault metadata');
            }
            if (!isRecord(meta) || meta.salt !== salt) {
              generation.abort(new Error('Remote notes vault changed'));
              signal.throwIfAborted();
            }
            if (!isRecord(meta) || await decryptJson(key, meta.check) !== 'scholar-notes-v1') {
              throw new Error('Invalid remote vault check');
            }

            async function readFile(name: string) {
              const file = await read(folder + name);
              if (file === null) return null;
              const env = parseStrictJson(file.text ?? '');
              if (!isRecord(env)) throw new Error('Invalid encrypted notes file');
              return { updated: env.updated, value: await decryptJson(key, env) };
            }

            const files: { path: string; content: string }[] = [];
            async function send(name: string, value: unknown) {
              const content = JSON.stringify(await encryptJson(key, value));
              if (content.length > 4 * 1024 * 1024) throw new Error('Encrypted notes file exceeds its size limit');
              files.push({ path: folder + name, content });
            }

            const removedUploads = new Set<string>();
            for (const [name, row] of dirtyStates) {
              const mine = validateUploadState(name, await decryptJson(key, row.env));
              const theirs = await readFile(name);
              const remote = theirs && validateUploadState(name, theirs.value);
              const merged = remote && (theirs.updated !== row.base || remote.removed) ? mergeUploadState(remote, mine) : mine;
              if (merged?.removed) removedUploads.add(merged.upload);
              await send(name, merged);
            }

            let notesIndex: NotesIndex | undefined;
            if (dirtyIndex?.dirty || dirtyPapers.length) {
              const theirs = await readFile(index);
              const remote = theirs && readNotesIndex(theirs.value);
              const mine = dirtyIndex?.dirty ? readNotesIndex(await decryptJson(key, dirtyIndex.env)) : null;
              notesIndex = remote && mine && theirs.updated !== dirtyIndex?.base
                ? mergeNotesIndex(remote, mine) : mine ?? remote ?? { v: 1, papers: {}, colors: {} };
            }

            for (const [name, row] of dirtyPapers) {
              const mine = readPaperNotes(name, await decryptJson(key, row.env));
              const theirs = await readFile(name);
              const remote = theirs && readPaperNotes(name, theirs.value);
              const baseline = remote && theirs.updated !== row.base ? remote : mine;
              const removed = removedUploads.has(mine.id) || notesIndex?.uploads?.[mine.id]?.deleted === true;
              const paper = baseline !== mine || removed ? mergePaperNotes(baseline, mine, removed) : mine;
              if (notesIndex) notesIndex.papers[paper.id] = { ...indexCounts(paper), updated: new Date().toISOString() };
              await send(name, encodePaperNotes(paper));
            }

            if (notesIndex) await send(index, notesIndex);
            indexToSend = notesIndex;
            return files;
          },
          async confirms(read, files) {
            for (const { path, content } of files) {
              if ((await read(path))?.text !== content) return false;
            }
            return true;
          },
          async acknowledge(files) {
            for (const [db, captured] of [[notes, papers], [uploads, states]] as const) {
              await databaseTransaction(db, ['files'], 'readwrite', tx => {
                const store = tx.objectStore('files');
                for (const { path, content } of files) {
                  const name = path.slice(folder.length);
                  const sent = captured.get(name);
                  if (db === uploads ? !sent : states.has(name)) continue;

                  const env = parseStrictJson(content);
                  if (!isRecord(env) || typeof env.updated !== 'string') throw new Error('Invalid saved notes envelope');
                  const read = store.get(name);
                  read.onsuccess = () => {
                    if (signal.aborted) return;
                    const value: unknown = read.result;
                    if (value === undefined && sent) return;
                    if (value !== undefined) {
                      const current = readLocalNotesFile(value);
                      if (current.env.ct !== sent?.env.ct || current.env.iv !== sent.env.iv || current.env.updated !== sent.env.updated) {
                        if (current.dirty && isRecord(value)) store.put({ ...value, base: null }, name);
                        return;
                      }
                    }
                    store.put({ env, sha: null, base: env.updated, dirty: false }, name);
                  };
                }
                return undefined;
              }, signal);
            }
          },
        }, request);
        return indexToSend;
      } finally {
        uploads.close();
      }
    } catch (error) {
      if (!signal.aborted) {
        const timer = setTimeout(() => { void flushNotes(session).catch(() => undefined); }, 30_000);
        retryTimers.set(generation, timer);
      }
      throw error;
    } finally {
      notes.close();
    }
  });
}
