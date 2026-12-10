import { databaseTransaction, openDatabase } from '../platform/database';
import { withStorageLock } from '../platform/storage';
import { canonicalJson } from './canonical-json';
import { encodePaperNotes, indexCounts, mergeNotesIndex, mergePaperNotes, readNotesIndex, readPaperNotes, type NotesIndex, type PaperNotes } from './formats/notes';
import { mergeUploadState, validateUploadState } from './formats/upload-state';
import { hex } from './git-blob';
import { type githubReader, type GitHubRequest } from './github';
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
type LocalFile = { env: EncryptedRevision; base: string | null; dirty: boolean; sha?: string | null; undo?: unknown };
type NoteRevision = { at: string; content: string };
type NoteUndoGuards = Record<string, {
  owner: NoteRevision; inverse: string; restore?: true; refFor?: string; colorEdit?: true;
}>;

export const notesFileLimit = 4 * 1024 * 1024;

export function emptyPaperNotes(id: string): PaperNotes {
  return { v: 1, id, entries: [], annos: [], ink: [], deleted: {} };
}

export async function noteRevision(paper: PaperNotes, id: string): Promise<NoteRevision> {
  const item = [...paper.entries, ...paper.annos, ...paper.ink].find(item => item.id === id);
  const stamp = Object.hasOwn(paper.deleted, id) ? paper.deleted[id] ?? '' : '';
  const deleted = stamp !== '' && stamp >= (item?.updated ?? '');
  const revision = deleted ? stamp : item;
  const content = revision === undefined ? '' : hex(new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(revision))),
  ));
  return { at: deleted ? stamp : item?.updated ?? '', content };
}

export async function readNoteUndoGuards(key: CryptoKey, encrypted: unknown): Promise<NoteUndoGuards> {
  if (encrypted === undefined) return {};
  const value = await decryptJson(key, encrypted);
  if (!isRecord(value)) throw new Error('Invalid pending note Undo');
  const guards: NoteUndoGuards = {};
  for (const [id, guard] of Object.entries(value)) {
    if (!/^[\w-]+$/.test(id) || Object.hasOwn(Object.prototype, id) || !isRecord(guard) ||
      !isRecord(guard.owner) || typeof guard.owner.at !== 'string' || typeof guard.owner.content !== 'string' ||
      typeof guard.inverse !== 'string' || (guard.restore !== undefined && guard.restore !== true) ||
      (guard.refFor !== undefined && typeof guard.refFor !== 'string') ||
      (guard.colorEdit !== undefined && guard.colorEdit !== true)) {
      throw new Error('Invalid pending note Undo');
    }
    guards[id] = {
      owner: { at: guard.owner.at, content: guard.owner.content }, inverse: guard.inverse,
      ...(guard.restore && { restore: true }), ...(guard.refFor !== undefined && { refFor: guard.refFor }),
      ...(guard.colorEdit && { colorEdit: true }),
    };
  }
  return guards;
}

export async function mergePendingNoteUndo(remote: PaperNotes, mine: PaperNotes, guards: NoteUndoGuards) {
  const superseded = new Set<string>();
  for (const [id, { owner, inverse }] of Object.entries(guards)) {
    const [other, local] = await Promise.all([noteRevision(remote, id), noteRevision(mine, id)]);
    if (local.at === inverse &&
      (other.at > owner.at || other.at === owner.at && other.content !== owner.content)) superseded.add(id);
  }
  for (const [id, { refFor }] of Object.entries(guards)) {
    if (refFor && superseded.has(refFor)) superseded.add(id);
  }
  const remoteDeleted = { ...remote.deleted };
  const deleted = { ...mine.deleted };
  for (const id of superseded) Reflect.deleteProperty(deleted, id);
  for (const [id, { owner, restore }] of Object.entries(guards)) {
    if (restore && !superseded.has(id) && (remoteDeleted[id] ?? '') <= owner.at) {
      Reflect.deleteProperty(remoteDeleted, id);
    }
  }
  return mergePaperNotes({ ...remote, deleted: remoteDeleted }, {
    ...mine, deleted,
    entries: mine.entries.filter(item => !superseded.has(item.id)),
    annos: mine.annos.filter(item => !superseded.has(item.id)),
    ink: mine.ink.filter(item => !superseded.has(item.id)),
  });
}

const folder = 'annotations/';
const index = '_index.json';
const vault = '_vault.json';
const retryTimers = new WeakMap<AbortController, ReturnType<typeof setTimeout>>();
const legacyStamps = new WeakMap<AbortController, Map<string, string>>();

export function readStoredPaperNotes(name: string, value: unknown, iv: unknown, generation: AbortController) {
  if (!isRecord(value) || typeof value.notes !== 'string' || !value.notes.trim() || typeof iv !== 'string' ||
    (value.notesUpdated !== undefined && value.notesUpdated !== '') ||
    (Array.isArray(value.entries) && value.entries.length)) return readPaperNotes(name, value);
  let stamps = legacyStamps.get(generation);
  if (!stamps) {
    stamps = new Map();
    legacyStamps.set(generation, stamps);
  }
  const revision = name + ':' + iv;
  const notesUpdated = stamps.get(revision) ?? new Date().toISOString();
  const paper = readPaperNotes(name, { ...value, notesUpdated });
  stamps.set(revision, notesUpdated);
  return paper;
}

export function uploadStateFile(paperId: string) {
  return /^up-[0-9a-f]{12}$/.test(paperId) ? 'upload-state-' + paperId + '.json' : null;
}

export async function localUploadRemoved(db: IDBDatabase, name: string, key: CryptoKey, signal: AbortSignal) {
  const row = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name), signal);
  return row !== undefined && !!validateUploadState(name, await decryptJson(key, readLocalNotesFile(row).env)).removed;
}

export function readLocalNotesFile(value: unknown): LocalFile {
  if (!isRecord(value) || !isRecord(value.env) || typeof value.env.iv !== 'string' ||
    typeof value.env.ct !== 'string' || typeof value.env.updated !== 'string' ||
    (value.base !== null && typeof value.base !== 'string') || typeof value.dirty !== 'boolean' ||
    (value.sha !== undefined && value.sha !== null && typeof value.sha !== 'string')) {
    throw new Error('Invalid local notes record');
  }
  return { env: { ...value.env, iv: value.env.iv, ct: value.env.ct, updated: value.env.updated }, base: value.base,
    dirty: value.dirty, ...(value.sha === undefined ? {} : { sha: value.sha }),
    ...(value.undo === undefined ? {} : { undo: value.undo }),
  };
}

export async function compareAndWriteNotesFiles(
  db: IDBDatabase, captured: ReadonlyMap<string, unknown>, replacements: ReadonlyMap<string, unknown>,
  signal: AbortSignal, canWrite?: () => boolean,
) {
  const outcome: { status: 'matched' | 'changed' | 'ineligible' } = { status: 'changed' };
  await databaseTransaction(db, ['files'], 'readwrite', tx => {
    const store = tx.objectStore('files');
    let remaining = captured.size;
    let matches = true;
    for (const [name, expected] of captured) {
      const get = store.get(name);
      get.onsuccess = () => {
        matches &&= JSON.stringify(get.result) === JSON.stringify(expected);
        if (--remaining !== 0 || signal.aborted) return;
        if (canWrite?.() === false) {
          outcome.status = 'ineligible';
          return;
        }
        if (!matches) return;
        for (const [name, row] of replacements) store.put(row, name);
        outcome.status = 'matched';
      };
    }
    return undefined;
  }, signal);
  return outcome.status;
}

export async function loadNotesFile<T>(
  db: IDBDatabase, session: Pick<ReturnType<typeof githubReader>, 'head' | 'readAt'>, name: string,
  { key, signal, validate, empty }: { key: CryptoKey; signal: AbortSignal; validate: (value: unknown, iv: string) => T; empty: T },
  policy: { kind: 'reader'; showCached?: (value: T) => void } | { kind: 'list'; head?: string } |
    { kind: 'warm'; freshSince: string; prepareWrite: () => Promise<() => boolean> },
) {
  let useCurrent = false;
  for (;;) {
    const captured = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name), signal);
    // A validated remote can replace an explicitly clean cache with a damaged envelope.
    const cleanWarm = policy.kind === 'warm' && isRecord(captured) && captured.dirty === false;
    let row = captured === undefined || cleanWarm ? undefined : readLocalNotesFile(captured);
    const cachedEnvelope = isRecord(captured) ? captured.env : undefined;
    const updated = isRecord(cachedEnvelope) && typeof cachedEnvelope.updated === 'string' ? cachedEnvelope.updated : '';
    const decode = async (row: LocalFile) => validate(await decryptJson(key, row.env), row.env.iv);
    const before = new Map([[name, captured]]);
    let replacement: LocalFile | undefined;
    let value: T | undefined = row && policy.kind === 'reader' ? await decode(row) : undefined;
    if (!row?.dirty && !(policy.kind === 'warm' && captured !== undefined && (useCurrent || updated >= policy.freshSince))) {
      if (value !== undefined && policy.kind === 'reader' && policy.showCached) {
        if (await compareAndWriteNotesFiles(db, before, new Map(), signal) !== 'matched') continue;
        signal.throwIfAborted();
        policy.showCached(value);
      }
      try {
        const head = (policy.kind === 'list' ? policy.head : undefined) ?? await session.head();
        signal.throwIfAborted();
        const remote = await session.readAt(head, folder + name);
        signal.throwIfAborted();
        if (remote && (policy.kind !== 'reader' || remote.sha !== row?.sha)) {
          const env = parseStrictJson(remote.text ?? '');
          const candidate = readLocalNotesFile({ env, sha: remote.sha, base: null, dirty: false });
          const newer = captured === undefined || candidate.env.updated >= updated;
          if (newer || policy.kind !== 'list') {
            const decoded = await decode(candidate);
            if (newer) {
              replacement = { ...candidate, base: candidate.env.updated };
              value = decoded;
            }
          }
        } else if (captured === undefined && policy.kind === 'warm') {
          replacement = { env: await encryptJson(key, empty), sha: null, base: null, dirty: false };
          value = empty;
        }
      } catch (error) {
        signal.throwIfAborted();
        if (captured === undefined) throw error;
      }
    }
    if (value === undefined && captured !== undefined) {
      row ??= readLocalNotesFile(captured);
      value = await decode(row);
    }
    signal.throwIfAborted();
    const canWrite = policy.kind === 'warm' ? await policy.prepareWrite() : undefined;
    const result = await compareAndWriteNotesFiles(db, before, replacement ? new Map([[name, replacement]]) : new Map(), signal, canWrite);
    if (result === 'matched') {
      return { value: value ?? empty, row: replacement ?? row, captured: replacement ?? captured };
    }
    if (result === 'ineligible') throw new Error('Notes warming is no longer eligible');
    // Classic keeps the concurrent row when a warm loses its write.
    useCurrent = policy.kind === 'warm';
  }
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
              return { updated: env.updated, iv: env.iv, value: await decryptJson(key, env) };
            }

            const files: { path: string; content: string }[] = [];
            async function send(name: string, value: unknown) {
              const content = JSON.stringify(await encryptJson(key, value));
              if (content.length > notesFileLimit) throw new Error('Encrypted notes file exceeds its size limit');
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
                ? { ...mine, ...remote, ...mergeNotesIndex(remote, mine) } : mine ?? remote ?? { v: 1, papers: {}, colors: {} };
              if (remote && mine && dirtyIndex?.undo !== undefined) {
                const guards = Object.entries(await readNoteUndoGuards(key, dirtyIndex.undo));
                const remoteAt = remote.colorsUpdated ?? '';
                const colors = { ...remote.colors };
                for (const [name, { owner, colorEdit }] of guards) {
                  const owns = colorEdit
                    ? remoteAt < owner.at || canonicalJson(colors[name]) === owner.content
                    : colors[name] === owner.content;
                  if (!owns) continue;
                  const label = mine.colors?.[name];
                  if (label === undefined) Reflect.deleteProperty(colors, name);
                  else colors[name] = label;
                }
                notesIndex = { ...notesIndex, colors };
                const remoteTime = Date.parse(remoteAt);
                if (remoteAt >= (notesIndex.colorsUpdated ?? '') && Number.isFinite(remoteTime) &&
                  canonicalJson(colors) !== canonicalJson(remote.colors ?? {})) {
                  notesIndex.colorsUpdated = new Date(remoteTime + 1).toISOString();
                }
              }
            }

            for (const [name, row] of dirtyPapers) {
              const mine = readStoredPaperNotes(name, await decryptJson(key, row.env), row.env.iv, generation);
              const theirs = await readFile(name);
              const remote = theirs && readStoredPaperNotes(name, theirs.value, theirs.iv, generation);
              const baseline = remote && theirs.updated !== row.base ? remote : mine;
              let removed = removedUploads.has(mine.id) || notesIndex?.uploads?.[mine.id]?.deleted === true;
              const stateName = uploadStateFile(mine.id);
              if (stateName && !removed) {
                const state = await readFile(stateName);
                removed = !!(state && validateUploadState(stateName, state.value).removed) ||
                  await localUploadRemoved(uploads, stateName, key, signal);
              }
              const paper = remote && row.undo !== undefined && !removed
                ? await mergePendingNoteUndo(remote, mine, await readNoteUndoGuards(key, row.undo))
                : baseline !== mine || removed ? mergePaperNotes(remote ?? mine, mine, removed) : mine;
              if (notesIndex) notesIndex.papers[paper.id] = {
                ...notesIndex.papers[paper.id], ...indexCounts(paper), updated: new Date().toISOString(),
              };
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
