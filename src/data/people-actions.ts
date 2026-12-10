import { mergePeople, peopleFold, peopleKey, type readPeople } from './formats/directories';
import { hex } from './git-blob';
import { fixtureTarget, type openFixtureLibrary } from './library';
import { writePinned } from './pinned-write';

const path = 'people_database.csv';

type FixtureSession = ReturnType<typeof openFixtureLibrary>;
type Row = ReturnType<typeof readPeople>['rows'][number];
type Edit = Parameters<typeof mergePeople>[1];
type Receipt = NonNullable<ReturnType<typeof mergePeople>['undo']>;
type Suggestion = { key: string; name: string; openalex: string; reason: string };
type Action = { kind: 'follow-typed'; name: string; suggestions: readonly Suggestion[] }
  | { kind: 'follow-suggestion' | 'dismiss-suggestion'; suggestion: Suggestion }
  | { kind: 'unfollow' | 'follow-again'; key: string };

export type CapturedPeopleEdit = {
  readonly operationId: string;
  readonly target: { readonly repo: string; readonly branch: string };
  readonly signal: AbortSignal;
  readonly baseline: Row | null;
  readonly edit: Edit;
};

type SavedPeopleEdit = { readonly operation: CapturedPeopleEdit; readonly undo: Receipt };

export function capturePeopleAction(session: FixtureSession, rows: readonly Row[], action: Action) {
  if (session.signal.aborted) return undefined;

  const today = new Date();
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()]
    .map(value => String(value).padStart(2, '0')).join('-');
  let baseline: Row | undefined;
  let suggestion: Suggestion | undefined;
  let row: Row | undefined;
  if (action.kind === 'follow-typed') {
    const name = action.name.replace(/\s+/g, ' ').trim();
    if (!name) return { reason: 'empty' } as const;
    const key = peopleKey(name);
    const characters = Array.from(name);
    if (!key || characters.length > 120 || !name.isWellFormed()
      || characters.some(char => char < ' ' || char === '\x7f')) return { reason: 'invalid-name' } as const;
    const fold = peopleFold(name);
    baseline = rows.find(person => person.person_key?.trim() === key || [
      person.display_name ?? '', ...(person.aliases ?? '').split('|'),
    ].some(candidate => peopleFold(candidate) === fold));
    if (baseline?.status?.trim() === 'confirmed') return { reason: 'already-following' } as const;
    if (!baseline) {
      suggestion = action.suggestions.find(person => person.key === key);
      row = { person_key: key, display_name: name, discovered_from: `manual: ${date} on the Interests page`, date_added: date };
    }
  } else if ('suggestion' in action) {
    if (rows.some(person => person.person_key?.trim() === action.suggestion.key)) return undefined;
    suggestion = action.suggestion;
  } else {
    baseline = rows.find(person => person.person_key?.trim() === action.key);
    if (!baseline || baseline.status?.trim() !== (action.kind === 'unfollow' ? 'confirmed' : 'rejected')) return undefined;
  }

  if (suggestion) {
    row = {
      person_key: suggestion.key, display_name: suggestion.name, openalex_ids: suggestion.openalex,
      discovered_from: suggestion.reason ? `Who to follow: ${suggestion.reason}` : 'Who to follow', date_added: date,
    };
  }

  const person = baseline ?? row;
  if (!person) return undefined;
  const change = action.kind === 'unfollow' || action.kind === 'dismiss-suggestion'
    ? { status: 'rejected' as const, date_updated: date }
    : { status: 'confirmed' as const, date_updated: date, episode: hex(crypto.getRandomValues(new Uint8Array(8))) };
  const operation: CapturedPeopleEdit = {
    operationId: crypto.randomUUID(), target: fixtureTarget, signal: session.signal,
    baseline: baseline ? { ...baseline } : null, edit: { row: { ...person }, change },
  };
  return operation;
}

export function capturePeopleUndo({ operation, undo }: SavedPeopleEdit): CapturedPeopleEdit {
  return { ...operation, operationId: crypto.randomUUID(), baseline: undo.written, edit: undo };
}

export async function writePeopleEdit(session: FixtureSession, operation: CapturedPeopleEdit): Promise<SavedPeopleEdit | undefined> {
  const { signal, target, baseline, edit } = operation;
  const unchanged = new Error('People directory unchanged');
  let undo: Receipt | undefined;
  try {
    await writePinned({
      target, signal, baseline, local: edit, message: 'Update fixture people', maxAttempts: 3,
      checkOwnership() {
        if (session.signal !== signal || target.repo !== fixtureTarget.repo || target.branch !== fixtureTarget.branch) {
          throw new Error('Fixture session changed');
        }
        signal.throwIfAborted();
      },
      acknowledge() {},
      async merge(read, _baseline, local) {
        const remote = (await read(path))?.bytes ?? null;
        const merged = mergePeople(remote, local);
        undo = merged.undo;
        // A stale Undo or an already applied edit needs no ref move.
        if (!merged.bytes || merged.bytes === remote) throw unchanged;
        return [{ path, content: new TextDecoder().decode(merged.bytes) }];
      },
      async confirms(read, files) {
        return (await read(path))?.text === files[0]?.content;
      },
    }, session.request);
  } catch (error) {
    if (error !== unchanged) throw error;
    signal.throwIfAborted();
  }
  return undo && { operation, undo };
}
