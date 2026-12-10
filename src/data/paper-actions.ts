import { type Paper } from './catalog';
import { machineLanes, mergeListDefinitions, readListDefinitions, readingListsPath, resolveListName } from './formats/lists';
import { mergePaperEdits, readPaperPair } from './formats/papers';
import { type openFixtureLibrary } from './library';
import { writePinned } from './pinned-write';

type FixtureSession = ReturnType<typeof openFixtureLibrary>;
type Fields = NonNullable<ReturnType<Parameters<typeof mergePaperEdits>[1]['get']>>;
type Lists = ReturnType<typeof readListDefinitions>;
type CanonicalInterest = Parameters<typeof mergePaperEdits>[3]['interest'];
type Patch = { readonly fields: Fields; readonly list?: Lists[string] };
const target = Object.freeze({ repo: 'example-owner/fixture-library', branch: 'main' });
const toRead = 'To read';
const NOT_PROJECTS = [...machineLanes, toRead];

export type CapturedPaperEdit = {
  readonly operationId: string;
  readonly paperId: string;
  readonly listId?: string;
  readonly baseline: Patch;
  readonly change: Patch;
  readonly target: { readonly repo: string; readonly branch: string };
  readonly signal: AbortSignal;
};

type Action = { kind: 'pass' | 'read' | 'restore' }
  | { kind: 'save'; listId: string }
  | { kind: 'new-list'; name: string }
  | { kind: 'hide'; reason: string }
  | { kind: 'reason'; operationId: string; reason: string }
  | { kind: 'strength'; interest: string; strength: 'about' | 'partly' | 'touches' };

type ActionView = { scope: object; paper: Paper; lists: Lists; papers: readonly Paper[] };
type Press = {
  readonly state: 'live' | 'cancelled' | 'committed';
  reconcile(current: ActionView | undefined): void;
  commit(current: ActionView): string | undefined;
};
type NewListRefusal = 'empty' | 'pipe' | 'machine-lane' | 'reading-list' | 'reserved' | 'already-exists' | 'formerly-used';

function membership(paper: Paper, names: readonly string[]) {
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
  return !paper.id.startsWith('up-') && paper.is_hidden !== 'true' && (paper.is_passed === 'true' || (
    paper.is_starred !== 'true' && !(paper.user_lists ?? '').split('|')
      .some(name => name && !machineLanes.includes(name) && resolveListName(lists, name) !== null)
  ));
}

function destination(lists: Lists, listId: string | undefined, created?: Lists[string]) {
  if (!listId) return undefined;
  if (listId === 'to-read') return { name: toRead, names: [toRead] };
  const row = Object.hasOwn(lists, listId) ? lists[listId] : created;
  return row?.deleted ? undefined : row;
}

function newListNameRefusal(name: string, lists: Lists, papers: readonly Paper[]): NewListRefusal | undefined {
  if (!name) return 'empty';
  if (name.includes('|')) return 'pipe';
  if (machineLanes.includes(name)) return 'machine-lane';
  const typed = name.toLowerCase();
  if (typed === toRead.toLowerCase() || typed === 'reading list') return 'reading-list';
  if (NOT_PROJECTS.includes(name) || name in Object.prototype) return 'reserved';
  const definitions = Object.values(lists);
  if (definitions.some(row => !row.deleted && row.name === name)) return 'already-exists';
  if (definitions.some(row => row.names.includes(name))) return 'formerly-used';
  if (papers.some(paper => paper.user_lists?.split('|').includes(name))) return 'already-exists';
}

function owns(edit: CapturedPaperEdit, expected: Fields, paper: Paper, lists: Lists, canonicalInterest: CanonicalInterest) {
  if (paper.id !== edit.paperId) return false;
  if (expected.user_lists !== undefined) {
    const list = destination(lists, edit.listId, edit.change.list);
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
        listId = operationId;
        const created = new Date().toISOString();
        list = { name, names: [name], created, at: created, interest: null, deleted: false };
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
    const edit = { operationId, paperId: paper.id, ...(listId && { listId }), baseline: { fields: baseline }, change, target, signal };
    if (listId) baseline.user_lists = membership(paper, destination(lists, listId, list)?.names ?? []);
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

  function undo(operationId: string, current: ActionView) {
    const edit = records.get(operationId);
    if (!edit || signal.aborted || !owns(edit, edit.change.fields, current.paper, current.lists, canonicalInterest)) return false;
    enqueue({ ...edit, operationId: crypto.randomUUID(), baseline: { fields: edit.change.fields }, change: edit.baseline });
    records.delete(operationId);
    return true;
  }

  return { begin, undo };
}

export async function writePaperEdit(session: FixtureSession, edit: CapturedPaperEdit, canonicalInterest: CanonicalInterest) {
  const { paperId, listId, baseline, change, signal } = edit;
  function checkOwnership() {
    if (session.signal !== signal
      || edit.target.repo !== target.repo || edit.target.branch !== target.branch) throw new Error('Fixture session changed');
    signal.throwIfAborted();
  }

  await writePinned({
    target, signal, baseline, local: change, checkOwnership, maxAttempts: 4, message: 'Update fixture paper',
    acknowledge() {},
    async merge(read, before, after) {
      const [metadata, state, definitions] = await Promise.all([
        read('papers_database.csv'), read('papers_state.csv'), read(readingListsPath),
      ]);
      if (!metadata) throw new Error('Missing fixture papers');
      const pair = readPaperPair(metadata.bytes, state?.bytes ?? null);
      const paper = pair.rows.find(row => row.id === paperId);
      const text = definitions?.text ?? null;
      const lists = readListDefinitions(text);
      if (!paper || !owns(edit, before.fields, paper, lists, canonicalInterest)
        || (after.fields.is_passed !== before.fields.is_passed && before.fields.is_hidden === undefined
          && !canPass(paper, lists))) {
        throw new Error('Paper action is stale');
      }
      const oldFields = { ...before.fields };
      const newFields = { ...after.fields };
      const files: { path: string; content: string }[] = [];
      if (listId) {
        if (after.list) {
          if (lists[listId] || newListNameRefusal(after.list.name, lists, pair.rows)) throw new Error('List already exists');
          const merged = mergeListDefinitions(text, new Map([[listId, { was: null, now: after.list }]]));
          files.push({ path: readingListsPath, content: merged.text });
        }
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
      const merged = mergePaperEdits(pair, new Map([[paperId, oldFields]]), new Map([[paperId, newFields]]), { interest: canonicalInterest });
      files.push({ path: merged.file, content: new TextDecoder().decode(merged.bytes) });
      return files;
    },
    async confirms(read, files) {
      return (await Promise.all(files.map(async file => (await read(file.path))?.text === file.content))).every(Boolean);
    },
  }, session.request);
}
