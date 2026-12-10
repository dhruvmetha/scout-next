import { databaseTransaction, openDatabase } from '../platform/database';
import { readStorage, withStorageLock, writeStorage } from '../platform/storage';
import { type Catalog } from './catalog';
import { interestFields, machineLanes, mergeListDefinitions, readListDefinitions, readingListsPath, resolveListName } from './formats/lists';
import { mergeNotesIndex, readNotesIndex, type NotesIndex } from './formats/notes';
import { isRecord, parseStrictJson } from './json';
import { type openFixtureLibrary } from './library';
import { readLocalNotesFile, type NotesVault } from './notes-sync';
import { writePinned } from './pinned-write';
import { decryptJson, encryptJson } from './vault';

const metaKey = 'scholar_list_meta_v1';
const evidenceKey = 'scholar_list_evidence_v1';
const index = '_index.json';
const toRead = 'To read';
const readingList = 'Reading list';
const target = { repo: 'example-owner/fixture-library', branch: 'main' };
const emptyIndex: NotesIndex = { v: 1, papers: {} };
const exclusionLimit = 500;

type Definitions = ReturnType<typeof readListDefinitions>;
type ListRows = NonNullable<NotesIndex['lists']>;
type ListData = { added: Readonly<Record<string, string>>; notFor: readonly string[] };
type ListChanges = {
  added?: Readonly<Record<string, string | null>>;
  notFor?: ReadonlyMap<string, boolean>;
  interests?: readonly string[];
  move?: { from: string; before: ListData; after: ListData };
};

function listMap(key: string) {
  try {
    const value = readStorage('local', key);
    return isRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function storedLists() {
  return readNotesIndex({ ...emptyIndex, lists: listMap(metaKey) }).lists;
}

export function definitionFor(lists: Definitions, name: string) {
  return Object.entries(lists).find(([, row]) => row.name === name && !row.deleted);
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function listData(row: ListRows[string] | undefined) {
  return {
    added: Object.fromEntries(Object.entries(isRecord(row?.added) ? row.added : {}).flatMap(([paper, date]) =>
      isDate(date) ? [[paper, date] as const] : [])),
    notFor: (Array.isArray(row?.notFor) ? row.notFor : []).filter((value): value is string => typeof value === 'string'),
  };
}

function editListData(current: ListData, changes: ListChanges) {
  const dates = new Map(Object.entries(current.added));
  const exclusions = new Set(current.notFor);
  const move = changes.move;
  if (move) {
    const before = new Map(Object.entries(move.before.added));
    const after = new Map(Object.entries(move.after.added));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (dates.get(id) !== before.get(id)) continue;
      const date = after.get(id);
      if (date) dates.set(id, date);
      else dates.delete(id);
    }
    for (const id of new Set([...move.before.notFor, ...move.after.notFor])) {
      if (exclusions.has(id) !== move.before.notFor.includes(id)) continue;
      if (move.after.notFor.includes(id)) exclusions.add(id);
      else exclusions.delete(id);
    }
  }
  for (const [paper, date] of Object.entries(changes.added ?? {})) {
    if (date) dates.set(paper, date);
    else dates.delete(paper);
  }
  for (const [paper, excluded] of changes.notFor ?? []) {
    if (excluded) exclusions.add(paper);
    else exclusions.delete(paper);
  }
  return { added: Object.fromEntries(dates), notFor: [...exclusions].slice(-exclusionLimit) };
}

function listRecord(names: readonly string[], records: NotesIndex['lists']) {
  return names.map(name => records?.[name]).find(entry => entry && !entry.deleted);
}

export function localListAddedDate(names: readonly string[], paperId: string) {
  const added = listRecord(names, storedLists())?.added;
  const date = isRecord(added) && Object.hasOwn(added, paperId) ? added[paperId] : undefined;
  return isDate(date) ? date : null;
}

export async function openListMetadata(
  session: ReturnType<typeof openFixtureLibrary>, catalog: Pick<Catalog, 'head' | 'lists' | 'papers'>, vault?: NotesVault,
) {
  const { signal } = session;
  signal.throwIfAborted();
  const notesSignal = vault && AbortSignal.any([signal, vault.generation.signal]);
  let { lists } = catalog;
  let local = storedLists();
  let encrypted: NotesIndex['lists'];
  const members = new Map<string, string[]>();
  for (const paper of catalog.papers) {
    if (paper._goneRemote) continue;
    for (const name of new Set((paper.user_lists ?? '').split('|'))) {
      if (name) {
        const dates = members.get(name) ?? [];
        if (isDate(paper.date_found)) dates.push(paper.date_found);
        members.set(name, dates);
      }
    }
  }

  async function readIndex(db: IDBDatabase, key: CryptoKey, head?: string) {
    const stored = await databaseTransaction(db, ['files'], 'readonly', tx => tx.objectStore('files').get(index), notesSignal);
    const cached = stored === undefined ? undefined : readLocalNotesFile(stored);
    if (!cached?.dirty) {
      try {
        const file = await session.readAt(head ?? await session.head(), 'annotations/' + index);
        if (file) {
          const env = parseStrictJson(file.text ?? '');
          if (!isRecord(env) || !isDate(env.updated)) throw new Error('Invalid encrypted notes index');
          if (!cached || env.updated >= cached.env.updated) {
            return { stored, value: readNotesIndex(await decryptJson(key, env)), base: env.updated };
          }
        }
      } catch (error) {
        notesSignal?.throwIfAborted();
        if (!cached) throw error;
      }
    }
    return { stored, value: cached ? readNotesIndex(await decryptJson(key, cached.env)) : emptyIndex, base: cached?.base ?? null };
  }

  if (vault && notesSignal && !notesSignal.aborted) {
    const db = await openDatabase('scholar_notes', notesSignal);
    try {
      encrypted = (await readIndex(db, vault.key, catalog.head)).value.lists;
      notesSignal.throwIfAborted();
    } finally {
      db.close();
    }
  }
  const evidence = new Map(Object.entries(listMap(evidenceKey)));
  const beforeEvidence = JSON.stringify(Object.fromEntries(evidence));
  for (const name of new Set([...evidence.keys(), ...Object.keys(local ?? {}), ...Object.keys(encrypted ?? {}), ...members.keys()])) {
    if (name === toRead || machineLanes.includes(name) || definitionFor(lists, name)) {
      evidence.delete(name);
    } else {
      const prior = evidence.get(name);
      const filled = members.has(name);
      evidence.set(name, { filled, gone: !filled && (!isRecord(prior) || prior.filled === true || prior.gone === true) });
    }
  }
  const currentEvidence = JSON.stringify(Object.fromEntries(evidence));
  if (beforeEvidence !== currentEvidence) writeStorage('local', evidenceKey, currentEvidence);

  function mergedRecords(device = local, notes = encrypted) {
    return mergeNotesIndex({ ...emptyIndex, ...(device && { lists: device }) },
      { ...emptyIndex, ...(!notesSignal?.aborted && notes && { lists: notes }) }).lists;
  }

  function storedListData(name: string) {
    const row = mergedRecords()?.[name];
    if (row && !row.deleted) return listData(row);
  }

  function restorableList(name: string) {
    const row = storedLists()?.[name];
    const kept = row?.restore;
    if (!row?.deleted || !isRecord(kept) || typeof kept.definition !== 'string'
      || !Array.isArray(kept.ids) || !kept.ids.every((id): id is string => typeof id === 'string')) return;
    const definition = lists[kept.definition];
    if (!definition?.deleted || definition.name !== name || resolveListName(lists, name) !== null
      || Object.values(lists).some(row => row.restores === kept.definition)) return;
    return { definition: kept.definition, ids: kept.ids, ...listData(isRecord(kept.meta) ? kept.meta : undefined) };
  }

  async function saveIndex(editVault: NotesVault | undefined, changes: (value: NotesIndex) => ListRows) {
    if (!editVault || !notesSignal) return;
    notesSignal.throwIfAborted();
    await withStorageLock('scholar_notes:push', { signal: notesSignal }, async () => {
      const db = await openDatabase('scholar_notes', notesSignal);
      try {
        for (;;) {
          const { stored, value, base } = await readIndex(db, editVault.key);
          const { lists: merged } = mergeNotesIndex(value, { ...emptyIndex, lists: changes(value) });
          const env = await encryptJson(editVault.key, { ...value, lists: merged });
          const changed = await databaseTransaction(db, ['files'], 'readwrite', tx => {
            const store = tx.objectStore('files');
            const read = store.get(index);
            const result = { result: false };
            read.onsuccess = () => {
              // Encryption can yield to an independent note save.
              const latest: unknown = read.result;
              if (JSON.stringify(latest) !== JSON.stringify(stored)) return;
              store.put({ env, base, dirty: true, sha: null }, index);
              result.result = true;
            };
            return result;
          }, notesSignal);
          if (changed) {
            encrypted = merged;
            break;
          }
        }
      } finally {
        db.close();
      }
    });
    await session.flushNotes(editVault);
    notesSignal.throwIfAborted();
  }

  async function recordListDeletion(name: string, id: string, ids: readonly string[], data: ListData | undefined, undone: boolean) {
    const editVault = notesSignal?.aborted ? undefined : vault;
    return withStorageLock(metaKey, { signal }, async () => {
      const definition = lists[id];
      if (!definition?.deleted || definition.name !== name || resolveListName(lists, name) !== null) return;
      const tombstone = { deleted: true, at: new Date().toISOString() };
      const { created, interest, interests } = definition;
      const meta = { added: data?.added ?? {}, notFor: data?.notFor ?? [], ...interestFields(interest, interests) };
      local = { ...storedLists(), [name]: {
        ...tombstone, restore: { ids, meta, definition: id, created, interest, tab: false, undone },
      } };
      writeStorage('local', metaKey, local);
      await saveIndex(editVault, () => ({ [name]: tombstone }));
    });
  }

  function listMetadata(input: string, id?: string) {
    signal.throwIfAborted();
    const name = input === readingList ? toRead : input;
    if (!name || name.trim() !== name || name.includes('|') || machineLanes.includes(name)) return null;
    if (id && id !== 'to-read' && !Object.hasOwn(lists, id)) return null;
    const canonical = resolveListName(lists, name, id ?? (name === toRead ? 'to-read' : undefined));
    if (!canonical) return null;
    const [definitionId, definition] = id && id !== 'to-read' ? [id, lists[id]] : definitionFor(lists, canonical) ?? [];
    const names = definition?.names ?? [canonical];
    const dates = names.flatMap(alias => members.get(alias) ?? []).sort();
    const records = mergedRecords();
    const row = listRecord([canonical, ...names], records);
    const status = evidence.get(canonical);
    if (canonical !== toRead && !definition && (isRecord(status) && status.gone === true || !row && !members.has(canonical))) return null;
    const interest = definition ? definition.interest : typeof row?.interest === 'string' ? row.interest : null;
    const full = definition?.interests ?? row?.interests;
    const interests = interestFields(interest, Array.isArray(full) ? full : undefined).interests ?? (interest ? [interest] : []);
    const created = definition?.created ?? (isDate(row?.created) ? row.created : dates[0] ?? '');
    return {
      id: canonical === toRead ? 'to-read' : definitionId ?? null,
      name: canonical, label: canonical === toRead ? readingList : canonical, names: [...names],
      created, updated: definition?.at ?? row?.at ?? row?.created ?? dates.at(-1) ?? created,
      interest, interests,
      ...listData(row),
    };
  }

  async function updateListMetadata(list: NonNullable<ReturnType<typeof listMetadata>>, changes: ListChanges) {
    signal.throwIfAborted();
    const editVault = notesSignal?.aborted ? undefined : vault;
    const { id, name } = list;
    const at = new Date().toISOString();
    const selected = changes.interests && [...changes.interests];
    const move = changes.move;
    return withStorageLock(metaKey, { signal }, async () => {
      local = storedLists();
      const captured = listMetadata(name, id ?? undefined);
      if (!captured || captured.id !== id) throw new Error('List is no longer available');
      const priorId = id === 'to-read' ? definitionFor(lists, captured.name)?.[0] : id;
      const baseline = (priorId && lists[priorId]) || null;
      const choices = selected ?? (baseline ? baseline.interests : captured.interests.length ? captured.interests : undefined);
      const choice = interestFields(selected ? selected[0] ?? null : captured.interest, choices);
      const created = captured.created || at;
      const previous = local;
      const data = editListData(captured, changes);
      let row: ListRows[string] & ReturnType<typeof interestFields> = { ...local?.[captured.name], ...choice, created, at, deleted: false, ...data };
      delete row.restore;
      const oldName = move && move.from !== captured.name ? { [move.from]: { deleted: true, at } } : {};
      local = { ...local, ...oldName, [captured.name]: row };
      writeStorage('local', metaKey, local);

      let savedName = captured.name;
      let savedId = id;
      if (!baseline || choice.interest !== baseline.interest || JSON.stringify(choice.interests) !== JSON.stringify(baseline.interests)) {
        const definitionId = priorId ?? 'list-' + crypto.randomUUID();
        const next = { ...baseline, ...choice, name: captured.name, names: captured.names, created, at, deleted: false };
        let pending = lists;
        await writePinned({
          target, signal, maxAttempts: 4, message: 'Update reading list metadata', baseline, local: next,
          checkOwnership: () => { signal.throwIfAborted(); },
          async merge(read, was, now) {
            const text = (await read(readingListsPath))?.text ?? null;
            const remote = readListDefinitions(text);
            if (was && (!remote[definitionId] || remote[definitionId].deleted)) {
              local = previous;
              writeStorage('local', metaKey, previous ?? {});
              throw new Error('List is no longer available');
            }
            const merged = mergeListDefinitions(text, new Map([[definitionId, { was, now }]]));
            pending = readListDefinitions(merged.text);
            return [{ path: readingListsPath, content: merged.text }];
          },
          async confirms(read, files) {
            return (await read(readingListsPath))?.text === files[0]?.content;
          },
          acknowledge() {
            lists = pending;
          },
        }, session.request);
        const resolvedId = lists[definitionId] ? definitionId : definitionFor(lists, captured.name)?.[0];
        const saved = resolvedId && lists[resolvedId];
        if (!saved) throw new Error('List is no longer available');
        savedName = saved.name;
        savedId = id === 'to-read' ? id : resolvedId;
        const accepted = interestFields(saved.interest, saved.interests ?? row.interests);
        if (savedName !== captured.name || accepted.interest !== row.interest
          || JSON.stringify(accepted.interests) !== JSON.stringify(row.interests)) {
          row = { ...row, ...accepted };
          local = { ...local, [savedName]: row };
          writeStorage('local', metaKey, local);
        }
      }

      await saveIndex(editVault, value => {
        const prior = value.lists && Object.hasOwn(value.lists, savedName) ? value.lists[savedName] : undefined;
        if (move) {
          const latest = listRecord([savedName, ...captured.names], mergedRecords(previous, value.lists ?? {}));
          const data = editListData(listData(latest), changes);
          row = { ...row, ...data };
          local = { ...local, [savedName]: row };
          writeStorage('local', metaKey, local);
        }
        const next: ListRows[string] = { ...prior, ...row };
        delete next.restore;
        return { ...oldName, [savedName]: next };
      });
      return listMetadata(savedName, savedId ?? undefined);
    });
  }

  return { listMetadata, updateListMetadata, storedListData, recordListDeletion, restorableList };
}
