import { type Paper } from './catalog';
import { machineLanes, mergeListDefinitions, paperIsSaved, readListDefinitions, readingListsPath, resolveListName } from './formats/lists';
import { mergePaperEdits, readPaperPair } from './formats/papers';
import type { GitHubRequest } from './github';
import { fixtureTarget, type openFixtureLibrary } from './library';
import { definitionFor, localListAddedDate, openListMetadata } from './list-metadata';
import { type NotesVault } from './notes-sync';
import { writePinned } from './pinned-write';

type FixtureSession = ReturnType<typeof openFixtureLibrary>;
type Fields = NonNullable<ReturnType<Parameters<typeof mergePaperEdits>[1]['get']>>;
type Lists = ReturnType<typeof readListDefinitions>;
type CanonicalInterest = Parameters<typeof mergePaperEdits>[3]['interest'];
type Patch = { readonly fields: Fields; readonly list?: Lists[string] };
const toRead = 'To read';

export type CapturedPaperEdit = {
  readonly operationId: string;
  readonly paperId: string;
  readonly listId?: string;
  readonly baseline: Patch;
  readonly change: Patch;
  readonly target: { readonly repo: string; readonly branch: string };
  readonly signal: AbortSignal;
  readonly membershipDate?: { before?: string | null; after: string | null; written?: boolean };
};

type Action = { kind: 'pass' | 'read' | 'restore' }
  | { kind: 'save'; listId: string }
  | { kind: 'new-list'; name: string }
  | { kind: 'hide'; reason: string }
  | { kind: 'reason'; operationId: string; reason: string }
  | { kind: 'strength'; interest: string; strength: 'about' | 'partly' | 'touches' };

type ActionView = {
  scope: object; paper: Paper; lists: Lists; papers: readonly Paper[];
  listMetadata?: Awaited<ReturnType<typeof openListMetadata>>['listMetadata'];
};
type Press = {
  readonly state: 'live' | 'cancelled' | 'committed';
  reconcile(current: ActionView | undefined): void;
  commit(current: ActionView): string | undefined;
};
type NewListRefusal = 'empty' | 'pipe' | 'machine-lane' | 'reading-list' | 'reserved' | 'already-exists' | 'formerly-used';

export function membership(paper: { user_lists?: string }, names: readonly string[]) {
  return (paper.user_lists ?? '').split('|').filter(name => names.includes(name)).join('|');
}

function strengthEntries(cell: string, interest: string, canonicalInterest: CanonicalInterest) {
  return cell.split('|').filter(entry => {
    const separator = entry.lastIndexOf('=');
    return separator > 0 && canonicalInterest(entry.slice(0, separator).trim()) === interest;
  });
}

function strengthValue(cell: string, interest: string, canonicalInterest: CanonicalInterest) {
  const entries = strengthEntries(cell, interest, canonicalInterest);
  const entry = entries.find(part => part.slice(0, part.lastIndexOf('=')).trim() === interest) ?? entries[0] ?? '';
  return entry.slice(entry.lastIndexOf('=') + 1).trim();
}

function strengthInterest(edit: CapturedPaperEdit, canonicalInterest: CanonicalInterest) {
  const entry = (edit.change.fields.match_strengths || edit.baseline.fields.match_strengths || '').split('|')[0] ?? '';
  return canonicalInterest(entry.slice(0, entry.lastIndexOf('=')).trim());
}

function canPass(paper: Paper, lists: Lists) {
  return !paper.id.startsWith('up-') && paper.is_hidden !== 'true'
    && (paper.is_passed === 'true' || !paperIsSaved(paper, lists));
}

export function destination(lists: Lists, listId: string | undefined, created?: Lists[string]) {
  if (!listId) return undefined;
  if (listId === 'to-read') return { name: toRead, names: [toRead] };
  const row = Object.hasOwn(lists, listId) ? lists[listId] : created;
  return row?.deleted ? undefined : row;
}

export function paperEditListId(lists: Lists, edit: CapturedPaperEdit) {
  const { listId, change: { list } } = edit;
  if (!list || !listId || Object.hasOwn(lists, listId)) return listId;
  const name = resolveListName(lists, list.name);
  const existing = name && definitionFor(lists, name);
  return existing && existing[1].created === list.created ? existing[0] : listId;
}

export function newListNameRefusal(name: string, lists: Lists, papers: readonly Paper[], ownId?: string): NewListRefusal | undefined {
  if (!name) return 'empty';
  if (name.includes('|')) return 'pipe';
  if (machineLanes.includes(name)) return 'machine-lane';
  const typed = name.toLowerCase();
  if (typed === toRead.toLowerCase() || typed === 'reading list') return 'reading-list';
  if (name in Object.prototype) return 'reserved';
  const family = new Set<string>();
  for (let id = ownId; id && !family.has(id); id = lists[id]?.restores) family.add(id);
  const other = Object.entries(lists).filter(([id]) => !family.has(id)).map(([, row]) => row);
  if (other.some(row => !row.deleted && row.name === name)) return 'already-exists';
  if (other.some(row => row.names.includes(name))) return 'formerly-used';
  if (!(ownId && lists[ownId]?.names.includes(name)) && papers.some(paper => membership(paper, [name]))) return 'already-exists';
}

export function newList(name: string) {
  const created = new Date().toISOString();
  return {
    listId: 'list-' + crypto.randomUUID(),
    definition: { name, names: [name], created, at: created, interest: null, deleted: false },
  };
}

export async function readListInputs(read: (path: string) => ReturnType<FixtureSession['readAt']>) {
  const [metadata, state, definitions] = await Promise.all([
    read('papers_database.csv'), read('papers_state.csv'), read(readingListsPath),
  ]);
  if (!metadata) throw new Error('Missing fixture papers');
  const pair = readPaperPair(metadata.bytes, state?.bytes ?? null);
  const text = definitions?.text ?? null;
  return { pair, papers: pair.rows, lists: readListDefinitions(text), text };
}

function owns(edit: CapturedPaperEdit, expected: Fields, paper: Paper, lists: Lists, canonicalInterest: CanonicalInterest) {
  if (paper.id !== edit.paperId) return false;
  if (expected.user_lists !== undefined) {
    const list = destination(lists, paperEditListId(lists, edit), edit.change.list);
    if (!list || Boolean(membership(paper, list.names)) !== Boolean(expected.user_lists)) return false;
  }
  if (expected.match_strengths !== undefined) {
    const interest = strengthInterest(edit, canonicalInterest);
    if (strengthValue(paper.match_strengths ?? '', interest, canonicalInterest)
      !== strengthValue(expected.match_strengths, interest, canonicalInterest)) return false;
  }
  return Object.entries(expected).every(([field, value]) => field === 'user_lists' || field === 'match_strengths'
    || (paper[field] ?? '') === value);
}

export function createPaperActions(
  session: FixtureSession, enqueue: (edit: CapturedPaperEdit) => void, canonicalInterest: CanonicalInterest,
) {
  const { signal } = session;
  const records = new Map<string, CapturedPaperEdit>();

  function begin(view: ActionView, action: Exclude<Action, { kind: 'new-list' }>): Press | undefined;
  function begin(view: ActionView, action: Action): Press | { reason: NewListRefusal } | undefined;
  function begin(view: ActionView, action: Action): Press | { reason: NewListRefusal } | undefined {
    if (signal.aborted) return undefined;
    observe(view);
    const { paper, lists, scope } = view;
    const hidden = paper.is_hidden;
    const operationId = crypto.randomUUID();
    let listId: string | undefined;
    let list: Lists[string] | undefined;
    let fields: Fields;
    let pass: CapturedPaperEdit | undefined;

    switch (action.kind) {
      case 'pass':
        if (!canPass(paper, lists)) return undefined;
        fields = { is_passed: paper.is_passed === 'true' ? '' : 'true' };
        break;
      case 'read':
        fields = { is_read: paper.is_read === 'true' ? 'false' : 'true' };
        break;
      case 'save': {
        listId = action.listId;
        const row = destination(lists, listId);
        if (!row) return undefined;
        fields = { user_lists: membership(paper, row.names) ? '' : row.name };
        break;
      }
      case 'new-list': {
        const name = action.name.trim();
        const reason = newListNameRefusal(name, lists, view.papers);
        if (reason) return { reason };
        const created = newList(name);
        listId = created.listId;
        list = created.definition;
        fields = { user_lists: name };
        break;
      }
      case 'hide':
      case 'reason': {
        if (paper.id.startsWith('up-') || paper.is_hidden === 'true') return undefined;
        // Keep reason feedback compatible with Classic's taste input.
        const reason = action.reason.replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, 200);
        if (action.kind === 'reason') {
          pass = records.get(action.operationId);
          if (!reason || pass?.change.fields.is_passed !== 'true' || pass.change.fields.is_hidden
            || !owns(pass, pass.change.fields, paper, lists, canonicalInterest)) return undefined;
        }
        fields = { is_hidden: 'true', hide_reason: reason, ...(pass && { is_passed: 'true' }) };
        break;
      }
      case 'restore':
        if (paper.id.startsWith('up-') || paper.is_hidden !== 'true') return undefined;
        fields = { is_hidden: '', hide_reason: '' };
        break;
      case 'strength': {
        const interest = canonicalInterest(action.interest);
        if (!interest || interest.includes('|')) return undefined;
        fields = { match_strengths: `${interest}=${action.strength}` };
        break;
      }
    }

    const baseline = Object.fromEntries(Object.keys(fields).map(field => [field, paper[field] ?? '']));
    const change = { fields, ...(list && { list }) };
    const selected = destination(lists, listId, list);
    let membershipDate: CapturedPaperEdit['membershipDate'];
    if (selected) {
      if (fields.user_lists) membershipDate = { after: new Date().toISOString() };
      else {
        const dates = view.listMetadata?.(selected.name, listId)?.added;
        const before = dates
          ? Object.hasOwn(dates, paper.id) ? dates[paper.id] ?? null : null
          : localListAddedDate([selected.name, ...selected.names], paper.id);
        membershipDate = { before, after: null };
      }
    }
    const edit: CapturedPaperEdit = {
      operationId, paperId: paper.id, baseline: { fields: baseline }, change, target: fixtureTarget, signal,
      ...(listId && { listId }), ...(membershipDate && { membershipDate }),
    };
    if (selected) baseline.user_lists = membership(paper, selected.names);
    if (fields.match_strengths !== undefined) {
      baseline.match_strengths = strengthEntries(paper.match_strengths ?? '', strengthInterest(edit, canonicalInterest), canonicalInterest).join('|');
    }
    if (Object.entries(fields).every(([field, value]) => value === baseline[field])) return undefined;

    let state: 'live' | 'cancelled' | 'committed' = 'live';
    // Reconcile each refresh so a matching later view cannot revive a cancelled press.
    function reconcile(current: ActionView | undefined) {
      if (state === 'live' && (signal.aborted || !current || current.scope !== scope
        || !owns(edit, baseline, current.paper, current.lists, canonicalInterest)
        || (action.kind === 'pass' && !canPass(current.paper, current.lists))
        || (listId !== undefined && current.paper.is_hidden !== hidden)
        || (pass && records.get(pass.operationId) !== pass))) state = 'cancelled';
    }

    return {
      get state() { return signal.aborted && state === 'live' ? 'cancelled' : state; },
      reconcile,
      commit(current: ActionView) {
        reconcile(current);
        if (state !== 'live') return undefined;
        enqueue(edit);
        state = 'committed';
        for (const [id, prior] of records) {
          if (prior.paperId !== edit.paperId || prior.listId !== edit.listId || prior === pass) continue;
          if (Object.keys(fields).some(field => Object.hasOwn(prior.change.fields, field) && (
            field !== 'match_strengths' || strengthInterest(edit, canonicalInterest) === strengthInterest(prior, canonicalInterest)
          ))) records.delete(id);
        }
        if (pass) {
          records.set(pass.operationId, {
            ...pass, baseline: { fields: { ...baseline, ...pass.baseline.fields } }, change,
          });
          return pass.operationId;
        }
        records.set(operationId, edit);
        return operationId;
      },
    };
  }

  function observe({ papers, lists }: Pick<ActionView, 'papers' | 'lists'>) {
    if (signal.aborted) return;
    const byId = new Map(papers.map(paper => [paper.id, paper]));
    for (const [id, edit] of records) {
      if (!edit.membershipDate?.written) continue;
      const paper = byId.get(edit.paperId);
      if (!paper || paper._goneRemote || !owns(edit, edit.change.fields, paper, lists, canonicalInterest)) records.delete(id);
    }
  }

  function undo(operationId: string, current: ActionView) {
    observe(current);
    const edit = records.get(operationId);
    if (!edit || signal.aborted || !owns(edit, edit.change.fields, current.paper, current.lists, canonicalInterest)) return false;
    const listId = paperEditListId(current.lists, edit);
    enqueue({
      ...edit, operationId: crypto.randomUUID(), baseline: { fields: edit.change.fields }, change: edit.baseline,
      ...(listId && { listId }),
      ...(edit.membershipDate && { membershipDate: { after: edit.membershipDate.before ?? null } }),
    });
    records.delete(operationId);
    return true;
  }

  return { begin, observe, undo };
}

export function mergeCapturedPaperEdit(
  pair: ReturnType<typeof readPaperPair>, lists: Lists, edit: CapturedPaperEdit, canonicalInterest: CanonicalInterest,
) {
  const { paperId, baseline: before, change: after } = edit;
  const listId = paperEditListId(lists, edit);
  const paper = pair.rows.find(row => row.id === paperId);
  if (!paper || !owns(edit, before.fields, paper, lists, canonicalInterest)
    || (after.fields.is_passed !== before.fields.is_passed && before.fields.is_hidden === undefined && !canPass(paper, lists))) {
    return undefined;
  }
  const oldFields = { ...before.fields };
  const newFields = { ...after.fields };
  if (listId) {
    const list = destination(lists, listId, after.list);
    if (!list) throw new Error('List is no longer available');
    oldFields.user_lists = membership(paper, list.names);
    newFields.user_lists = after.fields.user_lists ? list.name : '';
  }
  if (after.fields.match_strengths !== undefined) {
    const interest = strengthInterest(edit, canonicalInterest);
    oldFields.match_strengths = strengthEntries(paper.match_strengths ?? '', interest, canonicalInterest).join('|');
    const value = strengthValue(after.fields.match_strengths, interest, canonicalInterest);
    newFields.match_strengths = value ? `${interest}=${value}` : '';
  }
  return mergePaperEdits(pair, new Map([[paperId, oldFields]]), new Map([[paperId, newFields]]), { interest: canonicalInterest });
}

export function guardPaperPublication(git: GitHubRequest, check: () => void) {
  let prepared = false;
  return {
    prepare() {
      check();
      prepared = true;
    },
    beforeRef() {
      if (prepared) check();
    },
    request: (url: string, init?: RequestInit) => {
      // A change in pending work after the ref request cannot invalidate its acknowledgement.
      if (init?.method === 'PATCH') prepared = false;
      return git(url, init);
    },
  };
}

export function checkPaperEditOwner(edit: CapturedPaperEdit, signal: AbortSignal, target: CapturedPaperEdit['target']) {
  if (edit.signal !== signal || edit.target.repo !== target.repo || edit.target.branch !== target.branch) {
    throw new Error('Fixture session changed');
  }
  signal.throwIfAborted();
}

const writtenPaperEdits = new WeakSet<CapturedPaperEdit>();
const writtenMembershipDates = new WeakSet<CapturedPaperEdit>();

export function paperEditWritten(edit: CapturedPaperEdit) {
  return writtenPaperEdits.has(edit) || edit.membershipDate?.written === true;
}

export function acknowledgePaperEdit(edit: CapturedPaperEdit) {
  writtenPaperEdits.add(edit);
  if (edit.membershipDate) edit.membershipDate.written = true;
}

export async function writePaperEdit(
  session: FixtureSession, edit: CapturedPaperEdit, canonicalInterest: CanonicalInterest, vault?: NotesVault,
  dailyPending?: () => boolean,
) {
  const { paperId, listId, baseline, change, signal } = edit;
  const dates = listId ? edit.membershipDate ?? { after: change.fields.user_lists ? new Date().toISOString() : null } : undefined;
  const handoff = new Error('Daily decisions are pending');
  const publication = guardPaperPublication(session.request, () => {
    if (dailyPending?.()) throw handoff;
  });
  function checkOwnership() {
    checkPaperEditOwner(edit, session.signal, fixtureTarget);
    publication.beforeRef();
  }

  checkOwnership();
  if (dates?.after === null && dates.before === undefined && listId) {
    const head = await session.head();
    const snapshot = await readListInputs(path => session.readAt(head, path));
    const resolvedId = paperEditListId(snapshot.lists, edit);
    const list = destination(snapshot.lists, resolvedId);
    if (list) {
      const metadata = await openListMetadata(session, { head, ...snapshot }, vault);
      const added = metadata.listMetadata(list.name, resolvedId)?.added;
      dates.before = added && Object.hasOwn(added, paperId) ? added[paperId] ?? null : null;
    }
  }
  if (!paperEditWritten(edit)) {
    try {
      await writePinned({
        target: fixtureTarget, signal, baseline, local: change, checkOwnership, maxAttempts: 4, message: 'Update fixture paper',
        acknowledge() { acknowledgePaperEdit(edit); },
        async merge(read) {
          const { pair, lists, text } = await readListInputs(read);
          publication.prepare();
          const merged = mergeCapturedPaperEdit(pair, lists, edit, canonicalInterest);
          if (!merged) throw new Error('Paper action is stale');
          const files = [{ path: merged.file, content: new TextDecoder().decode(merged.bytes) }];
          if (listId && change.list) {
            const id = paperEditListId(lists, edit);
            if (!id || lists[id]?.created !== change.list.created) {
              if (lists[listId] || newListNameRefusal(change.list.name, lists, pair.rows)) throw new Error('List already exists');
              const definitions = mergeListDefinitions(text, new Map([[listId, { was: null, now: change.list }]]));
              files.unshift({ path: readingListsPath, content: definitions.text });
            }
          }
          return files;
        },
        async confirms(read, files) {
          if (listId) return false;
          return (await Promise.all(files.map(async file => (await read(file.path))?.text === file.content))).every(Boolean);
        },
      }, publication.request);
    } catch (error) {
      if (error === handoff) return 'paired';
      throw error;
    }
  }
  if (listId && dates && !writtenMembershipDates.has(edit)) {
    const head = await session.head();
    const snapshot = await readListInputs(path => session.readAt(head, path));
    const resolvedId = paperEditListId(snapshot.lists, edit);
    const list = destination(snapshot.lists, resolvedId);
    const paper = snapshot.papers.find(row => row.id === paperId);
    if (!list || !paper || !owns(edit, change.fields, paper, snapshot.lists, canonicalInterest)) return;
    const metadata = await openListMetadata(session, { head, ...snapshot }, vault);
    const current = metadata.listMetadata(list.name, resolvedId);
    if (current) {
      await metadata.updateListMetadata(current, { added: { [paperId]: dates.after } });
      writtenMembershipDates.add(edit);
    }
  }
}
