import type { Catalog } from './catalog';
import { interestNames, mergeInterests, readInterests, type InterestEdit, type InterestInverse } from './formats/directories';
import type { openFixtureLibrary } from './library';
import { writePinned } from './pinned-write';

type Session = ReturnType<typeof openFixtureLibrary>;
type Row = Catalog['interests'][number];
type Level = 'definitely' | 'probably' | 'mildly';
type Fields = { interest_name?: string; notes?: string; related_to?: string; relevance_mapping?: Level };
type Action =
  | { kind: 'add'; name: string; category: 'application' | 'method'; relevance_mapping: Level; notes?: string; related_to?: string }
  | { kind: 'edit'; name: string; fields: Fields }
  | { kind: 'approve' | 'dismiss' | 'remove' | 'restore'; name: string };

const path = 'interests_database.csv';
const target = Object.freeze({ repo: 'example-owner/fixture-library', branch: 'main' });
const noChange = new Error('No interest change');
const status = { approve: 'confirmed', dismiss: 'rejected', remove: 'rejected', restore: 'confirmed' } as const;

export type CapturedInterestEdit = {
  readonly operationId: string;
  readonly kind: Action['kind'] | 'undo';
  readonly target: { readonly repo: string; readonly branch: string };
  readonly signal: AbortSignal;
  readonly edits: readonly InterestEdit[];
};

type Entry = {
  operation: CapturedInterestEdit;
  inverse: readonly InterestInverse[];
  pending: boolean;
  undoable: boolean;
  source?: Entry;
  previousDraft?: Entry;
};

function actionable(row: Row) {
  return row.status === 'suggested' && (row.relevance_mapping === 'probably' || row.relevance_mapping === 'definitely');
}

function eligible(kind: Action['kind'], row: Row) {
  switch (kind) {
    case 'approve':
    case 'dismiss': return actionable(row);
    case 'remove': return row.status === 'confirmed';
    case 'restore': return row.status === 'rejected';
    default: return true;
  }
}

function countSuggestions(rows: readonly Row[]) {
  return rows.filter(actionable).length;
}

function project(catalog: Catalog, edits: readonly InterestEdit[]) {
  return mergeInterests({
    header: Object.keys(catalog.interests[0] ?? { ...edits[0]?.after, aliases: '' }),
    rows: catalog.interests,
  }, edits);
}

export function createInterestActions(session: Session) {
  const { signal } = session;
  const entries = new Map<string, Entry>();
  let running: Entry | undefined;
  let tail = Promise.resolve();

  function stage(kind: CapturedInterestEdit['kind'], edits: readonly InterestEdit[], inverse: readonly InterestInverse[]) {
    const operation = { operationId: crypto.randomUUID(), signal, target, kind, edits };
    const entry: Entry = { operation, inverse, pending: true, undoable: true };
    entries.set(operation.operationId, entry);
    return entry;
  }

  function capture(catalog: Catalog, action: Action) {
    signal.throwIfAborted();
    const name = action.name.trim();
    const day = new Date().toISOString().slice(0, 10);
    const owners = interestNames(catalog.interests);
    const before = action.kind === 'add' ? null : owners.get(name.toLowerCase());
    if (before === undefined || (before && !eligible(action.kind, before))) return;
    let after: Row;
    if (action.kind === 'add') {
      after = {
        interest_name: name, category: action.category, relevance_mapping: action.relevance_mapping,
        status: 'confirmed', related_to: action.related_to ?? '', discovered_from: 'manual: ' + day,
        date_added: day, date_updated: day, notes: action.notes ?? '',
      };
    } else {
      const fields = action.kind === 'edit' ? {
        ...action.fields, ...(action.fields.interest_name !== undefined && { interest_name: action.fields.interest_name.trim() }),
      } : { status: status[action.kind] };
      if (Object.entries(fields).every(([column, value]) => (before?.[column] ?? '') === value)) return;
      after = { ...before, ...fields, date_updated: day };
    }

    const prior = [...entries.values()].filter(entry => {
      const row = (entry.source?.inverse ?? entry.inverse)[0]?.before;
      const identity = row?.interest_name?.trim().toLowerCase();
      return before && identity && owners.get(identity) === before;
    });
    const draft = prior.find(entry => entry.pending && entry !== running && entry.operation.kind === 'add');
    const edit: InterestEdit = { before, after, ...(draft && { draft: true }) };
    const { rows, inverse, changed } = project(catalog, [edit]);
    if (!changed) return;
    const main = inverse[0];
    for (const previous of prior) {
      const owned = (previous.source?.inverse ?? previous.inverse)[0];
      if (owned && (owned.after === null || Object.keys(main?.expected ?? {}).some(column =>
        column !== 'date_updated' && Object.hasOwn(owned.expected, column)))) {
        previous.undoable = false;
        if (!previous.pending) entries.delete(previous.operation.operationId);
      }
    }

    let entry;
    if (draft) {
      const initial = draft.operation.edits[0];
      const renameFrom = initial && 'renameFrom' in initial ? initial.renameFrom : undefined;
      const retired = renameFrom ?? (after.interest_name !== before?.interest_name ? before?.interest_name : undefined);
      entry = stage('add', [{ before: null, after: { ...initial?.after, ...after }, ...(retired && { renameFrom: retired }) }], inverse);
      entry.previousDraft = draft;
      entries.delete(draft.operation.operationId);
    } else {
      entry = stage(action.kind, [edit], inverse);
    }
    return {
      operation: entry.operation,
      catalog: { ...catalog, interests: rows },
      actionableSuggestionCount: countSuggestions(rows),
    };
  }

  function undo(catalog: Catalog, operationId: string) {
    const entry = entries.get(operationId);
    if (!entry?.undoable || entry.source || signal.aborted) return;
    const { rows, changed } = project(catalog, entry.inverse);
    if (!changed) return;
    entry.undoable = false;

    let operation: CapturedInterestEdit | undefined;
    if (entry.pending && entry !== running) {
      entries.delete(operationId);
      const draft = entry.previousDraft;
      if (draft) {
        entries.set(draft.operation.operationId, draft);
        operation = draft.operation;
      }
    } else {
      if (!entry.pending) entries.delete(operationId);
      const pending = stage('undo', entry.inverse, []);
      pending.source = entry;
      operation = pending.operation;
    }
    return { operation, catalog: { ...catalog, interests: rows }, actionableSuggestionCount: countSuggestions(rows) };
  }

  async function persist(operation: CapturedInterestEdit) {
    const entry = entries.get(operation.operationId);
    if (entry?.operation !== operation || !entry.pending) return;
    const edits = entry.source?.inverse ?? operation.edits;
    if (!edits.length || (entry.source && !entry.undoable)) {
      entries.delete(operation.operationId);
      return;
    }

    function checkOwnership() {
      if (operation.signal !== signal || operation.target.repo !== target.repo || operation.target.branch !== target.branch) {
        throw new Error('Fixture session changed');
      }
      signal.throwIfAborted();
      if (entry?.source && !entry.undoable) throw noChange;
    }

    let acknowledged: ReturnType<typeof readInterests> | undefined;
    let candidate: ReturnType<typeof readInterests> | undefined;
    let inverse: readonly InterestInverse[] = [];
    running = entry;
    try {
      await writePinned({
        target, signal, baseline: null, local: edits, checkOwnership,
        maxAttempts: 3, message: 'Update fixture interests',
        acknowledge() { acknowledged = candidate; },
        async merge(read, _baseline, submitted) {
          const file = await read(path);
          if (!file) throw new Error('Missing fixture interests');
          const table = readInterests(file.bytes);
          const primary = submitted[0];
          if (primary?.before && operation.kind !== 'undo') {
            const current = interestNames(table.rows).get(primary.before.interest_name?.trim().toLowerCase() ?? '');
            if (operation.kind in status && current?.status === primary.after?.status) {
              acknowledged = table;
              inverse = [];
              throw noChange;
            }
            if (!current || !eligible(operation.kind, current)) throw new Error('Interest action is stale');
          }
          const merged = mergeInterests(table, submitted);
          inverse = merged.inverse;
          if (!merged.changed) {
            acknowledged = table;
            throw noChange;
          }
          candidate = { ...table, rows: merged.rows };
          return [{ path, content: new TextDecoder().decode(merged.bytes) }];
        },
        confirms: () => Promise.resolve(false),
      }, session.request);
    } catch (error) {
      if (error !== noChange) throw error;
    } finally {
      running = undefined;
    }

    entry.pending = false;
    entry.inverse = acknowledged ? inverse : [];
    if (entry.source || !entry.undoable || !entry.inverse.length) entries.delete(operation.operationId);
    if (!acknowledged) return;
    const rows = acknowledged.rows;
    let interests = rows;
    for (const pending of entries.values()) {
      if (!pending.pending || (pending.source && !pending.undoable)) continue;
      const edits = pending.source?.inverse ?? pending.operation.edits;
      try {
        interests = mergeInterests({ ...acknowledged, rows: interests }, edits).rows;
      } catch {
        // A collision still belongs to the pending save that will report it.
      }
    }
    return { rows, interests, actionableSuggestionCount: countSuggestions(interests) };
  }

  function save(operation: CapturedInterestEdit) {
    const write = tail.then(() => persist(operation));
    tail = write.then(() => undefined, () => undefined);
    return write;
  }

  return { capture, undo, save };
}
