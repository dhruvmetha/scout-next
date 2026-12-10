import { databaseTransaction, openDatabase } from '../platform/database';
import { canonicalJson } from './canonical-json';
import {
  encodePaperNotes, indexCounts, mergeNotesIndex, mergePaperNotes, readNotesIndex, readPaperNotes,
  type NotesIndex, type PaperNotes,
} from './formats/notes';
import { parseStrictJson } from './json';
import { type openFixtureLibrary } from './library';
import {
  readLocalNotesFile, localUploadRemoved, noteRevision, notesFileLimit, readNoteUndoGuards, readStoredPaperNotes,
  uploadStateFile, type NotesVault,
} from './notes-sync';
import { decryptJson, encryptJson } from './vault';

type FixtureSession = ReturnType<typeof openFixtureLibrary>;
type Collection = 'entries' | 'annos' | 'ink';
type NoteItem = PaperNotes[Collection][number];

export type NoteItemEdit = {
  collection: Collection;
  itemId: string;
  baseline: NoteItem | null;
  fields: Record<string, unknown> | null;
};

type IndexUpdate = Pick<NotesIndex, 'colors' | 'reading'>;
type SaveStatus = { local: 'saved' | 'unchanged'; sync: Promise<'synced' | 'pending'> };
type ItemUndo = {
  paperId: string;
  collection: Collection;
  itemId: string;
  prior: NoteItem | null;
  owner: Awaited<ReturnType<typeof noteRevision>>;
  refs: PaperNotes['annos'];
};
type ColorUndo = { colors: { name: string; prior: string | undefined; label: string }[]; at: string };

const indexName = '_index.json';
const pendingUndo = new WeakMap<NotesVault['generation'], {
  session: FixtureSession;
  operations: Map<string, ItemUndo | ColorUndo>;
}>();

function emptyPaper(id: string): PaperNotes {
  return { v: 1, id, entries: [], annos: [], ink: [], deleted: {} };
}

function nextStamp(...previous: (string | undefined)[]) {
  const times = previous.flatMap(value => value && Number.isFinite(Date.parse(value)) ? [Date.parse(value) + 1] : []);
  return new Date(Math.max(Date.now(), ...times)).toISOString();
}

function citedIds(texts: (string | undefined)[]) {
  return new Set(texts.flatMap(text => Array.from((text ?? '').matchAll(/\[\[cite:([\w-]+)/g), match => match[1])));
}

function sameField(left: unknown, right: unknown) {
  return canonicalJson({ value: left }) === canonicalJson({ value: right });
}

export function openReaderNotes(session: FixtureSession, vault: NotesVault, paperId: string) {
  if (typeof session.flushNotes !== 'function') throw new Error('Reader notes require a fixture session');
  const { key, generation } = vault;
  const notesVault = { key, generation, meta: { salt: vault.meta.salt } };
  const signal = AbortSignal.any([session.signal, generation.signal]);
  signal.throwIfAborted();
  readPaperNotes(paperId + '.json', emptyPaper(paperId));

  let scope = pendingUndo.get(generation);
  if (!scope) {
    const operations = new Map<string, ItemUndo | ColorUndo>();
    scope = { session, operations };
    pendingUndo.set(generation, scope);
    signal.addEventListener('abort', () => { operations.clear(); }, { once: true });
  }
  if (scope.session !== session) throw new Error('Reader notes vault belongs to another session');
  const { operations } = scope;

  async function withDatabase<T>(work: (db: IDBDatabase) => Promise<T>) {
    const db = await openDatabase('scholar_notes', signal);
    try {
      const result = await work(db);
      signal.throwIfAborted();
      return result;
    } finally {
      db.close();
    }
  }

  async function compareAndWrite(
    db: IDBDatabase, captured: ReadonlyMap<string, unknown>, replacements: ReadonlyMap<string, unknown>,
  ) {
    return await databaseTransaction(db, ['files'], 'readwrite', tx => {
      const result = { result: false };
      const store = tx.objectStore('files');
      let remaining = captured.size;
      let matches = true;
      for (const [name, expected] of captured) {
        const get = store.get(name);
        get.onsuccess = () => {
          matches &&= JSON.stringify(get.result) === JSON.stringify(expected);
          if (--remaining !== 0 || !matches || signal.aborted) return;
          for (const [name, row] of replacements) store.put(row, name);
          result.result = true;
        };
      }
      return result;
    }, signal) === true;
  }

  async function load<T>(
    db: IDBDatabase, name: string, validate: (value: unknown, iv: string) => T, empty: T, showCached?: (value: T) => void,
  ) {
    for (;;) {
      const captured = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(name), signal);
      const row = captured === undefined ? undefined : readLocalNotesFile(captured);
      const local = row && validate(await decryptJson(key, row.env), row.env.iv);
      let record = row;
      let value = local ?? empty;
      const before = new Map([[name, captured]]);
      if (!row?.dirty) {
        if (local !== undefined && showCached) {
          if (!await compareAndWrite(db, before, new Map())) continue;
          signal.throwIfAborted();
          showCached(local);
        }
        try {
          const remote = await session.readAt(await session.head(), 'annotations/' + name);
          if (remote && remote.sha !== row?.sha) {
            const env = parseStrictJson(remote.text ?? '');
            const remoteRow = readLocalNotesFile({ env, sha: remote.sha, base: null, dirty: false });
            const decoded = validate(await decryptJson(key, env), remoteRow.env.iv);
            if (!row || remoteRow.env.updated >= row.env.updated) {
              record = { ...remoteRow, base: remoteRow.env.updated };
              value = decoded;
            }
          }
        } catch (error) {
          if (row === undefined) throw error;
        }
      }
      signal.throwIfAborted();
      const changed = record !== row;
      if (await compareAndWrite(db, before, changed ? new Map([[name, record]]) : new Map())) {
        return { value, row: record, captured: changed ? record : captured };
      }
    }
  }

  function loadPaper(db: IDBDatabase, id: string, showCached?: (value: PaperNotes) => void) {
    const name = id + '.json';
    return load(db, name, (value, iv) => readStoredPaperNotes(name, value, iv, generation), emptyPaper(id), showCached);
  }

  function loadIndex(db: IDBDatabase) {
    return load(db, indexName, readNotesIndex, { v: 1, papers: {}, colors: {} });
  }

  async function stage(value: unknown, previous?: ReturnType<typeof readLocalNotesFile>, undo = previous?.undo) {
    const env = await encryptJson(key, value);
    if (JSON.stringify(env).length > notesFileLimit) throw new Error('Encrypted notes file exceeds its size limit');
    return { env, sha: previous?.sha ?? null, base: previous?.base ?? null, dirty: true,
      ...(undo == null ? {} : { undo }),
    };
  }

  function status(saved: boolean, pending = saved): SaveStatus {
    signal.throwIfAborted();
    return {
      local: saved ? 'saved' : 'unchanged',
      sync: pending ? session.flushNotes(notesVault).then(() => 'synced', () => 'pending') : Promise.resolve('synced'),
    };
  }

  async function saveItem(id: string, change: NoteItemEdit, inverse?: ItemUndo) {
    const { collection, itemId, baseline, fields } = change;
    const name = id + '.json';
    const stateName = uploadStateFile(id);
    const intended = baseline && fields && !inverse
      ? Object.entries(fields).filter(([field, value]) => !sameField(value, baseline[field]))
      : [];
    return withDatabase(async db => {
      for (;;) {
        const [paper, index] = await Promise.all([loadPaper(db, id), loadIndex(db)]);
        const prior = paper.value[collection].find(item => item.id === itemId) ?? null;
        const owner = await noteRevision(paper.value, itemId);
        const owns = inverse
          ? inverse.owner.at === owner.at && inverse.owner.content === owner.content
          : baseline ? prior !== null && baseline.id === itemId && (fields === null
            ? canonicalJson(prior) === canonicalJson(baseline)
            : intended.length > 0 && intended.every(([field]) => sameField(prior[field], baseline[field])))
            : owner.content === '' && fields !== null;
        if (!owns) return { saved: false, pending: !!(paper.row?.dirty || index.row?.dirty), operation: null };

        let removed = index.value.uploads?.[id]?.deleted === true;
        if (stateName && !removed) {
          const uploads = await openDatabase('scholar_upload_state', signal);
          try {
            removed = await localUploadRemoved(uploads, stateName, key, signal);
          } finally {
            uploads.close();
          }
        }

        const stamp = nextStamp(owner.at, index.value.papers[id]?.updated,
          ...paper.value.annos.filter(anno => anno.kind === 'ref').map(anno => anno.updated));
        const items: unknown[] = paper.value[collection].filter(item => item.id !== itemId);
        const deleted = { ...paper.value.deleted, ...(fields === null && { [itemId]: stamp }) };
        if (fields !== null) items.push({
          ...(inverse || !baseline ? fields : { ...prior, ...Object.fromEntries(intended) }),
          ...(inverse ? {} : { created: prior ? prior.created : stamp }), id: itemId, updated: stamp,
        });
        const edited = readPaperNotes(name, { ...paper.value, [collection]: items, deleted });
        const refs: PaperNotes['annos'] = [];
        if (fields === null) {
          const owned = citedIds([typeof prior?.text === 'string' ? prior.text : undefined,
            typeof prior?.note === 'string' ? prior.note : undefined]);
          const remaining = citedIds([...edited.entries.map(entry => entry.text), ...edited.annos.map(anno => anno.note)]);
          for (const anno of edited.annos) {
            if (anno.kind !== 'ref' || !owned.has(anno.id) || remaining.has(anno.id)) continue;
            refs.push(anno);
            edited.deleted[anno.id] = stamp;
          }
        }
        const guards = removed ? {} : await readNoteUndoGuards(key, paper.row?.undo);
        const restored = inverse?.refs.filter(anno => paper.value.deleted[anno.id] === inverse.owner.at &&
          !paper.value.annos.some(current => current.id === anno.id)) ?? [];
        const restore = !!inverse && fields !== null && !prior;
        for (const anno of restored) edited.annos.push({ ...anno, updated: stamp });
        const merged = mergePaperNotes(paper.value, edited, removed);
        if (!removed) {
          if (restore) Reflect.deleteProperty(merged.deleted, itemId);
          if (inverse) guards[itemId] = { owner, inverse: stamp, ...(restore && { restore: true }) };
          else Reflect.deleteProperty(guards, itemId);
          for (const anno of restored) {
            Reflect.deleteProperty(merged.deleted, anno.id);
            guards[anno.id] = {
              owner: await noteRevision(paper.value, anno.id), inverse: stamp, restore: true, refFor: itemId,
            };
          }
        }
        const counts = { ...index.value.papers[id], ...indexCounts(merged), updated: stamp };
        const updatedIndex = readNotesIndex({ ...index.value, papers: { ...index.value.papers, [id]: counts } });

        // Keep ownership checks encrypted across offline retries.
        const undo = Object.keys(guards).length ? await encryptJson(key, guards) : null;
        const [paperRow, indexRow] = await Promise.all([
          stage(encodePaperNotes(merged), paper.row, undo), stage(updatedIndex, index.row),
        ]);
        const before = new Map([[name, paper.captured], [indexName, index.captured]]);
        const after = new Map<string, unknown>([[name, paperRow], [indexName, indexRow]]);
        if (await compareAndWrite(db, before, after)) {
          const operation = removed ? null : { paperId: id, collection, itemId, prior, refs, owner: await noteRevision(merged, itemId) };
          return { saved: true, pending: true, operation };
        }
      }
    });
  }

  function saveIndex(update: IndexUpdate, inverse?: ColorUndo) {
    return withDatabase(async db => {
      for (;;) {
        const { value, row, captured } = await loadIndex(db);
        const before = value.colors ?? {};
        const edits = Object.entries(update.colors ?? {}).filter(([name, label]) => before[name] !== label);
        const colors = { ...before, ...Object.fromEntries(edits) };
        const restored = inverse?.colors.filter(({ name, label }) => before[name] === label) ?? [];
        for (const { name, prior } of restored) {
          if (prior === undefined) Reflect.deleteProperty(colors, name);
          else colors[name] = prior;
        }
        const at = nextStamp(value.colorsUpdated);
        const patch = readNotesIndex({
          v: 1, papers: {}, ...(update.reading && { reading: update.reading }),
          ...(edits.length || restored.length ? { colors, colorsUpdated: at } : {}),
        });
        const merged = mergeNotesIndex(value, patch);
        const edited = {
          ...value, ...(patch.colors && { colors: merged.colors, colorsUpdated: merged.colorsUpdated }),
          ...(patch.reading && { reading: merged.reading }),
        };
        if (canonicalJson(value) === canonicalJson(edited)) return null;

        const guards = await readNoteUndoGuards(key, row?.undo);
        for (const [name] of edits) {
          const prior = guards[name];
          guards[name] = {
            owner: { at, content: prior?.colorEdit ? prior.owner.content : canonicalJson(before[name]) },
            inverse: at, colorEdit: true,
          };
        }
        for (const { name, label } of restored) {
          guards[name] = { owner: { at: inverse?.at ?? '', content: label }, inverse: at };
        }
        const undo = Object.keys(guards).length ? await encryptJson(key, guards) : null;
        const replacement = await stage(edited, row, undo);
        if (await compareAndWrite(db, new Map([[indexName, captured]]), new Map([[indexName, replacement]]))) {
          return { colors: edits.map(([name, label]) => ({ name, label, prior: before[name] })), at };
        }
      }
    });
  }

  return {
    read() {
      const { promise, resolve, reject } = Promise.withResolvers<PaperNotes>();
      void withDatabase(async db => (await loadPaper(db, paperId, resolve)).value).then(resolve, reject);
      return promise;
    },
    async updateIndex(update: IndexUpdate) {
      const operationId = crypto.randomUUID();
      const saved = await saveIndex(structuredClone(update));
      signal.throwIfAborted();
      if (saved?.colors.length) operations.set(operationId, saved);
      return { operationId, ...status(saved !== null) };
    },
    async edit(edit: NoteItemEdit) {
      const change = structuredClone(edit);
      const operationId = crypto.randomUUID();
      const saved = await saveItem(paperId, change);
      signal.throwIfAborted();
      if (saved.operation) operations.set(operationId, saved.operation);
      return { operationId, ...status(saved.saved, saved.pending) };
    },
    async undo(operationId: string) {
      signal.throwIfAborted();
      const operation = operations.get(operationId);
      if (!operation) return status(false);
      const saved = 'paperId' in operation
        ? await saveItem(operation.paperId, {
          collection: operation.collection, itemId: operation.itemId, baseline: operation.prior, fields: operation.prior,
        }, operation)
        : await saveIndex({}, operation);
      operations.delete(operationId);
      return saved && 'saved' in saved ? status(saved.saved, saved.pending) : status(saved !== null);
    },
  };
}
