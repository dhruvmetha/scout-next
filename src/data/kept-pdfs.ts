import { databaseTransaction, openDatabase } from '../platform/database';
import { openStorageChannel, withStorageLock } from '../platform/storage';
import { machineLanes, resolveListName, type readListDefinitions } from './formats/lists';
import { readPaperNotes, type NotesIndex } from './formats/notes';
import { isRecord, parseStrictJson } from './json';
import { type openFixtureLibrary, type openInspection } from './library';
import { type NotesVault } from './notes-sync';
import { decryptJson, encryptJson } from './vault';

type Fixture = ReturnType<typeof openFixtureLibrary>;
type Session = Fixture | ReturnType<typeof openInspection>;
export type KeptPaper = {
  id: string;
  src: string | null;
  starred?: boolean;
  lists?: readonly string[];
  hidden?: boolean;
  passed?: boolean;
  gone?: boolean;
};
export type KeptInputs = {
  current: () => {
    papers: ReadonlyMap<string, KeptPaper>;
    inProgress: ReadonlySet<string>;
    lists: ReturnType<typeof readListDefinitions>;
    readingKnown: boolean;
    online: boolean;
    readerLoading: boolean;
  };
  fetchPdf: (source: string, init: RequestInit) => Promise<Response>;
  notes?: {
    current: () => { vault: NotesVault; index: NotesIndex } | null;
  };
};

type Meta = { id: string; src: string; size: number; at: string; how: 'set' | 'hand' };
type Copy = { meta: Meta | null; blob: Blob | null; fail: { src: string; n: number; next: number } | null; operation: string | null };

const database = 'scholar_kept';
const full = new WeakSet<AbortSignal>();
const warmed = new WeakMap<AbortController, { pending: Set<string>; ready: Set<string> }>();
const deferred = new WeakMap<AbortSignal, Map<string, KeptPaper>>();

// Classic ignores reserved entries without a paper ID.
const operationKey = (id: string) => '#operation/' + id;

function active(session: Session): session is Fixture {
  return 'flushNotes' in session && !session.signal.aborted;
}

function canKeep(paper: KeptPaper | undefined): paper is KeptPaper {
  return !!paper && !paper.id.startsWith('up-') && !paper.hidden && !paper.passed;
}

function automatic(paper: KeptPaper | undefined, { inProgress, lists }: ReturnType<KeptInputs['current']>) {
  return canKeep(paper) && (paper.starred || inProgress.has(paper.id)
    || paper.lists?.some(name => name && !machineLanes.includes(name) && resolveListName(lists, name) !== null));
}

function sourceUrl(source: string | null) {
  const text = source?.trim();
  if (!text || Array.from(text).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return null;
  const url = URL.parse(text, location.href);
  return url && ['https:', 'http:'].includes(url.protocol)
    && (/^[a-z][a-z0-9+.-]*:/i.test(text) || url.origin === location.origin) ? url : null;
}

function retained(meta: unknown, id: string): Meta | null {
  if (!isRecord(meta) || meta.id !== id || typeof meta.src !== 'string'
    || typeof meta.at !== 'string' || (meta.at !== '' && !Number.isFinite(Date.parse(meta.at)))
    || typeof meta.size !== 'number' || !Number.isSafeInteger(meta.size) || meta.size < 0
    || (meta.how !== 'hand' && meta.how !== 'set')) return null;
  return { id, src: meta.src, at: meta.at, size: meta.size, how: meta.how };
}

function sameCopy(a: Meta | null, b: Meta | null) {
  return a?.how === b?.how && a?.at === b?.at && a?.src === b?.src && a?.size === b?.size;
}

async function transact(
  session: Fixture, stores: string[], mode: IDBTransactionMode, work: Parameters<typeof databaseTransaction>[3],
) {
  const db = await openDatabase(database, session.signal);
  try {
    return await databaseTransaction(db, stores, mode, work, session.signal);
  } finally {
    db.close();
  }
}

async function accessCopy(session: Fixture, id: string, change?: (copy: Copy, tx: IDBTransaction) => void): Promise<Copy> {
  const copy: Copy = { meta: null, blob: null, fail: null, operation: null };
  let writeError: Error | undefined;
  await transact(session, ['pdfs', 'meta', 'fails'], change ? 'readwrite' : 'readonly', tx => {
    const meta = tx.objectStore('meta').get(id);
    const operation = tx.objectStore('meta').get(operationKey(id));
    const pdf = tx.objectStore('pdfs').get(id);
    const fail = tx.objectStore('fails').get(id);
    fail.onsuccess = () => {
      const blob: unknown = pdf.result;
      const failure: unknown = fail.result;
      copy.meta = retained(meta.result, id);
      const owner: unknown = operation.result;
      if (typeof owner === 'string') copy.operation = owner;
      if (copy.meta?.at && blob instanceof Blob && blob.size === copy.meta.size && blob.size > 0) copy.blob = blob;
      if (isRecord(failure) && failure.id === id && typeof failure.src === 'string'
        && typeof failure.n === 'number' && Number.isSafeInteger(failure.n) && failure.n > 0
        && typeof failure.next === 'number' && Number.isFinite(failure.next)) {
        copy.fail = { src: failure.src, n: failure.n, next: failure.next };
      }
      try {
        change?.(copy, tx);
      } catch (error) {
        writeError = error instanceof Error ? error : new Error('Could not change the kept copy', { cause: error });
        tx.abort();
      }
    };
    return undefined;
  }).catch((error: unknown) => {
    throw writeError ?? (error instanceof Error ? error : new Error('Could not open the kept copy', { cause: error }));
  });
  return copy;
}

function publish(session: Fixture, cancellation?: { id: string; operation: string | null }) {
  if (session.signal.aborted) return;
  const channel = openStorageChannel(database);
  channel.postMessage(cancellation ?? null);
  channel.close();
}

export function watchKeptPdfs(session: Session, onChange: () => void) {
  if (!active(session)) return () => {};
  const channel = openStorageChannel(database);
  channel.onmessage = () => { if (!session.signal.aborted) onChange(); };
  const close = () => {
    channel.close();
    session.signal.removeEventListener('abort', close);
  };
  session.signal.addEventListener('abort', close, { once: true });
  return close;
}

export async function keptPdfState(session: Session, inputs: KeptInputs, paper: KeptPaper) {
  const unavailable = { blob: null, pending: false, failed: false, action: null };
  if (!active(session) || paper.id.startsWith('up-')) return unavailable;
  const { meta, blob, fail } = await accessCopy(session, paper.id);
  const state = inputs.current();
  const current = state.papers.get(paper.id);
  if (!current || current.src !== paper.src) return unavailable;
  const action = current.gone || automatic(current, state) ? null : meta?.how === 'hand'
    ? 'Remove from this device' : canKeep(current) && sourceUrl(current.src) ? 'Keep on this device' : null;
  return {
    blob: state.online && meta?.src !== paper.src ? null : blob,
    pending: meta?.how === 'hand' && meta.at === '',
    failed: full.has(session.signal) || (fail !== null && fail.src === paper.src),
    action,
  };
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('PDF download ended', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function download(session: Fixture, inputs: KeptInputs, { id, src }: KeptPaper) {
  const url = sourceUrl(src);
  if (!src || !url || full.has(session.signal)) return;
  const controller = new AbortController();
  const signal = AbortSignal.any([session.signal, controller.signal]);
  const gap = /(^|\.)arxiv\.org$/i.test(url.hostname) ? 3000 : 1000;
  const channel = openStorageChannel(database);

  try {
    return await withStorageLock(database + ':download', { signal }, async () => {
      const before = await accessCopy(session, id);
      if ((before.blob && before.meta?.src === src) || (before.fail?.src === src && before.fail.next > Date.now())) return;
      channel.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (isRecord(data) && data.id === id && data.operation === before.operation) controller.abort();
      };
      if (inputs.current().readerLoading) return true;
      const turn = await transact(session, ['fails'], 'readonly', tx => tx.objectStore('fails').get('#download'));
      const deadline = isRecord(turn) && typeof turn.next === 'number' && Number.isFinite(turn.next) ? turn.next : 0;
      if (deadline > Date.now()) await delay(Math.min(2147483647, deadline - Date.now()), signal);
      signal.throwIfAborted();
      const state = inputs.current();
      const paper = state.papers.get(id);
      if (!state.online || !canKeep(paper) || paper.src !== src
        || (!automatic(paper, state) && before.meta?.how !== 'hand')) return;
      if (state.readerLoading) return true;

      const pace = () => transact(session, ['fails'], 'readwrite',
        tx => tx.objectStore('fails').put({ next: Date.now() + gap }, '#download'));
      await pace();
      try {
        let blob: Blob | null = null;
        try {
          const response = await inputs.fetchPdf(url.href, { credentials: 'omit', redirect: 'follow', signal });
          if (response.ok && response.status !== 206) {
            const file = await response.blob();
            if (await file.slice(0, 5).text() === '%PDF-') blob = file;
          } else {
            await response.body?.cancel();
          }
        } catch {
          signal.throwIfAborted();
        }

        signal.throwIfAborted();
        const outcome: { changed?: boolean; persist?: boolean } = {};
        await accessCopy(session, id, (copy, tx) => {
          const state = inputs.current();
          const paper = state.papers.get(id);
          if (signal.aborted || !state.online || !canKeep(paper) || paper.src !== src
            || (!automatic(paper, state) && copy.meta?.how !== 'hand') || copy.operation !== before.operation
            || !sameCopy(copy.meta, before.meta)) return;
          const failures = tx.objectStore('fails');
          if (!blob) {
            const n = copy.fail?.src === src ? copy.fail.n + 1 : 1;
            failures.put({ id, src, n, next: Date.now() + (n === 1 ? 30 * 60_000 : 86_400_000) }, id);
          } else {
            const saved = { id, src, size: blob.size, at: new Date().toISOString(), how: copy.meta?.how ?? 'set' };
            tx.objectStore('pdfs').put(blob, id);
            const meta = tx.objectStore('meta');
            meta.put(saved, id);
            if (saved.how === 'set') meta.delete(operationKey(id));
            failures.delete(id);
            const asked = meta.get('#storage');
            asked.onsuccess = () => {
              if (asked.result === undefined) {
                meta.put({ persistAsked: true }, '#storage');
                outcome.persist = true;
              }
            };
          }
          outcome.changed = true;
        });
        if (outcome.changed) publish(session);
        if (outcome.persist) void navigator.storage.persist().catch(() => undefined);
      } finally {
        if (!session.signal.aborted) await pace();
      }
    });
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof Error && error.name === 'QuotaExceededError') {
      full.add(session.signal);
      publish(session);
      return;
    }
    throw error;
  } finally {
    channel.close();
  }
}

async function queueDownloads(session: Fixture, inputs: KeptInputs, papers: readonly KeptPaper[]) {
  const { signal } = session;
  for (const [index, paper] of papers.entries()) {
    if (signal.aborted || full.has(signal) || !inputs.current().online) return;
    if (!await download(session, inputs, paper)) continue;
    const pending = deferred.get(signal) ?? new Map<string, KeptPaper>();
    for (const row of papers.slice(index)) pending.set(row.id, row);
    if (!deferred.has(signal)) {
      deferred.set(signal, pending);
      void delay(1000, signal).finally(() => { deferred.delete(signal); })
        .then(() => queueDownloads(session, inputs, [...pending.values()])).catch(() => undefined);
    }
    return;
  }
}

async function warmNotes(session: Fixture, inputs: KeptInputs, papers: readonly KeptPaper[]) {
  const notes = inputs.notes;
  const ready = notes?.current();
  if (!notes || !ready || !inputs.current().online) return;
  const { vault, index } = ready;
  const { generation, key } = vault;
  const signal = AbortSignal.any([session.signal, generation.signal]);
  const status = warmed.get(generation) ?? { pending: new Set<string>(), ready: new Set<string>() };
  warmed.set(generation, status);

  for (const { id, src } of papers) {
    if (status.pending.has(id) || status.ready.has(id) || signal.aborted || !inputs.current().online) continue;
    status.pending.add(id);
    let db: IDBDatabase | undefined;
    try {
      const state = inputs.current();
      const paper = state.papers.get(id);
      if (!src || paper?.src !== src || !canKeep(paper)
        || (!automatic(paper, state) && (await accessCopy(session, id)).meta?.how !== 'hand')) continue;
      const name = id + '.json';
      db = await openDatabase('scholar_notes', signal);
      const before = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name), signal);
      const local = isRecord(before) && isRecord(before.env) ? before.env : null;
      const updated = typeof local?.updated === 'string' ? local.updated : '';
      if (isRecord(before) && (before.dirty === true || updated >= (index.papers[id]?.updated ?? ''))) {
        readPaperNotes(name, await decryptJson(key, local));
        status.ready.add(id);
        continue;
      }
      const head = await session.head();
      signal.throwIfAborted();
      const file = await session.readAt(head, 'annotations/' + name);
      signal.throwIfAborted();
      const env = file ? parseStrictJson(file.text ?? '') : await encryptJson(key, { v: 1, id, entries: [], annos: [], ink: [], deleted: {} });
      if (!isRecord(env) || typeof env.updated !== 'string') continue;
      if (file) readPaperNotes(name, await decryptJson(key, env));
      if (before !== undefined && (!file || env.updated < updated)) {
        readPaperNotes(name, await decryptJson(key, local));
        status.ready.add(id);
        continue;
      }
      const hand = (await accessCopy(session, id)).meta?.how === 'hand';
      const saved = { result: false };
      await databaseTransaction(db, ['files'], 'readwrite', tx => {
        const store = tx.objectStore('files');
        const read = store.get(name);
        read.onsuccess = () => {
          const state = inputs.current();
          const paper = state.papers.get(id);
          if (signal.aborted || notes.current()?.vault.generation !== generation || !state.online || paper?.src !== src
            || !canKeep(paper) || (!automatic(paper, state) && !hand)) return;
          const row: unknown = read.result;
          if (JSON.stringify(row) !== JSON.stringify(before)) return;
          store.put({ env, sha: file?.sha ?? null, base: file ? env.updated : null, dirty: false }, name);
          saved.result = true;
        };
        return undefined;
      }, signal);
      if (saved.result) status.ready.add(id);
    } catch {
      // Leave failed reads eligible for the next reconciliation.
    } finally {
      status.pending.delete(id);
      db?.close();
    }
  }
}

export async function reconcileKept(session: Session, inputs: KeptInputs) {
  if (!active(session) || !inputs.current().online) return;
  try {
    const rows = await transact(session, ['meta'], 'readonly', tx => tx.objectStore('meta').getAll());
    const hand = new Set<string>();
    for (const row of Array.isArray(rows) ? Array.from<unknown>(rows) : []) {
      if (!isRecord(row) || typeof row.id !== 'string') continue;
      const meta = retained(row, row.id);
      if (!meta) continue;
      const { id } = meta;
      if (meta.how === 'hand') { hand.add(id); continue; }
      const state = inputs.current();
      if (!state.online || !state.readingKnown || automatic(state.papers.get(id), state)) continue;
      const outcome = { pruned: false };
      const old = await accessCopy(session, id, (copy, tx) => {
        const state = inputs.current();
        if (!state.online || !state.readingKnown || copy.meta?.how !== 'set' || automatic(state.papers.get(id), state)) return;
        tx.objectStore('meta').delete(id);
        tx.objectStore('meta').delete(operationKey(id));
        tx.objectStore('pdfs').delete(id);
        outcome.pruned = true;
      });
      if (outcome.pruned) publish(session, { id, operation: old.operation });
    }
    const state = inputs.current();
    const queue = [...state.papers.values()].filter(paper => canKeep(paper) && sourceUrl(paper.src)
      && (hand.has(paper.id) || automatic(paper, state)));
    const priority = ({ id }: KeptPaper) => hand.has(id) ? 0 : state.inProgress.has(id) ? 1 : 2;
    queue.sort((a, b) => priority(a) - priority(b));
    await Promise.all([
      warmNotes(session, inputs, queue),
      queueDownloads(session, inputs, queue),
    ]);
  } catch (error) {
    if (!session.signal.aborted) throw error;
  }
}

async function manualChange(session: Session, inputs: KeptInputs, { id, src }: KeptPaper, keep: boolean) {
  if (!active(session) || id.startsWith('up-')) return;
  const operation = crypto.randomUUID();
  const outcome = { changed: false };
  const before = await accessCopy(session, id, (copy, tx) => {
    const state = inputs.current();
    const paper = state.papers.get(id);
    if (!paper || paper.src !== src || paper.gone || automatic(paper, state)) return;
    const meta = tx.objectStore('meta');
    if (keep) {
      if (!canKeep(paper) || !sourceUrl(src) || copy.meta?.how === 'hand') return;
      meta.put({ ...(copy.meta ?? { id, src: '', at: '', size: 0 }), how: 'hand' }, id);
      tx.objectStore('fails').delete(id);
    } else {
      if (copy.meta?.how !== 'hand') return;
      meta.delete(id);
      tx.objectStore('pdfs').delete(id);
    }
    meta.put(operation, operationKey(id));
    outcome.changed = true;
  });
  if (!outcome.changed) return;
  publish(session, keep ? undefined : { id, operation: before.operation });
  if (keep) {
    void queueDownloads(session, inputs, [{ id, src }]).catch(() => undefined);
    void warmNotes(session, inputs, [{ id, src }]).catch(() => undefined);
  }
  if (session.signal.aborted) return;

  return {
    undo: async () => {
      if (session.signal.aborted) return false;
      const result = { restored: false };
      await accessCopy(session, id, (copy, tx) => {
        const state = inputs.current();
        const paper = state.papers.get(id);
        if (!paper || paper.src !== src || automatic(paper, state) || copy.operation !== operation
          || (keep ? copy.meta?.how !== 'hand' : copy.meta !== null)) return;
        const meta = tx.objectStore('meta');
        const pdfs = tx.objectStore('pdfs');
        if (before.meta) meta.put(before.meta, id);
        else meta.delete(id);
        if (before.blob) pdfs.put(before.blob, id);
        else pdfs.delete(id);
        meta.delete(operationKey(id));
        result.restored = true;
      });
      if (result.restored) publish(session, keep ? { id, operation } : undefined);
      return result.restored;
    },
  };
}

export function keepPdf(session: Session, inputs: KeptInputs, paper: KeptPaper) {
  return manualChange(session, inputs, paper, true);
}

export function removeKeptPdf(session: Session, inputs: KeptInputs, paper: KeptPaper) {
  return manualChange(session, inputs, paper, false);
}
