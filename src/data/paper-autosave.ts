import { isPreview } from '../platform/identity';
import { readStorage, removeStorage, writeStorage } from '../platform/storage';
import { readListDefinitions } from './formats/lists';
import { isRecord } from './json';
import { writePaperEdit, type CapturedPaperEdit } from './paper-actions';

const key = 'scholar_unpushed_v1';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const editDelay = 5000;
const retryDelay = 30_000;
const editableFields = ['is_read', 'is_passed', 'is_hidden', 'hide_reason', 'user_lists', 'match_strengths'] as const;

type Session = Parameters<typeof writePaperEdit>[0];
type Status = 'idle' | 'pending' | 'saving' | 'saved' | 'retry' | 'discarded';

function matchesTarget(value: unknown) {
  return isRecord(value) && value.repo === target.repo && value.branch === target.branch;
}

function paperFields(value: unknown) {
  const fields: Partial<Record<(typeof editableFields)[number], string>> = {};
  if (isRecord(value)) {
    for (const field of editableFields) {
      const cell = value[field];
      if (typeof cell === 'string') fields[field] = cell;
    }
  }
  return fields;
}

export function createPaperAutosave(session: Session, canonicalInterest: Parameters<typeof writePaperEdit>[2]) {
  const { signal } = session;
  const active = () => isPreview && !signal.aborted;
  const queued = new Map<string, CapturedPaperEdit>();
  let backup: unknown;
  if (active()) {
    try {
      backup = readStorage('local', key);
    } catch {
      backup = null;
    }
  }
  if (isRecord(backup) && matchesTarget(backup.target) && Array.isArray(backup.edits)) {
    for (const entry of backup.edits as unknown[]) {
      if (!isRecord(entry) || typeof entry.operationId !== 'string' || !entry.operationId
        || !isRecord(entry.papers) || !isRecord(entry.loadedPapers)
        || (entry.listId !== undefined && (typeof entry.listId !== 'string' || !entry.listId))) continue;
      const [paperId, cells] = Object.entries(entry.papers)[0] ?? [];
      if (!paperId) continue;
      const fields = paperFields(cells);
      const baseline = paperFields(entry.loadedPapers[paperId]);
      const keys = Object.keys(fields);
      if (!keys.length || keys.length !== Object.keys(baseline).length
        || !keys.every(field => Object.hasOwn(baseline, field))
        || (fields.user_lists !== undefined) !== (entry.listId !== undefined)) continue;

      let list: CapturedPaperEdit['change']['list'];
      if (entry.listDefs !== undefined) {
        if (!entry.listId || !isRecord(entry.listDefs) || !isRecord(entry.listDefs.edits)) continue;
        const definition = entry.listDefs.edits[entry.listId];
        if (!isRecord(definition) || definition.was !== null) continue;
        const now = definition.now;
        if (!isRecord(now) || now.name !== fields.user_lists || now.interest !== null || now.deleted !== false) continue;
        const { name, names, created, at, interest, deleted } = now;
        try {
          list = readListDefinitions(JSON.stringify({
            schema: 1, lists: { [entry.listId]: { name, names, created, at, interest, deleted } },
          }))[entry.listId];
        } catch {
          continue;
        }
      }
      queued.set(entry.operationId, {
        operationId: entry.operationId, paperId, ...(entry.listId && { listId: entry.listId }),
        baseline: { fields: baseline }, change: { fields, ...(list && { list }) }, target, signal,
      });
    }
  }

  const listeners = new Set<() => void>();
  let state = {
    status: (queued.size ? 'pending' : 'idle') as Status,
    restored: queued.size > 0,
    savedAt: undefined as number | undefined,
  };
  let dueAt = Date.now() + editDelay;
  let serverWaitUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<void> | undefined;

  function publish(status: Status, savedAt = state.savedAt) {
    state = { status, savedAt, restored: state.restored && queued.size > 0 };
    for (const listener of listeners) listener();
  }

  function persist() {
    if (!queued.size) {
      removeStorage('local', key);
      return;
    }
    // Keep Classic's before and after maps per operation so repeated edits to a paper keep their order.
    const edits = [...queued.values()].map(({ operationId, paperId, listId, baseline, change }) => ({
      operationId, listId, papers: { [paperId]: change.fields }, loadedPapers: { [paperId]: baseline.fields },
      ...(listId && change.list && { listDefs: { edits: { [listId]: { was: null, now: change.list } } } }),
    }));
    writeStorage('local', key, { savedAt: new Date().toISOString(), target, edits });
  }

  function arm() {
    clearTimeout(timer);
    if (active() && queued.size && !saving) {
      timer = setTimeout(() => { void save(); }, Math.max(dueAt, serverWaitUntil) - Date.now());
    }
  }

  const writer: Session = {
    ...session,
    async request(url, init) {
      const response = await session.request(url, init);
      if (!response.ok) {
        const after = response.headers.get('Retry-After');
        if (after) {
          const until = /^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after);
          if (Number.isFinite(until)) serverWaitUntil = Math.max(serverWaitUntil, until);
        }
        if (response.headers.get('X-RateLimit-Remaining') === '0') {
          const until = Number(response.headers.get('X-RateLimit-Reset')) * 1000;
          if (Number.isFinite(until)) serverWaitUntil = Math.max(serverWaitUntil, until);
        }
      }
      return response;
    },
  };

  function save(): Promise<void> {
    if (saving) return saving;
    if (!active() || !queued.size || Date.now() < serverWaitUntil) return Promise.resolve();
    clearTimeout(timer);
    const submitted = [...queued.values()];
    saving = Promise.resolve().then(async () => {
      let savedAt = state.savedAt;
      try {
        for (const edit of submitted) {
          signal.throwIfAborted();
          await writePaperEdit(writer, edit, canonicalInterest);
          signal.throwIfAborted();
          savedAt = Date.now();
          queued.delete(edit.operationId);
          persist();
        }
        publish(queued.size ? 'pending' : 'saved', savedAt);
      } catch {
        if (!active()) return;
        dueAt = Date.now() + retryDelay;
        publish('retry', savedAt);
      } finally {
        saving = undefined;
        arm();
      }
    });
    publish('saving');
    return saving;
  }

  if (active()) {
    window.addEventListener('online', () => {
      dueAt = Date.now() + 1000;
      arm();
    }, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void save();
    }, { signal });
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      listeners.clear();
    }, { once: true });
    arm();
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    enqueue(edit: CapturedPaperEdit) {
      if (!active() || edit.signal !== signal || !matchesTarget(edit.target) || queued.has(edit.operationId)) return;
      const list = edit.change.list;
      const change = { fields: paperFields(edit.change.fields), ...(list && { list: {
        name: list.name, names: [...list.names], created: list.created, at: list.at, interest: list.interest, deleted: list.deleted,
      } }) };
      queued.set(edit.operationId, { ...edit, baseline: { fields: paperFields(edit.baseline.fields) }, change });
      persist();
      dueAt = Date.now() + editDelay;
      if (!saving) publish('pending');
      arm();
    },
    save,
    retry: save,
    discard(confirmed: boolean) {
      if (!confirmed || !active() || saving || !queued.size) return false;
      queued.clear();
      persist();
      arm();
      publish('discarded');
      return true;
    },
  };
}
