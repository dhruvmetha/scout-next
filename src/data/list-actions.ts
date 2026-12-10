import { loadCatalog, type Catalog, type Paper } from './catalog';
import { machineLanes, mergeListDefinitions, readingListsPath, resolveListName } from './formats/lists';
import { mergePaperEdits } from './formats/papers';
import { fixtureTarget, type openFixtureLibrary } from './library';
import { definitionFor, openListMetadata } from './list-metadata';
import { type NotesVault } from './notes-sync';
import { destination, membership, newList, newListNameRefusal, readListInputs } from './paper-actions';
import { writePinned } from './pinned-write';
import { scoreParts } from './ranking';

type Action =
  | { kind: 'create'; name: string }
  | { kind: 'restore'; name: string }
  | { kind: 'copy'; sourceId: string; to: { listId: string } | { name: string } }
  | { kind: 'rename'; listId: string; name: string }
  | { kind: 'delete'; listId: string }
  | { kind: 'set-interests'; listId: string; interests: readonly string[] }
  | { kind: 'dismiss-suggestion'; listId: string; paperId: string };

type Definition = Catalog['lists'][string];
type Snapshot = Pick<Catalog, 'head' | 'lists' | 'papers'>;
type Metadata = Awaited<ReturnType<typeof openListMetadata>>;
type ListMetadata = NonNullable<ReturnType<Metadata['listMetadata']>>;
type Membership = { before: string; after: string; date: string | null };
type Receipt = {
  operationId: string;
  listId: string;
  action: Action;
  name: string;
  at: string;
  created?: Definition;
  original?: ListMetadata;
  restore?: NonNullable<ReturnType<Metadata['restorableList']>>;
  members: Map<string, Membership>;
  syncMetadata?: () => Promise<void>;
  adopt: Set<string>;
  membersAcknowledged?: boolean;
  status: 'ready' | 'writing' | 'saved';
};
const stale = new Error('List action is stale');

function copySource(lists: Snapshot['lists'], id: string) {
  return machineLanes.includes(id) ? { name: id, names: [id] } : destination(lists, id);
}

export function createListActions(
  session: ReturnType<typeof openFixtureLibrary>, canonicalInterest: (name: string) => string, vault?: NotesVault,
) {
  const { signal } = session;
  const receipts = new Map<string, Receipt>();

  async function snapshot() {
    const head = await session.head();
    return { head, ...await readListInputs(path => session.readAt(head, path)) };
  }

  function observe({ lists, papers }: Pick<Snapshot, 'lists' | 'papers'>) {
    const byId = new Map(papers.map(paper => [paper.id, paper]));
    for (const [id, receipt] of receipts) {
      if (!receipt.membersAcknowledged && (receipt.status !== 'saved' || receipt.syncMetadata)) continue;
      const { action, listId, members } = receipt;
      const list = destination(lists, listId);
      if (action.kind === 'delete') {
        if (!lists[listId]?.deleted || Object.values(lists).some(row => row.restores === listId)) receipts.delete(id);
      } else if (!list || (action.kind === 'rename' && list.name !== action.name)
        || (action.kind === 'set-interests' && !sameInterests(lists[listId], action.interests))) {
        receipts.delete(id);
      } else if (action.kind === 'copy' || action.kind === 'restore') {
        for (const paperId of members.keys()) {
          const paper = byId.get(paperId);
          if (!paper || paper._goneRemote || !membership(paper, list.names)) members.delete(paperId);
        }
      }
    }
  }

  async function begin(catalog: Catalog, action: Action) {
    if (signal.aborted) return;
    observe(catalog);
    action = { ...action };
    const { lists, papers } = catalog;
    const input = action.kind === 'copy' ? action.to : action;
    const name = 'name' in input ? input.name.trim() : undefined;
    const id = 'listId' in input ? input.listId : undefined;
    const sourceId = action.kind === 'copy' ? action.sourceId : undefined;
    const unresolved = [id, sourceId].filter((key): key is string => key !== undefined
      && !Object.hasOwn(lists, key) && !copySource(lists, key));
    const metadata = unresolved.length || action.kind === 'set-interests' || action.kind === 'dismiss-suggestion' || action.kind === 'restore'
      ? await openListMetadata(session, catalog, vault) : undefined;
    const current = destination(lists, id) ?? (id && unresolved.includes(id) ? metadata?.listMetadata(id) : undefined);
    if (id !== undefined && !current) return;
    if ((action.kind === 'rename' || action.kind === 'delete') && current?.name === 'To read') return;
    const kept = action.kind === 'restore' && name !== undefined ? metadata?.restorableList(name) : undefined;
    if (action.kind === 'restore' && !kept) return;
    if (name !== undefined && action.kind !== 'restore') {
      if (name === current?.name) return;
      const reason = newListNameRefusal(name, lists, papers, id);
      if (reason) return { reason };
    }
    const made = id === undefined && name !== undefined ? newList(name) : undefined;
    const reading = id === 'to-read' && action.kind === 'set-interests' ? definitionFor(lists, 'To read')?.[0] : undefined;
    const listId = reading ?? id ?? made?.listId;
    if (!listId) return;
    if (id === 'to-read' && action.kind === 'set-interests' && !reading) unresolved.push(id);
    const source = sourceId && (copySource(lists, sourceId) ?? (unresolved.includes(sourceId) ? metadata?.listMetadata(sourceId) : undefined));
    if (action.kind === 'copy' && (!source || source.name === current?.name)) return;
    const members = new Map<string, Membership>();
    if (source) {
      for (const paper of papers) {
        if (paper._goneRemote || !membership(paper, source.names)) continue;
        const before = current ? membership(paper, current.names) : '';
        members.set(paper.id, { before, after: before, date: null });
      }
    }
    if (kept) {
      for (const id of kept.ids) {
        members.set(id, { before: '', after: '', date: Object.hasOwn(kept.added, id) ? kept.added[id] ?? null : null });
      }
    }
    const operationId = crypto.randomUUID();
    const at = made?.definition.created ?? new Date().toISOString();
    if (action.kind === 'rename' && name !== undefined) action = { ...action, name };
    if (action.kind === 'set-interests') action = { ...action, interests: [...new Set(action.interests)] };
    const original = current && metadata?.listMetadata(current.name, unresolved.includes(listId) ? undefined : listId);
    if (action.kind === 'dismiss-suggestion') {
      const paper = papers.find(row => row.id === action.paperId);
      if (!original || original.notFor.includes(action.paperId) || !paper || !suggestible(paper, original, catalog)) return;
    }
    if (action.kind === 'set-interests' && sameInterests(lists[listId], action.interests)) return;
    const receipt: Receipt = {
      action, operationId, listId, name: current?.name ?? name ?? '', at, members, status: 'ready', adopt: new Set(unresolved),
      ...(made && { created: made.definition }), ...(original && { original }), ...(kept && { restore: kept }),
    };
    receipts.set(operationId, receipt);

    return {
      operationId,
      get listId() { return receipt.listId; },
      async commit() {
        if (!receipts.has(operationId) || receipt.status !== 'ready' || signal.aborted) return;
        receipt.status = 'writing';
        try {
          if (await run(receipt, false)) {
            receipt.status = 'saved';
            return operationId;
          }
          receipts.delete(operationId);
        } finally {
          if (receipt.status === 'writing') receipt.status = 'ready';
        }
      },
    };
  }

  async function undo(operationId: string) {
    const receipt = receipts.get(operationId);
    if (!receipt || signal.aborted || receipt.status === 'writing') return false;
    if (receipt.status === 'ready') return !receipt.syncMetadata && receipts.delete(operationId);
    receipt.status = 'writing';
    try {
      const undone = await run(receipt, true);
      receipts.delete(operationId);
      return undone;
    } finally {
      receipt.status = 'saved';
    }
  }

  async function sync(receipt: Receipt) {
    await receipt.syncMetadata?.();
    delete receipt.syncMetadata;
    return true;
  }

  async function run(receipt: Receipt, inverse: boolean) {
    if (receipt.syncMetadata) return sync(receipt);
    for (const id of receipt.adopt) {
      const catalog = await snapshot();
      const metadata = await openListMetadata(session, catalog, vault);
      const name = id === 'to-read' ? 'To read' : id;
      const list = metadata.listMetadata(name);
      if (!list || list.name !== name || Object.values(catalog.lists).some(row => row.deleted && row.names.includes(name))) return false;
      const saved = list.id && list.id !== 'to-read' ? list : await metadata.updateListMetadata(list, {});
      const adopted = saved?.id === 'to-read'
        ? definitionFor((await snapshot()).lists, name)?.[0] : saved?.id;
      if (!adopted) return false;
      if (receipt.listId === id) receipt.listId = adopted;
      if (receipt.action.kind === 'copy' && receipt.action.sourceId === id) receipt.action.sourceId = adopted;
      receipt.adopt.delete(id);
    }
    const { action, listId, name, original, created, members } = receipt;
    const at = inverse ? new Date().toISOString() : receipt.at;
    if (action.kind === 'dismiss-suggestion') {
      const catalog = await loadCatalog(session);
      const list = destination(catalog.lists, listId);
      if (!list) return false;
      const metadata = await openListMetadata(session, catalog, vault);
      const current = metadata.listMetadata(list.name, listId);
      if (!current || current.notFor.includes(action.paperId) !== inverse) return false;
      const paper = catalog.papers.find(row => row.id === action.paperId);
      if (!inverse && (!paper || !suggestible(paper, current, catalog))) return false;
      receipt.syncMetadata = async () => {
        await metadata.updateListMetadata(current, { notFor: new Map([[action.paperId, !inverse]]) });
      };
      return sync(receipt);
    }

    const renamed = action.kind === 'rename';
    const restore = inverse && action.kind === 'delete' ? newList(name).listId
      : !inverse && action.kind === 'restore' ? listId : undefined;
    const previousId = !inverse && receipt.restore ? receipt.restore.definition : listId;
    const targetId = restore ?? listId;
    let previousMetadata = receipt.restore ?? original;
    let renameBaseline: ReturnType<Metadata['storedListData']>;
    if (renamed || (action.kind === 'delete' && !inverse) || (inverse && created)) {
      const catalog = await snapshot();
      const current = destination(catalog.lists, listId);
      if (!current) return false;
      const metadata = await openListMetadata(session, catalog, vault);
      previousMetadata = metadata.listMetadata(current.name, listId) ?? undefined;
      if (renamed) renameBaseline = metadata.storedListData(inverse ? name : action.name) ?? previousMetadata;
    }
    const result = { changed: new Map<string, Membership>(), removed: false };
    try {
      await writePinned({
        target: fixtureTarget, signal, maxAttempts: 4, message: 'Update reading list',
        baseline: receipt, local: inverse,
        checkOwnership() { signal.throwIfAborted(); },
        acknowledge() {
          if (!inverse && (action.kind === 'copy' || action.kind === 'restore')) {
            receipt.members = result.changed;
            receipt.membersAcknowledged = true;
          }
        },
        confirms: () => Promise.resolve(false),
        async merge(read) {
          const { pair, papers, lists, text } = await readListInputs(read);
          const current = destination(lists, listId);
          const previous = Object.hasOwn(lists, previousId) ? lists[previousId] : undefined;
          let next: Definition | undefined;
          const changed = new Map<string, Membership>();
          let removed = false;
          if (restore) {
            if (!previous?.deleted || previous.name !== name || Object.hasOwn(lists, targetId)
              || Object.values(lists).some(row => row.restores === previousId)) throw stale;
            next = { ...previous, names: [name], at, deleted: false, restores: previousId };
          } else if (created && !inverse) {
            if (previous || newListNameRefusal(name, lists, papers)) throw stale;
            next = created;
          } else if (!current) {
            throw stale;
          } else if (action.kind === 'rename') {
            const nextName = inverse ? name : action.name;
            if (!previous || previous.name === 'To read' || previous.name !== (inverse ? action.name : name)
              || newListNameRefusal(nextName, lists, papers, listId)) throw stale;
            next = { ...previous, name: nextName, names: [...new Set([...previous.names, nextName])], at };
          } else if (action.kind === 'delete') {
            if (!previous || previous.name === 'To read' || previous.name !== name) throw stale;
            next = { ...previous, at, deleted: true };
            removed = true;
          } else if (action.kind === 'set-interests') {
            const before = inverse ? action.interests : original?.interests ?? [];
            const after = inverse ? original?.interests ?? [] : action.interests;
            if (!previous || !sameInterests(previous, before)) throw stale;
            next = { ...previous, at, interest: after[0] ?? null, interests: [...after] };
          }

          const source = action.kind === 'copy' && !inverse ? copySource(lists, action.sourceId) : undefined;
          if (action.kind === 'copy' && !inverse && !source) throw stale;
          for (const paper of papers) {
            const captured = members.get(paper.id);
            const before = current ? membership(paper, current.names) : '';
            let after = before;
            if (renamed && before && next) after = next.name;
            if (removed) after = '';
            if (restore && captured) after = name;
            if (captured && inverse && (action.kind === 'copy' || action.kind === 'restore')) after = '';
            if (source && captured && !captured.before && !before && membership(paper, source.names)) {
              after = next?.name ?? current?.name ?? '';
            }
            if (before !== after) changed.set(paper.id, {
              before, after, date: previousMetadata && Object.hasOwn(previousMetadata.added, paper.id)
                ? previousMetadata.added[paper.id] ?? null : null,
            });
          }

          const ancestor = receipt.restore && lists[receipt.restore.definition];
          const originalInterests = interestsOf(ancestor);
          if (inverse && created && previous && current?.name === name && sameInterests(previous, originalInterests)
            && !papers.some(paper => membership(paper, current.names) && !changed.has(paper.id))) {
            next = { ...previous, at, deleted: true };
            removed = true;
          }
          const files: { path: string; content: string }[] = [];
          const mergedLists = next && mergeListDefinitions(text, new Map([[targetId, { was: restore ? null : previous ?? null, now: next }]]));
          if (mergedLists) files.push({ path: readingListsPath, content: mergedLists.text });
          if (changed.size || removed || renamed) {
            const baseline = new Map([...changed].map(([id, patch]) => [id, { user_lists: patch.before }]));
            const local = new Map([...changed].map(([id, patch]) => [id, { user_lists: patch.after }]));
            const merged = mergePaperEdits(pair, baseline, local, {
              interest: canonicalInterest,
              ...(mergedLists && (removed || renamed) && { list: (name: string) => resolveListName(mergedLists.lists, name) }),
            });
            files.push({ path: merged.file, content: new TextDecoder().decode(merged.bytes) });
          }
          if (!files.length) throw stale;
          Object.assign(result, { changed, removed });
          return files;
        },
      }, session.request);
    } catch (error) {
      if (error === stale) return false;
      throw error;
    }
    const { changed, removed } = result;
    if (!inverse) {
      receipt.members = changed;
      if (removed && previousMetadata && 'interests' in previousMetadata) receipt.original = previousMetadata;
    }
    if (!removed && !changed.size && !renamed && action.kind !== 'set-interests' && !restore) return true;

    receipt.syncMetadata = async () => {
      const catalog = await snapshot();
      const metadata = await openListMetadata(session, catalog, vault);
      if (removed) {
        const ids = inverse && action.kind === 'copy' ? [] : [...changed.keys()];
        await metadata.recordListDeletion(name, listId, ids, previousMetadata, inverse);
        return;
      }
      const current = destination(catalog.lists, targetId);
      if (!current || (renamed && current.name !== (inverse ? name : action.name))) return;
      const list = metadata.listMetadata(current.name, targetId);
      if (!list) return;
      const added = new Map<string, string | null>();
      const move = renamed && previousMetadata && renameBaseline ? {
        from: inverse ? action.name : name, before: renameBaseline, after: previousMetadata,
      } : restore && previousMetadata ? {
        from: name, before: { added: {}, notFor: [] },
        after: { notFor: previousMetadata.notFor, added: Object.fromEntries(catalog.papers.flatMap(paper => {
          const date = members.get(paper.id)?.date;
          return date && changed.has(paper.id) && membership(paper, current.names) ? [[paper.id, date]] : [];
        })) },
      } : undefined;
      if (action.kind === 'copy') {
        for (const paper of catalog.papers) {
          const patch = changed.get(paper.id);
          if (patch && Boolean(membership(paper, current.names)) === Boolean(patch.after)) {
            added.set(paper.id, patch.after ? at : null);
          }
        }
      }
      await metadata.updateListMetadata(list, { added: Object.fromEntries(added), ...(move && { move }) });
    };
    return sync(receipt);
  }

  return { begin, observe, undo };
}

function interestsOf(list: Definition | undefined) {
  return list?.interests ?? (list?.interest ? [list.interest] : []);
}

function sameInterests(list: Definition | undefined, expected: readonly string[]) {
  return JSON.stringify(interestsOf(list)) === JSON.stringify(expected);
}

function suggestible(paper: Paper, list: ListMetadata, catalog: Catalog) {
  return !paper._goneRemote && paper.is_hidden?.toLowerCase() !== 'true'
    && paper.is_read !== 'true' && paper.is_passed !== 'true'
    && !membership(paper, list.names) && scoreParts(paper, catalog).matches.length > 0;
}
