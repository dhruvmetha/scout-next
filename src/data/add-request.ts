import { readStorage, writeStorage } from '../platform/storage';
import { encodeAddRequest, encodeStopRequest, readRequestStatus } from './formats/request-files';
import { isCount, readObject } from './formats/worker-files';
import { hex } from './git-blob';
import { GitHubCreateConflict, githubReader, isFixtureTarget, type GitHubFile, type GitHubRequest } from './github';
import { isRecord } from './json';
import { writePinned } from './pinned-write';

const key = 'scholar_requests_v1';
const pollMs = 15000;
const resumeMs = 500;
const keepMs = 2 * 86400000;
const recentLimit = 20;
const addRequestCap = 8192;
const text = new TextDecoder();
const utf8 = new TextEncoder();

type Destination = { list: string; listId: string | null };
type DestinationChange = { list?: string; ids?: readonly string[]; waiting?: boolean };
type Status = {
  state: string; reason: string; at: string; next_at: string | null;
  added: { id: string; title: string }[]; existing: string[];
};
type Request = {
  id: string; kind: 'add'; input: string; at: string; star: boolean; body: string; sent: boolean;
  stopAt: string | null; stopBody: string | null; stopSent: boolean; unsent: boolean;
  ended: number | null; status: Status | null; gone: boolean; quiet: boolean;
  destination: (Destination & DestinationChange & { job: string; input: string }) | null;
};

function stamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function live(request: Request) {
  return request.ended === null;
}

function follows(request: Request) {
  return !request.gone && (live(request) || request.status === null);
}

function terminal(status: Status) {
  return ['done', 'stopped', 'failed'].includes(status.state);
}

function statusFrom(id: string, bytes: Uint8Array): Status {
  const status: ReturnType<typeof readRequestStatus> & { added?: unknown; existing?: unknown } =
    readRequestStatus(`requests/${id}.status.json`, bytes, { id, kind: 'add' });
  const { state, reason, at, next_at, added, existing } = status;
  return {
    state, reason, at, next_at,
    added: Array.isArray(added) ? added.flatMap((row: unknown) =>
      isRecord(row) && typeof row.id === 'string' && typeof row.title === 'string'
        ? [{ id: row.id, title: row.title }] : []) : [],
    existing: Array.isArray(existing) ? existing.filter((id: unknown): id is string => typeof id === 'string') : [],
  };
}

export function addRequestReadOptions(path: string, id: string) {
  const match = /^requests\/([0-9a-f]{32})(\.stop|\.status)?\.json$/.exec(path);
  if (!match || match[1] !== id) throw new Error('Invalid Add request file path');
  return { maxBytes: match[2] === '.stop' ? 512 : addRequestCap, raw: true };
}

export function addRequests(owner: {
  target: { repo: string; branch: string }; request: GitHubRequest; signal: AbortSignal;
}, onChange?: () => void) {
  const { target: { repo, branch }, request, signal } = owner;
  if (!isFixtureTarget(repo, branch)) throw new Error('Add requests require a fixture owner');
  signal.throwIfAborted();
  const binding = `${repo}@${branch}`;
  const reader = githubReader(request, repo, branch, signal);
  const records = new Map<string, Request>();
  const other: object[] = [];
  const pending = new Map<string, Promise<void>>();
  const statusFiles = new Map<string, GitHubFile>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let polling: Promise<void> | undefined;

  function readQueue(): unknown[] {
    const stored = readStorage('local', key);
    if (!isRecord(stored) || !Array.isArray(stored.items)) return [];
    if ((stored.target !== undefined || stored.items.length)
      && (stored.target ?? readStorage('local', 'scholar_target_v1')) !== binding) {
      throw new Error('The Add request queue is bound to a different or unknown fixture target');
    }
    return stored.items;
  }

  for (const row of readQueue()) {
    if (!isRecord(row)) continue;
    if (row.kind === 'brief' || (row.kind === 'add' && row.fromSimilar === true)) {
      other.push(row);
      continue;
    }
    const { id, at, input, destination, status: savedStatus } = row;
    if (row.kind !== 'add' || typeof id !== 'string' || typeof at !== 'string' || typeof input !== 'string') continue;
    const star = row.star === true;
    const sent = row.sent === true;
    const stopSent = row.stopSent === true;
    const stopAt = row.stop === true && typeof row.stopAt === 'string' ? row.stopAt : null;
    if (row.stop === true && stopAt === null) continue;
    let status: Status | null = null;
    if (isRecord(savedStatus) && Array.isArray(savedStatus.added)) {
      try {
        const recovered = statusFrom(id, utf8.encode(JSON.stringify({
          ...savedStatus, schema: 1, id, kind: 'add', at: savedStatus.at ?? at, next_at: null,
          added: savedStatus.added.map((id: unknown) => ({ id, title: '' })),
        })));
        if (terminal(recovered)) status = recovered;
      } catch {
        // A bad receipt does not invalidate the request it describes.
      }
    }
    const ended = isCount(row.ended) ? row.ended : status ? Date.parse(status.at) : null;
    if (ended !== null && Date.now() - ended >= keepMs && !destination) continue;
    try {
      const bytes = encodeAddRequest(id, at, input, star);
      if (readObject(bytes, addRequestCap).input !== input) continue;
      const body = text.decode(bytes);
      const stopBody = stopAt === null ? null : text.decode(encodeStopRequest(id, stopAt));
      if ((row.body !== undefined && row.body !== body) || (row.stopBody !== undefined && row.stopBody !== stopBody)) continue;
      records.set(id, {
        id, kind: 'add', input, at, star, body, stopAt, stopBody, sent, stopSent, ended,
        unsent: ended === null && (!sent || (stopAt !== null && !stopSent)),
        gone: false, quiet: ended !== null && status === null, status,
        destination: isRecord(destination) && destination.job === id && typeof destination.list === 'string'
          && (destination.listId === null || typeof destination.listId === 'string')
          ? {
            job: id, input, list: destination.list, listId: destination.listId,
            ...(Array.isArray(destination.ids) && destination.ids.every(
              (id: unknown): id is string => typeof id === 'string' && id.length <= 300,
            ) && { ids: destination.ids }),
            ...(typeof destination.waiting === 'boolean' && { waiting: destination.waiting }),
          }
          : null,
      });
    } catch {
      // A damaged entry cannot stand in for the original create.
    }
  }

  function store(item: Request) {
    signal.throwIfAborted();
    readQueue();
    const next = new Map(records).set(item.id, item);
    const items = [...next.values()]
      .filter(r => r.destination || r.ended === null || Date.now() - r.ended < keepMs)
      .filter((r, i, all) => r.destination || live(r) || i >= all.length - recentLimit);
    writeStorage('local', key, { v: 1, target: binding, items: [...other, ...items.map(({
      id, kind, input, at, star, body, sent, stopAt, stopBody, stopSent, ended, destination, status,
    }) => ({
      id, kind, input, at, star, body, sent, stopAt, stopBody, stopSent, ended, destination,
      paper: null, fromSimilar: false, stop: stopAt !== null,
      status: ended !== null && status ? {
        state: status.state, reason: status.reason, at: status.at,
        added: status.added.map(row => row.id), existing: status.existing,
      } : null,
    }))] });
    records.set(item.id, item);
    onChange?.();
  }

  function schedule(delay = pollMs) {
    clearTimeout(timer);
    if (eligible() && [...records.values()].some(follows)) {
      timer = setTimeout(() => { void refresh(); }, delay);
    }
  }

  function eligible() {
    return !signal.aborted && document.visibilityState !== 'hidden';
  }

  function retry(id: string) {
    const running = pending.get(id);
    if (running) return running;
    if (signal.aborted || !records.has(id)) return Promise.resolve();
    const work = Promise.resolve().then(async () => {
      for (let item = records.get(id); item && live(item); item = records.get(id)) {
        const stop = item.sent;
        const content = stop ? (item.stopSent ? null : item.stopBody) : item.body;
        if (content === null) return;
        const path = `requests/${id}${stop ? '.stop' : ''}.json`;
        try {
          const conflict = await writePinned({
            target: { repo, branch }, signal, createOnly: {
              path, content, readOptions: { ...addRequestReadOptions(path, id), expectedSize: utf8.encode(content).length },
            },
            message: stop ? 'Stop adding a paper' : 'Ask Scout to add a paper', maxAttempts: 4,
            checkOwnership: () => {
              signal.throwIfAborted();
              const current = records.get(id);
              if (!current || !live(current) || !readQueue().some(row => isRecord(row) && row.id === id)) {
                throw new Error('Add request is no longer queued');
              }
            },
            acknowledge: () => undefined,
          }, request).then(() => false, (error: unknown) => {
            if (error instanceof GitHubCreateConflict) return true;
            throw error;
          });
          const current = records.get(id);
          if (!current || !live(current)) return;
          store(conflict ? {
            ...current, unsent: false, ended: Date.now(),
            status: { state: 'failed', reason: 'unsaved', at: stamp(), next_at: null, added: [], existing: [] },
          } : { ...current, unsent: false, sent: true, stopSent: stop });
        } catch {
          const current = records.get(id);
          if (current && live(current)) {
            records.set(id, { ...current, unsent: true });
            onChange?.();
          }
          return;
        }
      }
    }).finally(() => {
      pending.delete(id);
      if (!polling) schedule();
    });
    pending.set(id, work);
    return work;
  }

  function start(input: string, destination?: Destination) {
    signal.throwIfAborted();
    const active = [...records.values()].find(live);
    if (active) return active.id;
    const id = hex(crypto.getRandomValues(new Uint8Array(16)));
    const at = stamp();
    const bytes = encodeAddRequest(id, at, input, false);
    const clipped = readObject(bytes, addRequestCap).input;
    if (typeof clipped !== 'string') throw new Error('Invalid Add input');
    store({
      id, kind: 'add', input: clipped, at, star: false, body: text.decode(bytes),
      sent: false, stopAt: null, stopBody: null, stopSent: false, unsent: false, ended: null,
      status: null, gone: false, quiet: false, destination: destination ? { ...destination, job: id, input: clipped } : null,
    });
    void retry(id);
    return id;
  }

  function stop(id: string) {
    const item = records.get(id);
    if (!item || !live(item)) return Promise.resolve();
    if (!item.stopAt) {
      const stopAt = stamp();
      store({ ...item, stopAt, stopBody: text.decode(encodeStopRequest(id, stopAt)) });
    }
    return retry(id);
  }

  function updateDestination(id: string, change: DestinationChange | null) {
    const item = records.get(id);
    if (!item?.destination) return;
    const { job, input, listId, list: oldList, ids: oldIds, waiting: oldWaiting } = item.destination;
    const { list = oldList, ids = oldIds, waiting = oldWaiting } = change ?? {};
    store({ ...item, destination: change === null ? null : {
      job, input, listId, list, ...(ids && { ids: [...ids] }), ...(waiting !== undefined && { waiting }),
    } });
  }

  function refresh() {
    if (polling) return polling;
    if (!eligible()) return Promise.resolve();
    polling = Promise.resolve().then(async () => {
      const tracked = [...records.values()].filter(follows);
      for (const r of tracked) {
        if (!eligible()) return;
        if (live(r) && (!r.sent || (r.stopAt && !r.stopSent))) await retry(r.id);
      }
      const ready = tracked.map(({ id }) => records.get(id))
        .filter((r): r is Request => !!r && follows(r) && (r.sent || r.quiet));
      if (!eligible() || !ready.length) return;
      const head = await reader.head();
      for (const r of ready) {
        const { id } = r;
        if (!eligible()) return;
        try {
          const path = `requests/${id}.status.json`;
          const previous = statusFiles.get(id);
          const cache = previous && {
            getFile: (name: string, { sha, size }: { sha: string; size: number }) => Promise.resolve(
              name === path && previous.sha === sha && previous.bytes.length === size ? previous.bytes : null,
            ),
            putFile: () => Promise.resolve(false),
          };
          const file = await reader.readAt(head, path, { ...addRequestReadOptions(path, id), ...(cache && { cache }) });
          if (!eligible()) return;
          if (file) {
            if (file.bytes === previous?.bytes) continue;
            statusFiles.set(id, file);
            const status = statusFrom(id, file.bytes);
            const current = records.get(id);
            if (current && follows(current)) {
              const ended = terminal(status) ? current.ended ?? Date.now() : null;
              try { store({ ...current, sent: true, status, ended }); } catch {
                statusFiles.delete(id);
              }
              if (ended !== null) statusFiles.delete(id);
            }
          } else if (r.status || r.ended !== null) {
            const path = `requests/${id}.json`;
            if (await reader.readAt(head, path, addRequestReadOptions(path, id)) || !eligible()) continue;
            const current = records.get(id);
            if (current && follows(current)) store({ ...current, gone: true, ended: current.ended ?? Date.now(), status: null });
            statusFiles.delete(id);
          }
        } catch {
          // Keep the last verified status if the worker read cannot be used.
        }
      }
    }).catch(() => undefined).finally(() => {
      polling = undefined;
      schedule();
    });
    return polling;
  }

  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    records.clear();
    other.length = 0;
    pending.clear();
    statusFiles.clear();
    onChange?.();
  }, { once: true });
  document.addEventListener('visibilitychange', () => { schedule(resumeMs); }, { signal });
  schedule();
  return { start, stop, retry, refresh, updateDestination, items: () => structuredClone([...records.values()]) };
}
